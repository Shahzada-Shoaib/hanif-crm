import json
import unittest
from copy import deepcopy
from unittest.mock import AsyncMock, patch
from uuid import UUID

import httpx
from fastapi import FastAPI

from app.routers import campaigns
from app.services.campaign_templates import accepted_template_versions, public_template, template_version


SENDER = {"phoneNumberId": "456", "wabaId": "789", "companyId": "a", "accessToken": "customer-token"}
PNG = ("sale.png", b"\x89PNG\r\n\x1a\nexample", "image/png")
MP4 = ("sale.mp4", b"\x00\x00\x00\x18ftypmp42", "video/mp4")
IMAGE_URL = "https://scontent.whatsapp.net/v/sample.png?signature=preview"
FORM = {
    "phoneNumberId": "456", "name": "weekend_sale", "language": "en_US", "category": "MARKETING",
    "headerFormat": "IMAGE", "body": "Hi {{1}}, our weekend sale is now live.", "examples": ["Ali"],
    "footer": "Reply STOP to opt out",
    "buttons": [{"type": "URL", "text": "Shop Now", "url": "https://example.com/offers/{{1}}", "urlExample": "SUMMER15"}],
}
IMAGE_TEMPLATE = {
    "id": "888", "name": "weekend_sale", "language": "en_US", "category": "MARKETING", "status": "APPROVED",
    "components": [
        {"type": "HEADER", "format": "IMAGE", "example": {"header_handle": [IMAGE_URL]}},
        {"type": "BODY", "text": "Our weekend sale is now live."},
    ],
}


class RichTemplateTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        app = FastAPI()
        app.include_router(campaigns.router)
        app.dependency_overrides[campaigns.campaign_admin] = lambda: {"id": "admin", "workspaceId": "a"}
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)

    async def test_rich_template_submits_sample_handle_and_cta(self):
        with patch("app.routers.campaigns.accessible_connection", return_value=SENDER), patch(
            "app.services.campaign_media.setting", side_effect=lambda *keys: "100" if keys == ("META_APP_ID",) else "app-token",
        ), patch("app.services.campaign_media.graph", side_effect=[
            {"id": "upload:sample"}, {"h": "4::sample"},
        ]) as uploads, patch(
            "app.routers.campaigns.graph", return_value={"id": "888", "status": "PENDING", "category": "MARKETING"},
        ) as meta:
            response = await self.client.post(
                "/api/whatsapp/campaigns/templates", data={"template": json.dumps(FORM)}, files={"header": PNG},
            )

        self.assertEqual(response.status_code, 201, response.text)
        self.assertEqual(response.json()["status"], "PENDING")
        self.assertEqual(uploads.await_count, 2)
        self.assertEqual(uploads.await_args.kwargs["content"], PNG[1])
        self.assertEqual(meta.await_args.args[:3], ("789/message_templates", "customer-token", "POST"))
        request = meta.await_args.args[3]
        self.assertEqual(request["components"][0], {
            "type": "HEADER", "format": "IMAGE", "example": {"header_handle": ["4::sample"]},
        })
        self.assertEqual(request["components"][2], {"type": "FOOTER", "text": FORM["footer"]})
        self.assertEqual(request["components"][3]["buttons"][0]["example"], ["https://example.com/offers/SUMMER15"])
        template = public_template({**request, "id": "888", "status": "APPROVED"})
        self.assertTrue(template["editable"])
        self.assertEqual(template["buttons"][0]["urlExample"], "SUMMER15")
        self.assertEqual(template["variables"], ["body_1", "button_1_1"])
        self.assertIsNone(template["headerImageUrl"])

    def test_image_sample_url_does_not_invalidate_broadcast_version(self):
        refreshed = deepcopy(IMAGE_TEMPLATE)
        refreshed["components"][0]["example"]["header_handle"] = [IMAGE_URL.replace("preview", "confirm")]
        saved_version = template_version(IMAGE_TEMPLATE)

        self.assertIn(saved_version, accepted_template_versions(refreshed))
        self.assertIn(template_version(IMAGE_TEMPLATE, legacy=True), accepted_template_versions(IMAGE_TEMPLATE))
        refreshed["components"][1]["text"] = "Our sale has ended."
        self.assertNotIn(saved_version, accepted_template_versions(refreshed))

    async def test_broadcast_reuses_approved_image_without_file_upload(self):
        rows = b"phone,opt_in\n923001234567,Yes\n923001234568,Yes\n"
        draft_id = UUID("caee5869-4444-4444-8888-0eefffddfaa0")

        def download(request):
            self.assertEqual(str(request.url), IMAGE_URL)
            self.assertNotIn("Authorization", request.headers)
            return httpx.Response(200, stream=httpx.ByteStream(PNG[1]))

        meta_cdn = httpx.AsyncClient(transport=httpx.MockTransport(download))
        with patch("app.routers.campaigns.accessible_connection", return_value=SENDER), patch(
            "app.routers.campaigns.template_by_id", return_value=IMAGE_TEMPLATE,
        ), patch("app.routers.campaigns.get_store") as store, patch(
            "app.services.campaign_media.httpx.AsyncClient", return_value=meta_cdn,
        ), patch("app.services.campaign_media.graph", return_value={"id": "777"}) as upload, patch(
            "app.routers.campaigns.create_draft", return_value=draft_id,
        ) as create:
            store.return_value.pool.fetch = AsyncMock(return_value=[])
            response = await self.client.post(
                "/api/whatsapp/campaigns/preview", content=rows,
                params={"phoneNumberId": "456", "templateId": "888", "extension": "csv",
                        "mapping": json.dumps({"phone": 0, "opt_in": 1})},
            )

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["headerImageUrl"], IMAGE_URL)
        self.assertEqual(response.json()["validCount"], 2)
        upload.assert_awaited_once()
        self.assertEqual(upload.await_args.args[:3], ("456/media", "customer-token", "POST"))
        self.assertEqual(upload.await_args.kwargs["files"]["file"][1], PNG[1])
        for recipient in create.await_args.args[3]:
            self.assertEqual(recipient["components"][0], {
                "type": "header", "parameters": [{"type": "image", "image": {"id": "777"}}],
            })

    async def test_broadcast_uses_one_uploaded_video_and_personalized_links(self):
        template = {
            "id": "888", "name": "weekend_sale", "language": "en_US", "category": "MARKETING", "status": "APPROVED",
            "components": [
                {"type": "HEADER", "format": "VIDEO"},
                {"type": "BODY", "text": FORM["body"]},
                {"type": "BUTTONS", "buttons": [{"type": "URL", "text": "Shop", "url": "https://example.com/{{1}}"}]},
            ],
        }
        rows = b"phone,opt_in,body_1,button_1_1\n923001234567,Yes,Ali,A15\n923001234568,Yes,Sara,S15\n"
        draft_id = UUID("caee5869-4444-4444-8888-0eefffddfaa0")
        with patch("app.routers.campaigns.accessible_connection", return_value=SENDER), patch(
            "app.routers.campaigns.template_by_id", return_value=template,
        ), patch("app.routers.campaigns.get_store") as store, patch(
            "app.services.campaign_media.graph", return_value={"id": "777"},
        ) as upload, patch("app.routers.campaigns.create_draft", return_value=draft_id) as create:
            store.return_value.pool.fetch = AsyncMock(return_value=[])
            params = {"phoneNumberId": "456", "templateId": "888", "extension": "csv", "campaignName": " July Sale ",
                      "mapping": json.dumps({"phone": 0, "opt_in": 1, "body_1": 2, "button_1_1": 3})}
            missing = await self.client.post("/api/whatsapp/campaigns/preview", params=params, content=rows)
            self.assertEqual(missing.status_code, 400)
            upload.assert_not_awaited()
            response = await self.client.post(
                "/api/whatsapp/campaigns/preview", params=params,
                files={"spreadsheet": ("rows.csv", rows, "text/csv"), "header": MP4},
            )

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["validCount"], 2)
        self.assertEqual(create.await_args.kwargs["name"], "July Sale")
        upload.assert_awaited_once()
        self.assertEqual(upload.await_args.args[:3], ("456/media", "customer-token", "POST"))
        recipients = create.await_args.args[3]
        for recipient, code in zip(recipients, ("A15", "S15"), strict=True):
            self.assertEqual(recipient["components"][0], {
                "type": "header", "parameters": [{"type": "video", "video": {"id": "777"}}],
            })
            self.assertEqual(recipient["components"][-1]["parameters"][0]["text"], code)
