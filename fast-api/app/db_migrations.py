import logging
import re
from pathlib import Path

import asyncpg


logger = logging.getLogger(__name__)
MIGRATIONS_DIR = Path(__file__).resolve().parents[1] / "migrations"
MIGRATION_LOCK_ID = 18347623
HISTORY_TABLE = "public.crm_schema_migrations"
MIGRATION_FILENAME = re.compile(r"^(\d+)_([a-zA-Z0-9_-]+)\.sql$")


def _migration_files(migrations_dir: Path = MIGRATIONS_DIR) -> list[tuple[int, str, str]]:
    files = []
    versions = set()
    for path in sorted(migrations_dir.glob("*.sql")):
        match = MIGRATION_FILENAME.fullmatch(path.name)
        if not match:
            raise RuntimeError(f"Invalid migration filename: {path.name}")

        version = int(match.group(1))
        if version in versions:
            raise RuntimeError(f"Duplicate migration version: {version}")
        versions.add(version)
        content = path.read_text(encoding="utf-8")
        if not content.strip():
            raise RuntimeError(f"Migration file is empty: {path.name}")

        files.append((version, path.name, content))
    return sorted(files)


def _migration_body(sql: str, filename: str) -> str:
    lines = sql.splitlines()
    non_empty = [index for index, line in enumerate(lines) if line.strip()]
    if not non_empty:
        raise RuntimeError(f"Migration file is empty: {filename}")

    first = lines[non_empty[0]].strip().lower()
    last = lines[non_empty[-1]].strip().lower()
    has_begin = first == "begin;"
    has_commit = last == "commit;"
    if has_begin != has_commit:
        raise RuntimeError(f"Migration has an unmatched transaction wrapper: {filename}")
    if has_begin:
        lines[non_empty[0]] = ""
        lines[non_empty[-1]] = ""
    return "\n".join(lines)


async def _lock(connection: asyncpg.Connection) -> None:
    await connection.fetchval("SELECT pg_advisory_lock($1)", MIGRATION_LOCK_ID)


async def _unlock(connection: asyncpg.Connection) -> None:
    await connection.fetchval("SELECT pg_advisory_unlock($1)", MIGRATION_LOCK_ID)


async def _ensure_history_table(connection: asyncpg.Connection) -> None:
    await connection.execute(
        f"""
        CREATE TABLE IF NOT EXISTS {HISTORY_TABLE} (
            filename text PRIMARY KEY,
            applied_at timestamptz NOT NULL DEFAULT now()
        )
        """
    )


async def _apply_pending_migrations(
    connection: asyncpg.Connection,
    migrations: list[tuple[int, str, str]],
) -> None:
    await _ensure_history_table(connection)

    applied_rows = await connection.fetch(f"SELECT filename FROM {HISTORY_TABLE}")
    if not applied_rows:
        raise RuntimeError(
            "Database migration history is empty. Verify the existing database, "
            "then run `python migrate.py --baseline <last-confirmed-version>` once."
        )

    applied = {row["filename"] for row in applied_rows}
    known_files = {filename for _, filename, _ in migrations}
    unknown_files = set(applied) - known_files
    if unknown_files:
        raise RuntimeError(
            "Applied migration file is missing from this release: "
            + ", ".join(sorted(unknown_files))
        )

    for _, filename, sql in migrations:
        if filename in applied:
            continue

        logger.info("Applying database migration %s", filename)
        async with connection.transaction():
            await connection.execute(_migration_body(sql, filename))
            await connection.execute(
                f"""
                INSERT INTO {HISTORY_TABLE} (filename)
                VALUES ($1)
                """,
                filename,
            )

    logger.info("Database migrations are up to date.")


async def run_migrations(
    database_url: str,
    migrations_dir: Path = MIGRATIONS_DIR,
) -> None:
    migrations = _migration_files(migrations_dir)
    if not migrations:
        raise RuntimeError(f"No SQL migrations found in {migrations_dir}.")

    connection = await asyncpg.connect(database_url)
    locked = False
    try:
        await _lock(connection)
        locked = True
        await _apply_pending_migrations(connection, migrations)
    finally:
        try:
            if locked:
                await _unlock(connection)
        finally:
            await connection.close()


async def baseline_migrations(
    database_url: str,
    baseline_version: str,
    migrations_dir: Path = MIGRATIONS_DIR,
) -> None:
    migrations = _migration_files(migrations_dir)
    try:
        version = int(baseline_version)
    except ValueError as error:
        raise RuntimeError("Baseline version must be a migration number, e.g. 016.") from error

    selected = [migration for migration in migrations if migration[0] <= version]
    if not selected or selected[-1][0] != version:
        raise RuntimeError(f"No migration exists with version {baseline_version}.")

    connection = await asyncpg.connect(database_url)
    locked = False
    try:
        await _lock(connection)
        locked = True
        await _ensure_history_table(connection)

        applied_count = await connection.fetchval(
            f"SELECT count(*) FROM {HISTORY_TABLE}"
        )
        if applied_count:
            raise RuntimeError("Migration history is already populated; baseline was not applied.")

        has_existing_schema = await connection.fetchval(
            """
            SELECT EXISTS (
                SELECT 1
                FROM pg_class AS relation
                JOIN pg_namespace AS schema ON schema.oid = relation.relnamespace
                WHERE schema.nspname = 'public'
                  AND relation.relkind IN ('r', 'p')
                  AND relation.relname <> 'crm_schema_migrations'
            )
            """
        )
        if not has_existing_schema:
            raise RuntimeError(
                "No existing public tables were found. Baseline is only for a "
                "database whose schema has already been verified."
            )

        async with connection.transaction():
            await connection.executemany(
                f"""
                INSERT INTO {HISTORY_TABLE} (filename)
                VALUES ($1)
                """,
                [(filename,) for _, filename, _ in selected],
            )

        logger.info(
            "Recorded migrations through %s as already applied. No SQL was executed.",
            selected[-1][1],
        )
    finally:
        try:
            if locked:
                await _unlock(connection)
        finally:
            await connection.close()
