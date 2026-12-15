from datetime import datetime, timezone
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

from fastapi import HTTPException

from app.routers.campaigns import marketing_analytics
from app.services.campaign_analytics import marketing_template_analytics


class CampaignAnalyticsTests(unittest.IsolatedAsyncioTestCase):
    async def test_loads_marketing_template_clicks_and_conversions(self):
        today = datetime(2026, 12, 10, tzinfo=timezone.utc)
        bucket_start = int(today.timestamp())
        payload = {"data": [{"data_points": [
            {"template_id": "other", "start": bucket_start, "sent": 50},
            {"template_id": "123", "start": bucket_start, "sent": 8, "website_purchases": 2,
             "clicked": [{"type": "unique_url_button", "button_content": "Shop", "count": 3}]},
        ]}]}
        with (
            patch("app.services.campaign_analytics.graph", return_value=payload) as graph,
            patch("app.services.campaign_analytics.datetime") as clock,
        ):
            clock.now.return_value = today.replace(hour=13)
            result = await marketing_template_analytics("789", "123", "test-token")

        path, token = graph.await_args.args
        url = urlsplit(path)
        query = parse_qs(url.query)
        self.assertEqual((url.path, token), ("789/template_analytics", "test-token"))
        self.assertEqual(query["product_type"], ["MARKETING_MESSAGES_LITE_API"])
        self.assertEqual(query["template_ids"], ["[123]"])
        self.assertEqual(int(query["end"][0]) - int(query["start"][0]), 7 * 86400)
        self.assertEqual(int(query["end"][0]), bucket_start + 86400)
        self.assertEqual((result["start"], result["end"]), ("2026-12-04", "2026-12-10"))
        self.assertEqual(result["days"], [{
            "start": bucket_start,
            "metrics": {"sent": 8, "website_purchases": 2},
            "clicks": [{"type": "unique_url_button", "label": "Shop", "count": 3}],
        }])

    async def test_reassigned_sender_cannot_load_old_account_analytics(self):
        db = AsyncMock()
        db.fetchrow.return_value = {"phone_number_id": "456", "waba_id": "789", "company_id": "a"}
        with (
            patch("app.routers.campaigns.get_store", return_value=SimpleNamespace(pool=db)),
            patch("app.routers.campaigns.accessible_connection", return_value={"wabaId": "987", "companyId": "a"}),
            patch("app.routers.campaigns.marketing_template_analytics") as analytics,
            self.assertRaises(HTTPException) as error,
        ):
            await marketing_analytics(uuid4(), {"workspaceId": "workspace-a"})

        self.assertEqual(error.exception.status_code, 409)
        analytics.assert_not_called()
