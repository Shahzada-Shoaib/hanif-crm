import argparse
import asyncio
import logging

from app.core.config import required
from app.db_migrations import baseline_migrations, run_migrations


def main() -> None:
    parser = argparse.ArgumentParser(description="Apply Hanif CRM database migrations.")
    parser.add_argument(
        "--baseline",
        metavar="VERSION",
        help="record verified existing migrations as applied without executing SQL",
    )
    args = parser.parse_args()
    database_url = required("DATABASE_URL")

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    if args.baseline is not None:
        asyncio.run(baseline_migrations(database_url, args.baseline))
    else:
        asyncio.run(run_migrations(database_url))


if __name__ == "__main__":
    main()
