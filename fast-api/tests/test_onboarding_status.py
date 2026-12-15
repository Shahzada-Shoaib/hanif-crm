import unittest
from unittest.mock import AsyncMock, patch

from app.services.onboarding import reconcile, start_onboarding


USER = {"workspaceId": "workspace-a"}


class OnboardingStatusTests(unittest.IsolatedAsyncioTestCase):
    async def test_status_remains_available_after_webhook_consumes_intent(self):
        store = AsyncMock()
        store.rows.return_value = []
        completed = {"jobs": [{"status": "complete"}]}

        with patch("app.services.onboarding.get_store", return_value=store), patch(
            "app.services.onboarding.can_access_company", return_value=True
        ), patch("app.services.onboarding.settings", return_value=completed) as settings:
            self.assertEqual(await reconcile(USER, "company-a"), completed)

        settings.assert_awaited_once_with(USER, "company-a")
        store.delete.assert_not_awaited()

    async def test_start_returns_the_timestamp_saved_for_the_attempt(self):
        store = AsyncMock()
        store.rows.return_value = []

        with patch("app.services.onboarding.get_store", return_value=store), patch(
            "app.services.onboarding.can_access_company", return_value=True
        ), patch("app.services.onboarding._onboarding_url", return_value="https://example.com/onboard"), patch(
            "app.services.onboarding.timestamp_ms", return_value=1234
        ):
            result = await start_onboarding(USER, "company-a")

        self.assertEqual(result["startedAt"], store.insert.await_args.args[1]["started_at"])
