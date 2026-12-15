import asyncio
import csv
import json
import logging
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4
from zipfile import ZipFile

from openpyxl import load_workbook

from ..core.config import setting
from ..database import get_store
from .campaign_import_storage import delete, download
from .campaign_sheets import MAX_COLUMNS, _cell_text, prepare_rows
from .campaign_templates import template_parts
from .campaigns import create_draft
from .connections import get_connection

logger = logging.getLogger("uvicorn.error")
CHUNK_SIZE = 5_000
LEASE_SECONDS = 15 * 60
HEARTBEAT_SECONDS = 60


def _temporary_directory() -> TemporaryDirectory:
    root = setting("CAMPAIGN_TEMP_ROOT")
    if root:
        Path(root).mkdir(parents=True, exist_ok=True)
    return TemporaryDirectory(dir=root or None)


def _csv_rows(path: Path):
    with path.open("r", encoding="utf-8-sig", newline="") as stream:
        yield from csv.reader(stream, strict=True)


def _xlsx_rows(path: Path):
    with ZipFile(path) as archive:
        if sum(item.file_size for item in archive.infolist()) > 500 * 1024 * 1024:
            raise ValueError("The expanded Excel file is too large.")
    workbook = load_workbook(path, read_only=True, keep_links=False)
    try:
        sheet = next((item for item in workbook.worksheets if item.sheet_state == "visible"), None)
        if sheet is None:
            raise ValueError("The workbook needs a visible worksheet.")
        if sheet.max_column and sheet.max_column > MAX_COLUMNS:
            raise ValueError(f"Use a maximum of {MAX_COLUMNS} columns.")
        sheet.reset_dimensions()
        yield from sheet.iter_rows(values_only=True)
    finally:
        workbook.close()


def iter_sheet(path: Path, extension: str):
    source = _csv_rows(path) if extension == "csv" else _xlsx_rows(path)
    for number, row in enumerate(source, 1):
        if len(row) > MAX_COLUMNS:
            raise ValueError(f"Use a maximum of {MAX_COLUMNS} columns.")
        yield number, list(row)


def inspect_file(path: Path, extension: str) -> tuple[list[str], int]:
    headers, count = [], 0
    for number, row in iter_sheet(path, extension):
        if number == 1:
            headers = [_cell_text(value) for value in row]
        elif any(value is not None and str(value).strip() for value in row):
            if any(value is not None and str(value).strip() for value in row[len(headers):]):
                raise ValueError(f"Row {number} contains data beyond the header row.")
            count += 1
    if not any(headers) or not count:
        raise ValueError("Put column names in the first row and recipients below them.")
    return headers, count


