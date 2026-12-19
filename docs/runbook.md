# Operations runbook

Release decision: **NO-GO for production and live EIS**. Fixture/manual rehearsal is available. This repository has no approved live EIS adapter. Health is not approval to release. Qualified Russian legal review, hosting and processor review, native PostgreSQL 18 verification, live OAuth/Disk/messenger acceptance and a successful restore drill are prerequisites.

## Local setup

Use Node 24, pnpm 11.25.0. Run `pnpm install --frozen-lockfile`, copy `.env.example` to `.env`, generate independent AUTH_SECRET and ENCRYPTION_KEY, run `docker compose up -d --wait`, `pnpm exec drizzle-kit migrate`, then `pnpm exec tsx --env-file-if-exists=.env db/seed.ts`. Start separate terminals with `pnpm dev` and `pnpm worker`. Never run the fixture server against production. Before seeding obtain Yandex UserInfo `id` and `default_email` for the invited account; these supply PILOT_SPECIALIST_YANDEX_ID and PILOT_SPECIALIST_EMAIL. Routine seed does not restore revoked membership.

## Deployment prerequisites and process

Provision reviewed Yandex Cloud Managed PostgreSQL **18** with private networking, TLS verification, restricted web/worker roles and encrypted backups in approved Russian infrastructure. Confirm the chosen service actually supports PG18 before provisioning; no availability claim or deployment is made here. Native PG18 was unavailable on the implementation host. PGlite cannot verify native locking, multi-process pg-boss behavior or managed restore compatibility.

Inject secrets into both processes from an encrypted secret store at runtime, never image layers, Git, browser bundles or logs. Set APP_URL/AUTH_URL to the HTTPS origin and explicit organization timezone. Build with `pnpm build`; run web with `pnpm start` and worker with `pnpm worker` under separately restartable supervisors. Run migrations once as a maintenance identity before starting the new version; back up first, inspect migrations and test the same upgrade on a restored staging database. Seed only the reviewed invitation. Do not automatically roll back a schema with older code: restore to an isolated database and validate compatibility first.

Restrict database network access, enforce HTTPS and secure proxy headers. Suppress query strings on both `/api/auth/callback/yandex` and `/api/integrations/yandex/callback`; redact Authorization, Cookie, request bodies and connection strings everywhere. Configure bounded log retention after legal approval. Do not log document paths, comments or message bodies.

## Health and outages

`GET /api/health` is a public, noncached, fixed-vocabulary operational summary; it exposes no identifiers, counts, credentials or raw errors. Database status requires a successful tenant membership query. Worker status uses the persisted heartbeat from a completed five-minute stale-check handler: missing, stale after ten minutes, or future clock value returns HTTP 503; database failure returns unknown worker/source. It does not prove messenger delivery. Source freshness checks active EIS notices: two failures, missing success, or success older than six hours is stale. No active notices is not_monitored. Source decision is always NO-GO and mode manual; HTTP 200 only asserts web/database/worker readiness. Monitor each source field separately; do not interpret HTTP 200 as live-source readiness. Restrict probe traffic at the ingress. Source inspection currently scales with active notices and is intended for the single pilot, not large fleets.

On worker 503 inspect supervisor status, database connectivity and queue backlog using a maintenance account; restart worker, wait one completed five-minute cycle and recheck. Check clock synchronization. Never manually advance heartbeat to hide failure. On source staleness inspect the attention queue and last successful check, inform the specialist through the agreed human procedure, and compare official EIS/ETP dates manually. Never retry by scraping an unapproved channel. With EIS NO-GO create manual notices/lots, record verified official deadlines as manual entries, retain source references and review changes independently; the operator must check the official source at least every three hours and before submission. The application does not guarantee detection or delivery during manual mode.

Notification failure: verify the specialist destination, provider grant and retry queue without printing credentials. Delivery receipts can be uncertain; retries may duplicate. Never treat a sent message as proof of reading or submission. Web state and official ETP receipts remain authoritative.

## Backup and restore drill

