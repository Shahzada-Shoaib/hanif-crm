import asyncio
import json
import logging
from datetime import timedelta
from uuid import uuid4

from ..database import get_store
from .onboarding import process_pending_onboarding
from .webhook import ingest

logger = logging.getLogger("uvicorn.error")


class WebhookInboxWorker:
    def __init__(self, batch_size: int = 50):
        self.batch_size = batch_size
        self._last_maintenance = 0.0

    async def run(self) -> None:
        logger.info("WhatsApp webhook inbox worker started")
        while True:
            try:
                rows = await self._claim()
                if not rows:
                    loop = asyncio.get_running_loop()
                    if loop.time() - self._last_maintenance >= 3600:
                        await self._maintenance()
                        self._last_maintenance = loop.time()
                    await asyncio.sleep(0.25)
                    continue
                await asyncio.gather(*(self._process(dict(row)) for row in rows))
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("Webhook inbox worker iteration failed")
                await asyncio.sleep(1)

    async def _claim(self):
        lease_id = uuid4()
        return await get_store().pool.fetch("""
            with candidates as (
                select event_hash from whatsapp_webhook_events
                where (status = 'pending' and next_attempt_at <= now())
                   or (status = 'processing' and lease_expires_at < now())
                order by received_at
                for update skip locked
                limit $1
            )
            update whatsapp_webhook_events e
            set status = 'processing', attempt_count = attempt_count + 1,
                lease_id = $2, lease_expires_at = now() + interval '2 minutes', error = null
            from candidates where e.event_hash = candidates.event_hash
            returning e.*
        """, self.batch_size, lease_id)

    async def _process(self, row: dict) -> None:
        try:
            payload = json.loads(row["payload"]) if isinstance(row["payload"], str) else row["payload"]
            jobs = await ingest(payload)
            for waba_id in jobs:
                await process_pending_onboarding(waba_id)
        except Exception as error:
            delay = timedelta(seconds=min(2 ** min(row["attempt_count"], 10), 900))
            terminal = row["attempt_count"] >= 12
            await get_store().pool.execute("""
                update whatsapp_webhook_events
                set status = $2, next_attempt_at = now() + $3::interval,
                    lease_id = null, lease_expires_at = null, error = $4
                where event_hash = $1 and lease_id = $5
            """, row["event_hash"], "failed" if terminal else "pending", delay, str(error)[:2000], row["lease_id"])
            logger.exception("WhatsApp webhook event processing failed | event_hash=%s", row["event_hash"])
            return
        await get_store().pool.execute("""
            update whatsapp_webhook_events
            set status = 'processed', processed_at = now(), lease_id = null, lease_expires_at = null
            where event_hash = $1 and lease_id = $2
        """, row["event_hash"], row["lease_id"])

    async def _maintenance(self) -> None:
        await get_store().pool.execute("""
            delete from whatsapp_webhook_events
            where status = 'processed' and processed_at < now() - interval '7 days'
        """)