class CampaignImportWorker:
    async def run(self) -> None:
        logger.info("Campaign import worker started")
        while True:
            try:
                job = await self._claim()
                if not job:
                    await asyncio.sleep(0.5)
                    continue
                heartbeat = asyncio.create_task(self._heartbeat(job))
                try:
                    if job["source_status"] == "uploaded":
                        await self._inspect(job)
                    else:
                        await self._process(job)
                finally:
                    heartbeat.cancel()
                    await asyncio.gather(heartbeat, return_exceptions=True)
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("Campaign import worker iteration failed")
                await asyncio.sleep(1)

    async def _claim(self) -> dict | None:
        pool = get_store().pool
        async with pool.acquire() as db, db.transaction():
            row = await db.fetchrow("""
                select * from whatsapp_campaign_imports
                where status in ('uploaded','inspecting','processing')
                  and (lease_expires_at is null or lease_expires_at < now())
                order by updated_at
                for update skip locked limit 1
            """)
            if not row:
                return None
            source = "uploaded" if row["status"] in ("uploaded", "inspecting") else "processing"
            lease = uuid4()
            status = "inspecting" if source == "uploaded" else "processing"
            await db.execute("""
                update whatsapp_campaign_imports
                set status = $2, lease_id = $3,
                    lease_expires_at = now() + ($4 * interval '1 second'), updated_at = now()
                where id = $1
            """, row["id"], status, lease, LEASE_SECONDS)
        return {**dict(row), "source_status": source, "lease_id": lease, "lease_lost": False}

    async def _heartbeat(self, job: dict) -> None:
        while True:
            await asyncio.sleep(HEARTBEAT_SECONDS)
            try:
                result = await get_store().pool.execute("""
                    update whatsapp_campaign_imports
                    set lease_expires_at = now() + ($3 * interval '1 second'), updated_at = now()
                    where id = $1 and lease_id = $2
                """, job["id"], job["lease_id"], LEASE_SECONDS)
                if result != "UPDATE 1":
                    job["lease_lost"] = True
                    logger.warning("Campaign import lease was lost | import_id=%s", job["id"])
                    return
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("Campaign import heartbeat failed | import_id=%s", job["id"])

    @staticmethod
    def _assert_lease(job: dict) -> None:
        if job.get("lease_lost"):
            raise RuntimeError("Campaign import lease was lost.")

    async def _inspect(self, job: dict) -> None:
        try:
            with _temporary_directory() as directory:
                path = Path(directory) / f"upload.{job['extension']}"
                await download(job["object_key"], path)
                headers, count = await asyncio.to_thread(inspect_file, path, job["extension"])
            self._assert_lease(job)
            result = await get_store().pool.execute("""
                update whatsapp_campaign_imports
                set status = 'awaiting_mapping', headers = $3::jsonb, row_count = $4,
                    lease_id = null, lease_expires_at = null, updated_at = now()
                where id = $1 and lease_id = $2
            """, job["id"], job["lease_id"], json.dumps(headers), count)
            if result != "UPDATE 1":
                raise RuntimeError("Campaign import lease was lost before inspection completed.")
        except Exception as error:
            await self._fail(job, error)

    async def _process(self, job: dict) -> None:
        campaign_id = None
        try:
            if job.get("campaign_id"):
                await get_store().pool.execute(
                    "delete from whatsapp_campaigns where id = $1 and queued_at is null", job["campaign_id"],
                )
            sender = await get_connection(job["phone_number_id"], include_token=True)
            if not sender or sender["wabaId"] != job["waba_id"] or sender["companyId"] != job["company_id"]:
                raise ValueError("The sending number is disconnected or changed accounts.")
            template = job["template"] if isinstance(job["template"], dict) else json.loads(job["template"])
            mapping = job["mapping"] if isinstance(job["mapping"], dict) else json.loads(job["mapping"])
            header_component = job["header_component"]
            if header_component and not isinstance(header_component, dict):
                header_component = json.loads(header_component)
            parts = template_parts(template)
            user = {"workspaceId": job["workspace_id"], "id": job["created_by"]}
            campaign_id = await create_draft(user, sender, template, [], name=job["campaign_name"])
            result = await get_store().pool.execute("""
                update whatsapp_campaign_imports set campaign_id = $3, updated_at = now()
                where id = $1 and lease_id = $2
            """, job["id"], job["lease_id"], campaign_id)
            if result != "UPDATE 1":
                raise RuntimeError("Campaign import lease was lost before processing started.")
            seen, valid_count, issue_count, samples, issues = set(), 0, 0, [], []

            with _temporary_directory() as directory:
                path = Path(directory) / f"upload.{job['extension']}"
                await download(job["object_key"], path)
                iterator = iter_sheet(path, job["extension"])
                first_number, first_row = next(iterator)
                if first_number != 1:
                    raise ValueError("Spreadsheet header is missing.")
                headers = [_cell_text(value) for value in first_row]
                chunk = []
                async with get_store().pool.acquire() as db:
                    for number, row in iterator:
                        if not any(value is not None and str(value).strip() for value in row):
                            continue
                        chunk.append((number, row))
                        if len(chunk) >= CHUNK_SIZE:
                            self._assert_lease(job)
                            counts = await self._insert_chunk(
                                db, campaign_id, headers, chunk, parts, mapping,
                                seen, samples, issues, header_component,
                            )
                            valid_count += counts[0]
                            issue_count += counts[1]
                            chunk = []
                    if chunk:
                        self._assert_lease(job)
                        counts = await self._insert_chunk(
                            db, campaign_id, headers, chunk, parts, mapping,
                            seen, samples, issues, header_component,
                        )
                        valid_count += counts[0]
                        issue_count += counts[1]

            self._assert_lease(job)
            if valid_count:
                await get_store().pool.execute("""
                    update whatsapp_campaigns set created_at = now()
                    where id = $1 and queued_at is null
                """, campaign_id)
            else:
                await get_store().pool.execute(
                    "delete from whatsapp_campaigns where id = $1 and queued_at is null", campaign_id,
                )
                campaign_id = None

            result = await get_store().pool.execute("""
                update whatsapp_campaign_imports
                set status = 'ready', campaign_id = $3, valid_count = $4, issue_count = $5,
                    samples = $6::jsonb, issues = $7::jsonb,
                    lease_id = null, lease_expires_at = null, updated_at = now()
                where id = $1 and lease_id = $2
            """, job["id"], job["lease_id"], campaign_id, valid_count, issue_count,
                json.dumps(samples), json.dumps(issues))
            if result != "UPDATE 1":
                raise RuntimeError("Campaign import lease was lost before completion.")
            await delete(job["object_key"])
        except Exception as error:
            if campaign_id:
                await get_store().pool.execute("delete from whatsapp_campaigns where id = $1 and queued_at is null", campaign_id)
            await self._fail(job, error)

    async def _insert_chunk(
        self, db, campaign_id, headers, rows, parts, mapping, seen, samples, issues, header_component,
    ):
        candidates, problems = prepare_rows(headers, rows, parts, mapping, set(), seen)
        opted_out = {
            row["phone"] for row in await db.fetch("""
                select phone from whatsapp_campaign_opt_outs
                where company_id = (select company_id from whatsapp_campaigns where id = $1)
                  and phone = any($2::text[])
            """, campaign_id, [item["phone"] for item in candidates])
        } if candidates else set()
        recipients = []
        for item in candidates:
            if item["phone"] in opted_out:
                problems.append({"row": item["row"], "reason": "Recipient opted out."})
                continue
            components = item["components"]
            if header_component:
                components.insert(0, header_component)
            recipients.append(item)
        records = [
            (uuid4(), campaign_id, item["row"], item["phone"], json.dumps(item["components"]), "queued")
            for item in recipients
        ]
        if records:
            await db.copy_records_to_table(
                "whatsapp_campaign_recipients",
                records=records,
                columns=("id", "campaign_id", "row_number", "phone", "components", "status"),
            )
        for item in recipients:
            if len(samples) < 3:
                samples.append({key: item[key] for key in ("row", "phone", "message")})
        if len(issues) < 100:
            issues.extend(problems[:100 - len(issues)])
        return len(recipients), len(problems)

    async def _fail(self, job: dict, error: Exception) -> None:
        await get_store().pool.execute("""
            update whatsapp_campaign_imports
            set status = 'failed', error = $3, lease_id = null, lease_expires_at = null, updated_at = now()
            where id = $1 and lease_id = $2
        """, job["id"], job["lease_id"], str(error)[:2000])
        logger.exception("Campaign import failed | import_id=%s", job["id"])
