# Hanif CRM FastAPI backend

Copy `.env.example` to `.env`, set `DATABASE_URL` to the local PostgreSQL database, and fill in the Meta and CRM values. For example:

```env
DATABASE_URL=postgresql://postgres:YOUR_PASSWORD@127.0.0.1:5432/YOUR_DATABASE
```

```powershell
python -m pip install -r requirements.txt
python -m uvicorn main:app --reload --port 8000
```

## Database migrations

The imported database must contain the complete schema and functions from the Supabase dump. On API or worker startup, the backend applies new numbered SQL files from `migrations/` and records them in `public.crm_schema_migrations`. Each migration runs once in numeric order; applied migration files must not be edited.

Existing databases need a one-time baseline because they have no migration history yet. First verify which migration files are already reflected in the VPS database and take a backup. For a VPS using this Docker Compose setup, run the following from the repository root, replacing `VERSION` with the last verified migration number:

```sh
docker compose build backend
docker compose run --rm backend python migrate.py --baseline VERSION
docker compose up -d --build backend
```

Baseline records history only; it does not execute SQL. Do not guess the version. After baseline, new migrations run automatically on API and worker startup.

Migration `003_conversations_and_pagination.sql` backfills persistent conversation summaries, adds cursor-pagination indexes and installs the functions used by the inbox. Migration `005_message_revisions.sql` preserves original message bodies while recording WhatsApp edits and deletions. Migration `006_message_reactions.sql` stores message reactions, `007_multi_tenant_users.sql` adds database-backed accounts and sessions, `008_simple_saas_workspaces.sql` separates SaaS workspaces from companies with per-user company access, and `009_onboarding_intent.sql` safely binds hosted onboarding to the selected company.

Do not deploy the backend before all matching migrations have completed successfully. On the first login after migration 007, the configured `CRM_ADMIN_USERNAME` (default `admin`) and `CRM_ADMIN_PASSWORD` create the initial super-admin account.

Public registration creates a workspace admin. That admin creates companies, connects WhatsApp numbers and gives team users access to one or more companies. The super-admin sees account summaries only and cannot open tenant inboxes.

Meta webhook URL: `https://YOUR-PUBLIC-API/api/whatsapp/webhook` (the shorter `/webhook` alias also works).

To inspect full webhook JSON during local debugging, set `WHATSAPP_WEBHOOK_DEBUG_PAYLOAD=true` in `.env` and restart the backend. This logs verified WhatsApp payloads, including account events and events for unimported numbers. To log only one number, leave full logging off and set `WHATSAPP_WEBHOOK_DEBUG_PHONE_ID`. Payloads can include customer details and message text. Turn off debug logging and restart when finished.

The API includes tenant-scoped user sessions, companies, connections, inbox messages, sending, SSE updates, hosted-onboarding status, coexistence history requests, signed webhook ingestion, and encrypted Meta tokens.

## WhatsApp campaigns

Migrations `010_campaigns.sql`, `011_campaign_report_metadata.sql`, and `013_campaign_delivery_engine.sql` are applied automatically on startup if not already recorded. Existing broadcasts use their template name as the display name when no custom name was saved.

Campaign delivery is intentionally not run inside the web API process. Production needs two independently scalable services from the same image:

```text
uvicorn main:app --host 0.0.0.0 --port 8000
python worker.py
```

Run multiple `worker.py` replicas for capacity and availability. Recipient leasing uses PostgreSQL `FOR UPDATE SKIP LOCKED`; a Redis token bucket coordinates Meta throughput and sender-recipient limits across all replicas. Configure `REDIS_URL` and keep `BROADCAST_REQUIRE_REDIS=true` in production. If Redis is temporarily unavailable, campaign delivery retries independently while webhook/onboarding and import processing remain active. The worker reads Meta's current phone-number throughput, enforces the business portfolio's moving 24-hour unique-recipient tier, routes current marketing categories to `/marketing_messages`, and applies error-code-specific retry policy. Do not run the removed in-process worker in production.

Spreadsheet imports up to 2 MB retain the immediate preview flow. Larger CSV/XLSX files, up to `CAMPAIGN_IMPORT_MAX_BYTES`, upload directly from the browser to the configured S3-compatible `CAMPAIGN_OBJECT_BUCKET`; completion freezes the mutable upload into a worker-only key, then the import worker streams inspection and inserts validated recipients in 5,000-row PostgreSQL COPY chunks. Configure bucket CORS to allow `PUT` from `FRONTEND_URL`. Uploaded source objects are deleted after a successful import. Add a bucket lifecycle rule that expires both `campaign-imports/` and `campaign-imports-ready/` objects after two days so abandoned or failed uploads cannot accumulate. Large imports support text templates and approved template images; templates requiring a new image/video header should currently use the immediate flow.

Use a connected WhatsApp account with `whatsapp_business_management` and `whatsapp_business_messaging` permissions. Subscribe the Meta app to `messages`, `user_preferences`, `message_template_status_update`, `template_category_update`, `business_capability_update`, and `phone_number_quality_update`. The HTTP webhook verifies and durably queues signed events; an idempotent inbox processor runs with the API so onboarding and inbox updates do not depend on Redis or the campaign worker.

In your Meta app's WhatsApp webhook configuration, subscribe to `message_template_status_update` for live template review updates. The Campaigns page refreshes the selected account's templates when the event arrives. Open the page or click **Refresh templates** to fetch current status directly from Meta.

Campaigns is available to workspace admins. The Templates tab loads Meta's current status for the sender's WhatsApp account. The editor supports text, image or video headers, a footer, and website, call or quick-reply buttons. It also supports CRM examples and compatible Meta utility library templates. Meta's `hello_world` sample appears when the connected account provides it.

For image and video templates, upload a sample for the Meta review and choose the file to send when preparing a broadcast. JPEG and PNG headers accept up to 5 MB. MP4 headers accept up to 16 MB and Meta requires H.264 video with AAC or no audio. The broadcast uses one header file for all recipients. A website button can end with `{{1}}`; map the corresponding Excel column to its URL suffix. If Meta rejects an app-level sample upload, configure a same-app token with upload access in `META_TEMPLATE_UPLOAD_ACCESS_TOKEN`. If a reverse proxy limits uploads, allow at least 19 MB for the combined spreadsheet and media request.

Use `.xlsx` or UTF-8 `.csv` with headers on the first row, phone numbers with country codes, and a column recording WhatsApp consent as `Yes`. The preview shows personalized samples and skipped rows before you confirm the send. Inbound STOP, UNSUBSCRIBE, and OPT OUT replies suppress future campaigns for that company. Admins can also record an opt-out from the Broadcasts tab. If a send could not be confirmed, check delivery before sending to that recipient again.

## Local WhatsApp media storage

Incoming images, videos, audio, stickers, and documents are downloaded in the background when their webhook is received. By default they are stored under `fast-api/storage/media/<phone-number-id>/<media-id>`. The authenticated media endpoint serves the local copy and downloads it from Meta on demand if the background download has not completed yet.

Set `MEDIA_ROOT` to move the files without changing the application code:

```env
# Local development (relative paths are resolved from fast-api/)
MEDIA_ROOT=storage/media

# Example VPS location
# MEDIA_ROOT=/var/lib/hanif-crm/media
```

Keep this directory private and back it up separately. Do not expose it as a public Nginx static directory.
