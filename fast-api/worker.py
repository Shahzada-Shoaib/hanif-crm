import asyncio
import logging

from app.database import connect, disconnect
from app.services.campaign_worker import run_delivery_worker
from app.services.campaign_import_worker import CampaignImportWorker


async def main() -> None:
    await connect()
    try:
        async with asyncio.TaskGroup() as tasks:
            tasks.create_task(run_delivery_worker())
            tasks.create_task(CampaignImportWorker().run())
    finally:
        await disconnect()


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    asyncio.run(main())
