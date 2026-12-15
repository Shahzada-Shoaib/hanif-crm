import hmac
import json
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routers.webhook import router


class WebhookDebugTests(unittest.TestCase):
    def test_logs_only_signed_payload_changes_for_selected_phone(self):
        app = FastAPI()
        app.include_router(router)
        selected = {
            "field": "messages",
            "value": {"metadata": {"phone_number_id": "123"}, "messages": [{"text": {"body": "selected debug text"}}]},
        }
        other = {
            "field": "smb_message_echoes",
            "value": {"metadata": {"phone_number_id": "456"}, "message_echoes": [{"text": {"body": "other number text"}}]},
        }
        body = {"object": "whatsapp_business_account", "entry": [{"id": "789", "changes": [selected, other]}]}
        raw = json.dumps(body).encode()
        signature = "sha256=" + hmac.digest(b"test-secret", raw, "sha256").hex()
        config = {"META_APP_SECRET": "test-secret", "WHATSAPP_WEBHOOK_DEBUG_PHONE_ID": "123"}

        with TestClient(app) as client, patch(
            "app.routers.webhook.setting", side_effect=lambda name: config.get(name, "")
        ), patch("app.core.security.setting", return_value="test-secret"), patch(
            "app.routers.webhook.get_store", return_value=SimpleNamespace(pool=AsyncMock())
        ) as store:
            with self.assertLogs("uvicorn.error", "INFO") as signed_logs:
                result = client.post("/api/whatsapp/webhook", content=raw, headers={"x-hub-signature-256": signature})
            self.assertEqual(result.status_code, 200)
            self.assertIn("selected debug text", "\n".join(signed_logs.output))
            self.assertNotIn("other number text", "\n".join(signed_logs.output))
            store.return_value.pool.execute.assert_awaited_once()

            with self.assertLogs("uvicorn.error", "INFO") as unsigned_logs:
                result = client.post("/api/whatsapp/webhook", content=raw)
            self.assertEqual(result.status_code, 401)
            self.assertNotIn("selected debug text", "\n".join(unsigned_logs.output))

    def test_full_debug_logs_an_account_event_without_phone_metadata(self):
        app = FastAPI()
        app.include_router(router)
        body = {"object": "whatsapp_business_account", "entry": [
            {"id": "789", "changes": [{"field": "account_update", "value": {"event": "PARTNER_APP_INSTALLED"}}]},
        ]}
        raw = json.dumps(body).encode()
        signature = "sha256=" + hmac.digest(b"test-secret", raw, "sha256").hex()
        config = {"META_APP_SECRET": "test-secret", "WHATSAPP_WEBHOOK_DEBUG_PAYLOAD": "true"}

        with TestClient(app) as client, patch(
            "app.routers.webhook.setting", side_effect=lambda name: config.get(name, "")
        ), patch("app.core.security.setting", return_value="test-secret"), patch(
            "app.routers.webhook.get_store", return_value=SimpleNamespace(pool=AsyncMock())
        ) as store, self.assertLogs("uvicorn.error", "INFO") as logs:
            result = client.post("/api/whatsapp/webhook", content=raw, headers={"x-hub-signature-256": signature})

        self.assertEqual(result.status_code, 200)
        output = next(line for line in logs.output if "debug payload:" in line)
        self.assertEqual(json.loads(output.split("\n", 1)[1]), body)
        store.return_value.pool.execute.assert_awaited_once()
