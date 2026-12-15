import unittest
from unittest.mock import AsyncMock, patch

from app.services.webhook_events import _contact_row, save_contacts


class ContactSyncTests(unittest.IsolatedAsyncioTestCase):
    def test_deleted_contact_keeps_name_from_sync_payload(self):
        row = _contact_row({
            "type": "contact",
            "action": "delete",
            "contact": {"phone_number": "+92 300 1234567", "full_name": "Ali Khan"},
            "metadata": {"timestamp": 1_700_000_000},
        }, "business-phone-id")

        self.assertEqual(row["name"], "Ali Khan")
        self.assertEqual(row["status"], "deleted")

    async def test_deleting_existing_contact_only_updates_status_and_timestamp(self):
        store = AsyncMock()
        store.rows.return_value = [{"contact_id": "923001234567"}]
        value = {"state_sync": [{
            "type": "contact",
            "action": "delete",
            "contact": {"phone_number": "+92 300 1234567"},
            "metadata": {"timestamp": 1_700_000_000},
        }]}

        with patch("app.services.webhook_events.get_store", return_value=store), patch(
            "app.services.webhook_events.publish", new_callable=AsyncMock,
        ):
            await save_contacts(value, "business-phone-id")

        store.update.assert_awaited_once_with(
            "contacts",
            {"status": "deleted", "timestamp": 1_700_000_000_000},
            {
                "phone_number_id": "eq.business-phone-id",
                "contact_id": "eq.923001234567",
            },
        )
        store.insert.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
