# Changelog

## 2026-12-22 — bounded health probes

- Added a four-second total health budget with cancellation and dedicated single-connection pool: one-second connection wait and two-second SQL timeout from connection startup, including membership validation.
- Cancelled probes destroy their connection; late results cannot overwrite cached failure or accumulate parallel loads.
- Heartbeat freshness is evaluated after loading, and live source freshness uses database evaluation time. Added timeout, recovery, cancellation/disposal and concurrent-heartbeat regressions.

## 2026-12-21 — security fixes

- Suppressed Next dev request logging for both Yandex OAuth callbacks, including trailing slashes; regression tests call the installed logger.
- Coalesced concurrent public health requests and cached success/failure for five seconds per web process. Replaced per-notice reads with a membership-scoped aggregate and a transaction-local two-second SQL timeout after membership validation.
- Removed default Docker database passwords; Compose requires two explicit values. Documented existing-volume password rotation and external proxy/APM/ingress controls.
- Added configuration, concurrent health, failure recovery, bounded transaction count and monitoring-policy regression tests. No dependency or Git-history rewrite.

## 2026-12-21 — review fixes

- Manual task deadlines now affect predecessors and are respected after source changes. Calendar and timezone edits recalculate pending schedules; completed preliminary tasks are preserved on repeated feasibility checks.
- Dossier edits reconcile preliminary warnings. Attention and notifications share stage/timing rules, skip future contract tasks and show actions for missing dates.
- Disk replacement defaults to the selected file's version and asks the specialist to recheck validity dates.
- Source notifications use deterministic multi-change summaries, including reviewed changes. Delivery reads target the event's lot/notice and current delivery keys rather than full history.
- Stale delivery completion is handled without TypeError or overwriting a newer receipt; expired local HTTP queue entries do not start a request.
- Added sanitized operational diagnostics, common input validation, domain milestone definitions and named timing/retry policies.
- Regression coverage added to unit, integration and existing browser suites. PGlite/mocks do not certify native PostgreSQL concurrency or live providers; production/live EIS remains NO-GO under the runbook.

## 2026-12-23 — deployment templates

- Added Nginx TLS proxy and separate hardened systemd services for web and worker.
- Moved tsx to runtime dependencies so the worker starts after a production-only install. Added build/migration/runtime instructions; no server deployment performed.
