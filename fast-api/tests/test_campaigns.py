import io
import unittest
from unittest.mock import AsyncMock, patch
from uuid import uuid4

from openpyxl import Workbook

from app.services.campaign_sheets import parse_sheet, prepare_rows
from app.services.campaign_templates import TemplateForm, template_parts, template_version
from app.services.campaigns import _send_next
from app.services.meta import MetaError
from app.services.webhook import _handle_campaign_events


TEMPLATE = {
    "id": "123", "name": "order_ready", "language": "en_US", "category": "UTILITY",
    "status": "APPROVED", "parameter_format": "POSITIONAL",
    "components": [{"type": "BODY", "text": "Hi {{1}}, your order is ready."}],
}


class SpreadsheetTests(unittest.TestCase):
    def test_excel_preview_maps_columns_and_skips_ineligible_rows(self):
        book = Workbook()
        for row in [
            ("Customer", "Consent", "Phone"),
            ("Ali", "Yes", "+92 300-1234567"),
            ("Duplicate", "Yes", "923001234567"),
            ("No consent", "No", "923001234568"),
            ("=2+2", "Yes", "923001234569"),
            ("Opted out", "Yes", "923001234570"),
        ]:
            book.active.append(row)
        data = io.BytesIO()
        book.save(data)
        book.close()
        headers, rows = parse_sheet(data.getvalue(), "xlsx")
        recipients, issues = prepare_rows(
            headers, rows, template_parts(TEMPLATE),
            {"body_1": 0, "opt_in": 1, "phone": 2}, {"923001234570"},
        )
        self.assertEqual(recipients[0]["message"], "Hi Ali, your order is ready.")
        self.assertEqual(recipients[0]["components"], [
            {"type": "body", "parameters": [{"type": "text", "text": "Ali"}]},
        ])
        self.assertEqual([item["row"] for item in issues], [3, 4, 5, 6])

    def test_template_examples_required_and_library_uses_official_payload(self):
        fields = {"phoneNumberId": "456", "name": "order_ready", "language": "en_US", "category": "UTILITY"}
        with self.assertRaisesRegex(ValueError, "example"):
            TemplateForm(**fields, body="Hi {{1}}, your order is ready.").meta_payload()
        payload = TemplateForm(**fields, body="Hi {{1}}, your order is ready.", examples=["Ali"]).meta_payload()
        self.assertEqual(payload["components"][0]["example"], {"body_text": [["Ali"]]})
        library = TemplateForm(**fields, libraryName="delivery_update_1").meta_payload()
        self.assertEqual(library["library_template_name"], "delivery_update_1")
        self.assertNotIn("components", library)


class CampaignWorkerTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.row = {
            "id": uuid4(), "recipient_id": uuid4(), "phone": "923001234567", "components": "[]",
            "phone_number_id": "456", "waba_id": "789", "company_id": "company-a",
            "workspace_status": "active", "opted_out": False, "template_id": "123",
            "template_name": TEMPLATE["name"], "template_language": TEMPLATE["language"],
            "template_version": template_version(TEMPLATE),
        }
        self.sender = {"wabaId": "789", "companyId": "company-a", "accessToken": "test-token"}
        self.database = AsyncMock()
        self.database.fetchrow.return_value = self.row

    async def test_timeout_is_unconfirmed_and_does_not_retry(self):
        with patch("app.services.campaigns.get_connection", return_value=self.sender), patch(
            "app.services.campaigns.graph", side_effect=[TEMPLATE, MetaError("Timeout")]
        ) as graph:
            self.assertTrue(await _send_next(self.database, {}))
        self.assertEqual(graph.await_count, 2)
        path, _, method, body = graph.await_args.args
        self.assertEqual((path, method, body["to"]), ("456/messages", "POST", "923001234567"))
        self.assertEqual(body["biz_opaque_callback_data"], f"crm-campaign:{self.row['recipient_id']}")
        self.assertEqual(self.database.execute.await_args.args[2], "unknown")

    async def test_sender_from_another_waba_never_sends(self):
        with patch("app.services.campaigns.get_connection", return_value={**self.sender, "wabaId": "999"}), patch(
            "app.services.campaigns.graph"
        ) as graph:
            self.assertTrue(await _send_next(self.database, {}))
        graph.assert_not_awaited()
        self.assertIn("status = 'failed'", self.database.execute.await_args.args[0])

    async def test_opt_out_and_status_webhooks_are_forwarded(self):
        status = {"id": "wamid.test", "status": "read"}
        payload = {
            "statuses": [status],
            "messages": [{"from": "923001234567", "text": {"body": "STOP"}}],
        }
        with patch("app.services.webhook.record_delivery") as delivery, patch(
            "app.services.webhook.record_opt_out"
        ) as opt_out:
            await _handle_campaign_events(payload, "456", {"companyId": "company-a"})
        delivery.assert_awaited_once_with("456", status, None)
        opt_out.assert_awaited_once_with("company-a", "923001234567")
