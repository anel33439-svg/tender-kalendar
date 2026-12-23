# Review fixes implementation plan

Goal: resolve the thirteen review findings with regressions and preserve existing user changes.
Architecture: share effective task timing and stage rules; recalculate persisted dependency graphs transactionally; keep delivery claims fenced and diagnostics sanitized.
Stack: Node 24, pnpm 11.25.0, TypeScript, Drizzle, Vitest, Playwright.
Spec: docs/specification.md; operational limits: docs/runbook.md.

Constraints: one invited specialist; organization isolation; no live EIS adapter; preserve completed work, source dates and manual choices; no secrets in diagnostics. PGlite does not certify native PostgreSQL concurrency.

Review focus: stale delivery completion; earlier manual dependency handoff; calendar/timezone changes; preliminary dossier recovery; unknown dates and multi-lot source events.

- [x] Reproduce stale delivery completion using two interleaved sends; then handle lost claims and bound provider queue waiting.
- [x] Regress earlier manual task handoffs and calendar/timezone recalculation; update scheduling and scoped mutations.
- [x] Regress preliminary dossier updates and repeated feasibility checks; reconcile obsolete warnings.
- [x] Share task stage/timing policy across reminders, attention and calendar; regress missing dates.
- [x] Regress document replacement and source-event summaries, including reviewed changes.
- [x] Add safe diagnostics, targeted notification reads and shared validation/time constants without changing integration permissions.
- [x] Run all unit, integration, browser, lint, type and build checks; update architecture/runbook and report actual limits.

Final verification: 113 unit, 113 integration and 16 browser tests passed; lint, typecheck, build and diff whitespace checks passed. Native PostgreSQL 18 multi-process concurrency and live providers remain unverified. Two prior assertions were updated to require dependency handoffs and planned starts to respect preserved manual task deadlines.

Execution: implement in this session as explicitly requested; no additional approval checkpoint. Each behavior is tested red before its fix. No merge or deployment.