Before production choose and approve RPO/RTO and retention; proposed pilot targets are RPO 24h, RTO 4h, daily encrypted backup retained 30 days, with a pre-upgrade snapshot. These are unverified targets, not guarantees. Enable managed backups/PITR and alerts, restrict backup access, and separately escrow the encryption key and provider secret recovery instructions. A database backup without ENCRYPTION_KEY cannot recover Disk tokens. Yandex Disk files require the corporate Disk backup policy separately.

For a portable drill use PostgreSQL 18 tools with a service file and a protected pgpass file (never put passwords on command lines): `pg_dump --dbname=service=tender_backup --format=custom --file=tender.dump`. Encrypt and checksum the artifact before transfer. Restore into an isolated empty PG18 database using `pg_restore --dbname=service=tender_restore --no-owner --no-acl tender.dump`. Keep worker stopped and egress blocked; do not reuse live messenger destinations or OAuth grants. Apply only required forward migrations, verify row counts, memberships, audit history, official/manual separation, document metadata and report export, then measure RPO/RTO. Do not send notifications as part of a drill. Record backup timestamp, checksum, restore duration and reviewer; securely expire drill copies. No restore drill has been executed here.

## Revocation, rotation and deletion

Disable the specialist user and remove membership in a transaction using a reviewed maintenance procedure; verify an existing session is denied. Revoke the Yandex login grant in the account and rotate AUTH_SECRET to invalidate all sessions when required. Disk: use Documents → Disconnect; pending revocation blocks browsing and must be retried until provider revocation succeeds. If application access is unavailable revoke from the corporate Yandex account, then remove local encrypted connection through reviewed maintenance. Never delete pending credentials first while a provider grant remains usable. Rotate messenger bot tokens at their providers and update injected secrets; clear destinations when notifications must stop. ENCRYPTION_KEY rotation requires controlled decrypt/re-encrypt migration of every encrypted token, tested on an isolated copy; changing the variable alone loses access.

Deletion is a maintenance operation, not a shipped self-service feature. Verify requester and authority, revoke grants, disable access, inventory organization-owned records and audit/legal holds, delete dependent records in FK order in a transaction, and verify absence before approval. Disk files remain on Disk and need a separate owner-authorized process. Expire backups by policy; after any restore reapply the deletion ledger before enabling access. Approve retention and legal holds with qualified Russian counsel first; do not promise immediate deletion from retained immutable backups.

## Verification (isolated fixtures only)

`pnpm release:gate` runs unit, integration, all browser tests, lint, typecheck and build sequentially. No empty-suite success flags. Install browser once with `pnpm exec playwright install chromium`. Integration tests apply migrations in disposable PGlite; no native PG18 claim. The release-gate browser file checks operational health, login boundary, critical work and CSV; manual-workflow, documents, login and reports-settings specs cover two-lot independence, source diff/readiness, unknown expiry and mocked Disk OAuth. Source-jobs and notifications integration suites cover source override preservation, staleness and Telegram/MAX HTTP mocks. All suites are required: a browser smoke alone is not the gate.

Windows fallback when node --import tsx fails uv_os_get_passwd ENOMEM, in terminal A at repository root:

```powershell
node --input-type=module -e 'import os from "node:os"; import {syncBuiltinESMExports} from "node:module"; const original=os.userInfo; os.userInfo=(...args)=>{try{return original(...args)}catch(e){if(e.info?.code!=="ENOMEM")throw e; return {username:process.env.USERNAME}}}; syncBuiltinESMExports(); await import("tsx"); await import("./tests/helpers/dashboard-server.ts");'
```

In terminal B set `$env:PLAYWRIGHT_REUSE_SERVER='1'` and `$env:PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to the installed chrome-headless-shell.exe, then run `pnpm release:gate`. Start from a fresh fixture server each full run; stop terminal A afterwards. The fixture database and HTTP mocks never authorize live acceptance. Production gate remains blocked on native PG18 migrations/locking/pg-boss concurrency, verified restore, legal review and live provider acceptance.

Setup review notes: the optional Node `.env not found` diagnostic is harmless when variables are injected by the supervisor; do not create a production .env solely to suppress it. The Windows fixture-server self-start/teardown remains an explicit managed lifecycle, not verified Playwright automatic teardown. Replacing a dossier file retains the prior version label; the specialist must review/edit that label when replacing metadata. This minor does not certify document content or revision authenticity.
