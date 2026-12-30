import asyncio
import tempfile
import unittest
from contextlib import asynccontextmanager
from pathlib import Path

from app.db_migrations import (
    _apply_pending_migrations,
    _migration_body,
    _migration_files,
)


class FakeConnection:
    def __init__(self, applied=None):
        self.applied = dict(applied or {})
        self.executed_sql = []

    async def execute(self, sql, *args):
        if sql.lstrip().startswith("INSERT INTO public.crm_schema_migrations"):
            self.applied[args[0]] = True
        else:
            self.executed_sql.append(sql)

    async def fetch(self, _sql):
        return [{"filename": filename} for filename in self.applied]

    @asynccontextmanager
    async def transaction(self):
        yield


class DatabaseMigrationTests(unittest.TestCase):
    def test_migration_files_are_sorted_by_numeric_version(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "100_hundredth.sql").write_text("select 100;", encoding="utf-8")
            (root / "099_ninety_ninth.sql").write_text("select 99;", encoding="utf-8")

            migrations = _migration_files(root)

        self.assertEqual(
            [migration[1] for migration in migrations],
            ["099_ninety_ninth.sql", "100_hundredth.sql"],
        )

    def test_rejects_duplicate_versions(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "001_first.sql").write_text("select 1;", encoding="utf-8")
            (root / "001_duplicate.sql").write_text("select 2;", encoding="utf-8")

            with self.assertRaisesRegex(RuntimeError, "Duplicate migration version"):
                _migration_files(root)

    def test_removes_existing_outer_transaction_wrappers(self):
        body = _migration_body("begin;\nselect 1;\ncommit;\n", "001_test.sql")

        self.assertEqual(body.strip(), "select 1;")

    def test_existing_migrations_have_supported_transaction_wrappers(self):
        migrations = _migration_files()

        for migration in migrations:
            with self.subTest(filename=migration[1]):
                self.assertTrue(_migration_body(migration[2], migration[1]).strip())

    def test_rejects_unmatched_transaction_wrapper(self):
        with self.assertRaisesRegex(RuntimeError, "unmatched transaction wrapper"):
            _migration_body("begin;\nselect 1;\n", "001_test.sql")

    def test_runs_only_migrations_missing_from_history(self):
        first = (1, "001_first.sql", "select 1;")
        second = (2, "002_second.sql", "select 2;")
        connection = FakeConnection({first[1]: True})

        asyncio.run(_apply_pending_migrations(connection, [first, second]))

        migration_sql = [
            sql for sql in connection.executed_sql if "select 2;" in sql
        ]
        self.assertEqual(len(migration_sql), 1)
        self.assertNotIn("select 1;", "\n".join(connection.executed_sql))
        self.assertTrue(connection.applied[second[1]])

    def test_refuses_to_guess_when_migration_history_is_empty(self):
        connection = FakeConnection()
        migration = (1, "001_first.sql", "select 1;")

        with self.assertRaisesRegex(RuntimeError, "history is empty"):
            asyncio.run(_apply_pending_migrations(connection, [migration]))


if __name__ == "__main__":
    unittest.main()
