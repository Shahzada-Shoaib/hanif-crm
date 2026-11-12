import unittest
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException

from app.services.auth import password_matches
from app.services.users import reset_user_password


class UserPasswordResetTests(unittest.IsolatedAsyncioTestCase):
    async def test_super_admin_can_reset_user_password_and_end_sessions(self):
        store = AsyncMock()
        store.rows.return_value = [{"id": "user-1", "role": "admin"}]
        store.update.return_value = [{"id": "user-1"}]

        with patch("app.services.users.get_store", return_value=store):
            await reset_user_password({"role": "super_admin"}, "user-1", "new-password")

        password_values = store.update.await_args.args[1]
        self.assertTrue(password_matches("new-password", password_values["password_salt"], password_values["password_hash"]))
        store.delete.assert_awaited_once_with("crm_sessions", {"user_id": "eq.user-1"})

    async def test_workspace_admin_cannot_reset_passwords(self):
        store = AsyncMock()
        with patch("app.services.users.get_store", return_value=store):
            with self.assertRaises(HTTPException) as raised:
                await reset_user_password({"role": "admin"}, "user-1", "new-password")

        self.assertEqual(raised.exception.status_code, 403)
        store.rows.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
