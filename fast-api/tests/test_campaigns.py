import io
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

from openpyxl import Workbook
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routers.campaigns import ConfirmSend, campaign_admin, launch, router as campaigns_router
from app.services.campaign_sheets import parse_sheet, prepare_rows
from app.services.campaign_templates import TemplateForm, template_parts, template_version
from app.services.campaigns import _send_next, record_delivery
from app.services.meta import MetaError
from app.services.webhook import _handle_campaign_events
from app.services.webhook_events import save_live_messages


TEMPLATE = {
    "id": "123", "name": "order_ready", "language": "en_US", "category": "UTILITY",
    "status": "APPROVED", "parameter_format": "POSITIONAL",
    "components": [{"type": "BODY", "text": "Hi {{1}}, your order is ready."}],
}


class SpreadsheetTests(unittest.TestCase):
    def test_excel_and_csv_accept_more_than_2000_recipients(self):
        sheet_rows = [("Phone", "Consent"), *((f"92300{number:07d}", "Yes") for number in range(2051))]
        csv_data = "\n".join(",".join(row) for row in sheet_rows).encode()
        excel_data = io.BytesIO()
        book = Workbook()
        for row in sheet_rows:
            book.active.append(row)
        book.save(excel_data)
        book.close()

        for extension, data in (("csv", csv_data), ("xlsx", excel_data.getvalue())):
            with self.subTest(extension=extension):
                headers, rows = parse_sheet(data, extension)
                recipients, issues = prepare_rows(headers, rows, [], {"phone": 0, "opt_in": 1}, set())
                self.assertEqual(len(recipients), 2051)
                self.assertEqual(recipients[-1]["row"], 2052)
                self.assertEqual(issues, [])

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

    def test_template_requires_text_around_boundary_variables(self):
        fields = {"phoneNumberId": "456", "name": "order_ready", "language": "ur", "category": "UTILITY"}
        for body in ("{{1}}, your order is ready.", "Your order is {{1}}", "Your order is {{1}}."):
            with self.subTest(body=body), self.assertRaisesRegex(ValueError, "before the first variable"):
                TemplateForm(**fields, body=body, examples=["A-123"]).meta_payload()

        body = "سلام {{1}}، آپ کا آرڈر تیار ہے۔"
        payload = TemplateForm(**fields, body=body, examples=["علی"]).meta_payload()
        self.assertEqual(payload["components"][0]["text"], body)


class CampaignReportTests(unittest.TestCase):
    def test_campaign_history_accepts_status_and_search_with_pagination(self):
        app = FastAPI()
        app.include_router(campaigns_router)
        app.dependency_overrides[campaign_admin] = lambda: {"workspaceId": "workspace-a"}
        database = AsyncMock()
        database.fetch.return_value = [{"name": "Order follow-up", "campaign_status": "finished", "failed": 1}] * 51

        with TestClient(app) as client, patch(
            "app.routers.campaigns.get_store", return_value=SimpleNamespace(pool=database),
        ):
            response = client.get("/api/whatsapp/campaigns", params={"offset": 50, "status": "finished", "search": " Order "})

        self.assertEqual(response.status_code, 200)
        self.assertEqual(database.fetch.await_args.args[1:], ("workspace-a", 50, "finished", "Order"))
        self.assertEqual(len(response.json()["campaigns"]), 50)
        self.assertTrue(response.json()["hasMore"])

    def test_recipient_filters_match_report_counts_and_use_row_cursor(self):
        app = FastAPI()
        app.include_router(campaigns_router)
        app.dependency_overrides[campaign_admin] = lambda: {"workspaceId": "workspace-a"}
        campaign_id = uuid4()
        database = AsyncMock()
        database.fetch.return_value = [{"phone": "923001234567", "status": "delivered"}] * 51
        url = f"/api/whatsapp/campaigns/{campaign_id}/recipients"

        with TestClient(app) as client, patch(
            "app.routers.campaigns.get_store", return_value=SimpleNamespace(pool=database),
        ):
            for status, expected in (
                ("total", None), ("queued", ["queued", "leased", "sending", "retry_scheduled"]),
                ("sent", ["sent", "delivered", "read"]), ("failed", ["failed"]),
            ):
                with self.subTest(status=status):
                    response = client.get(url, params={"after": 2050, "status": status, "phone": "92300"})
                    self.assertEqual(response.status_code, 200)
                    self.assertEqual(database.fetch.await_args.args[1:], (campaign_id, "workspace-a", 2050, expected, "92300"))
                    self.assertEqual(len(response.json()["recipients"]), 50)
                    self.assertTrue(response.json()["hasMore"])


class CampaignLaunchTests(unittest.IsolatedAsyncioTestCase):
    async def test_launch_queues_only_once_even_if_another_request_got_the_lock_first(self):
        campaign_id = uuid4()
        user = {"workspaceId": "workspace-a", "id": "admin-a"}
        sender = {"wabaId": "789", "companyId": "company-a"}
        draft = {
            "phone_number_id": "456", "waba_id": "789", "company_id": "company-a",
            "template_id": TEMPLATE["id"], "template_version": template_version(TEMPLATE), "queued_at": None,
        }

        for already_queued in (False, True):
            with self.subTest(already_queued=already_queued):
                db = MagicMock()
                db.fetchval = AsyncMock(side_effect=[True] if already_queued else [None, campaign_id])
                pool = MagicMock()
                pool.fetchrow = AsyncMock(return_value=draft)
                pool.acquire.return_value.__aenter__.return_value = db
                with patch("app.routers.campaigns.get_store", return_value=SimpleNamespace(pool=pool)), patch(
                    "app.routers.campaigns.accessible_connection", return_value=sender,
                ), patch("app.routers.campaigns._lock_template") as lock, patch(
                    "app.routers.campaigns.template_by_id", return_value=TEMPLATE,
                ) as fetch_template:
                    result = await launch(campaign_id, ConfirmSend(confirmed=True), user)

                self.assertEqual(result, {"id": campaign_id})
                lock.assert_awaited_once_with(db, "789", TEMPLATE["id"])
                if already_queued:
                    fetch_template.assert_not_awaited()
                    self.assertEqual(db.fetchval.await_count, 1)
                else:
                    fetch_template.assert_awaited_once_with(sender, TEMPLATE["id"])
                    self.assertIn("update whatsapp_campaigns", db.fetchval.await_args.args[0])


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

    async def test_accepted_send_records_the_meta_message_id(self):
        with patch("app.services.campaigns.get_connection", return_value=self.sender), patch(
            "app.services.campaigns.graph", side_effect=[TEMPLATE, {"messages": [{"id": "wamid.sent"}]}],
        ) as graph, self.assertLogs("uvicorn.error", level="INFO") as logs:
            self.assertTrue(await _send_next(self.database, {}))
        self.assertEqual(graph.await_count, 2)
        self.assertEqual(self.database.execute.await_args.args[1:4], (self.row["recipient_id"], "accepted", "wamid.sent"))
        self.assertIn("message_id=wamid.sent", logs.output[0])
        self.assertNotIn(self.row["phone"], logs.output[0])

    async def test_marketing_template_uses_the_dedicated_send_endpoint(self):
        template = {**TEMPLATE, "category": "MARKETING"}
        self.row["template_version"] = template_version(template)
        with patch("app.services.campaigns.get_connection", return_value=self.sender), patch(
            "app.services.campaigns.graph", side_effect=[template, {"messages": [{"id": "wamid.marketing"}]}],
        ) as graph:
            self.assertTrue(await _send_next(self.database, {}))

        self.assertEqual(graph.await_count, 2)
        path, token, method, payload = graph.await_args.args
        self.assertEqual((path, token, method), ("456/marketing_messages", "test-token", "POST"))
        self.assertEqual(payload["type"], "template")
        self.assertEqual(payload["biz_opaque_callback_data"], f"crm-campaign:{self.row['recipient_id']}")
        self.assertEqual(self.database.execute.await_args.args[1:4], (self.row["recipient_id"], "accepted", "wamid.marketing"))

    async def test_failed_delivery_logs_the_meta_error_code(self):
        self.database.execute.return_value = "UPDATE 1"
        status = {"id": "wamid.failed", "status": "failed", "errors": [{"code": 131049}]}
        with (
            patch("app.services.campaigns.get_store", return_value=SimpleNamespace(pool=self.database)),
            self.assertLogs("uvicorn.error", level="INFO") as logs,
        ):
            await record_delivery("456", status, "Failure detail")
        self.assertIn("Broadcast delivery failed | message_id=wamid.failed | meta_code=131049", logs.output[0])

    async def test_temporary_template_check_failure_leaves_recipient_queued(self):
        with patch("app.services.campaigns.get_connection", return_value=self.sender), patch(
            "app.services.campaigns.graph", side_effect=MetaError("Busy", code=4, http_status=429),
        ) as graph:
            self.assertFalse(await _send_next(self.database, {}))
        graph.assert_awaited_once()
        self.database.execute.assert_not_awaited()

    async def test_sender_from_another_waba_never_sends(self):
        with patch("app.services.campaigns.get_connection", return_value={**self.sender, "wabaId": "999"}), patch(
            "app.services.campaigns.graph"
        ) as graph:
            self.assertTrue(await _send_next(self.database, {}))
        graph.assert_not_awaited()
        self.assertIn("status = 'failed'", self.database.execute.await_args.args[0])

    async def test_failed_status_shows_the_meta_code_and_reason(self):
        status = {"id": "wamid.test", "status": "failed", "errors": [
            {"code": 131049, "error_data": {"details": "Message was not delivered."}},
        ]}
        payload = {"statuses": [status]}
        with patch("app.services.webhook.record_delivery") as campaign, patch(
            "app.services.webhook_events.update_message_status",
        ) as inbox:
            await _handle_campaign_events(payload, "456", None)
            await save_live_messages(payload, "messages", "456", "")

        reason = "Meta error 131049 · Message was not delivered."
        campaign.assert_awaited_once_with("456", status, reason)
        inbox.assert_awaited_once_with("456", "wamid.test", "failed", reason)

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
