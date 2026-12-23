# Tender Calendar MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a pilot-ready single-organization web application that tracks 44-FZ/223-FZ tender lots from assessment through contract signing, calculates the critical preparation path, monitors EIS changes every three hours, links Yandex Disk documents, and notifies one tender specialist through Telegram and MAX.

**Architecture:** A single TypeScript repository contains a Next.js web application and a Node.js background worker. PostgreSQL is the system of record and job queue; source, storage, calendar, and notification integrations sit behind narrow provider interfaces so the manual/fixture MVP works before production credentials are supplied. Official EIS fields, internal planning fields, snapshots, and audit events remain separate.

**Tech Stack:** Node.js 24 LTS, pnpm, Next.js 16.5+, TypeScript, React, Tailwind CSS, shadcn/ui, PostgreSQL 18, Drizzle ORM, pg-boss, Auth.js with Yandex ID OAuth, FullCalendar Standard, Zod, date-fns, Vitest, Testing Library, MSW, Playwright, Docker Compose.

**Spec:** `../outputs/2026-12-17-tender-calendar-design.md`

## Global Constraints

- The pilot covers electronic auction, electronic request for quotations, and electronic competition under 44-FZ and 223-FZ.
- Each lot is an independent participation unit with its own decision, plan, document readiness, security, submission, and outcome.
- Only the tender specialist has an account in MVP; director, engineer, accountant, and other executors are labels recorded by the specialist.
- Only the tender specialist receives Telegram and MAX notifications; messages link to the web app and never mutate state.
- Active EIS sources are checked every 3 hours; a detected change is queued for notification immediately, with a 15-minute post-detection delivery target.
- Two failed checks or more than 6 hours without a successful check create a critical stale-source alert.
- Official EIS values and internal planning overrides are stored separately; source changes never erase manual statuses, assignees, comments, or overrides.
- Yandex Disk stores files; the application stores links and metadata only and does not ingest file contents.
- Use editable company defaults: tax certificate 10 business days; bid security 5 business days; director signature 5 business days; technical proposal 7 business days plus a 3-day check; price proposal 2 days plus a 24-hour confirmation.
- If the latest safe start is in the past, create the task immediately with `critical_insufficient_time`.
- Store timestamps in UTC and display them in the organization timezone.
- Do not store passwords, passport data, SNILS, personal telephone numbers, electronic-signature keys, payment-card data, document scans, or messenger contents.
- Production deployment remains portable; local development uses Docker Compose and the target managed database is PostgreSQL 18 in Yandex Cloud after legal and infrastructure review.
- No AI extraction, public tender search, ETP account automation, billing, mobile app, or direct notifications to other roles in MVP.

## Review Focus

- A four-business-day quotation window with a ten-business-day tax-certificate lead time must create an immediate critical risk, not a negative or missing date; Task 3 pins this.
- A multi-lot notice must keep decisions, checklists, and outcomes isolated per lot while sharing notice metadata; Task 5 pins this.
- An EIS deadline change must update the official value and proposed plan without deleting a manual internal override or completed task; Task 7 pins this.
- A document with unknown expiry or missing relative-validity input must never count as ready; Task 6 pins this.
- Re-running a source check or notification job after failure must not duplicate changes, tasks, or messages; Tasks 7, 11, and 12 pin this.

---

## Planned File Structure

```text
tender-calendar/
  app/
    (auth)/login/page.tsx
    (dashboard)/layout.tsx
    (dashboard)/attention/page.tsx
    (dashboard)/calendar/page.tsx
    (dashboard)/tenders/page.tsx
    (dashboard)/tenders/[lotId]/page.tsx
    (dashboard)/documents/page.tsx
    (dashboard)/settings/page.tsx
    api/auth/[...nextauth]/route.ts
    api/health/route.ts
    api/integrations/yandex/callback/route.ts
  components/
    attention/
    calendar/
    documents/
    tenders/
    ui/
  db/
    client.ts
    schema/
    migrations/
    seed.ts
  domain/
    calendar/
    documents/
    tenders/
    sources/
    notifications/
    metrics/
  integrations/
    eis/
    yandex-disk/
    telegram/
    max/
  jobs/
    boss.ts
    registry.ts
    source-sync.ts
    notifications.ts
    stale-sources.ts
  lib/
    auth.ts
    env.ts
    encryption.ts
    result.ts
  worker/index.ts
  tests/
    fixtures/
    integration/
    e2e/
  docs/decisions/
  docker-compose.yml
  drizzle.config.ts
  next.config.ts
  package.json
  playwright.config.ts
  vitest.config.ts
```

## Task 1: Repository, Runtime, and Test Harness

**Files:**
- Create: `tender-calendar/package.json`
- Create: `tender-calendar/pnpm-lock.yaml`
- Create: `tender-calendar/tsconfig.json`
- Create: `tender-calendar/next.config.ts`
- Create: `tender-calendar/vitest.config.ts`
- Create: `tender-calendar/playwright.config.ts`
- Create: `tender-calendar/docker-compose.yml`
- Create: `tender-calendar/.env.example`
- Create: `tender-calendar/lib/env.ts`
- Test: `tender-calendar/tests/unit/env.test.ts`

**Interfaces:**
- Produces: `env` parsed by Zod with `DATABASE_URL`, `AUTH_SECRET`, `APP_URL`, `ENCRYPTION_KEY`, optional Yandex/Telegram/MAX credentials, and `ORGANIZATION_TIMEZONE`.
- Produces: commands `pnpm dev`, `pnpm worker`, `pnpm test`, `pnpm test:integration`, `pnpm test:e2e`, `pnpm lint`, `pnpm typecheck`, `pnpm build`.

- [ ] **Step 1: Scaffold Next.js in `tender-calendar/` and initialize Git**

Run `pnpm create next-app@latest tender-calendar --ts --tailwind --eslint --app --src-dir=false --import-alias "@/*"`, then `git init` inside the new directory. Pin Node to `24` in `.nvmrc` and `package.json#engines`.

- [ ] **Step 2: Add the test and runtime dependencies**

Install Vitest, Testing Library, jsdom, MSW, Playwright, Zod, Drizzle, PostgreSQL driver, pg-boss, Auth.js, date-fns, FullCalendar Standard, and Radix/shadcn dependencies. Do not add Redis, GraphQL, Redux, or an AI SDK.

- [ ] **Step 3: Write the failing environment tests**

Assert that missing required variables return a structured validation error, optional integration variables may be absent in manual mode, and a malformed `ENCRYPTION_KEY` is rejected.

- [ ] **Step 4: Run the environment test and verify failure**

Run: `pnpm vitest run tests/unit/env.test.ts`  
Expected: FAIL because `lib/env.ts` is absent.

- [ ] **Step 5: Implement `lib/env.ts`**

Export `parseEnv(input: NodeJS.ProcessEnv): AppEnv` and lazy `getEnv(): AppEnv`. Never parse production secrets at module import in tests.

- [ ] **Step 6: Add Docker Compose and verification scripts**

Use PostgreSQL 18 and a healthcheck. Add a separate `test` database URL. Run `pnpm lint`, `pnpm typecheck`, and the environment test.

- [ ] **Step 7: Commit**

```bash
git add .
git commit -m "chore: scaffold tender calendar"
```

## Task 2: Database Foundation and Tenant Boundary

**Files:**
- Create: `tender-calendar/db/client.ts`
- Create: `tender-calendar/db/schema/organizations.ts`
- Create: `tender-calendar/db/schema/users.ts`
- Create: `tender-calendar/db/schema/audit.ts`
- Create: `tender-calendar/db/schema/index.ts`
- Create: `tender-calendar/drizzle.config.ts`
- Create: `tender-calendar/db/seed.ts`
- Test: `tender-calendar/tests/integration/tenant-boundary.test.ts`

**Interfaces:**
- Produces: `Db` from `createDb(databaseUrl: string)`.
- Produces: `requireOrganizationScope(userId: string, organizationId: string): Promise<OrganizationMembership>`.
- Produces: `writeAuditEvent(input: AuditEventInput): Promise<void>`.
- Consumes: `AppEnv` from Task 1.

- [ ] **Step 1: Write the failing tenant-boundary integration tests**

Create two organizations and assert that a user in organization A cannot query or mutate organization B. Assert audit events contain pseudonymous user ID, action, object type/ID, and UTC timestamp but no IP, phone, or document contents.

- [ ] **Step 2: Run the integration test and verify failure**

Run: `pnpm vitest run tests/integration/tenant-boundary.test.ts`  
Expected: FAIL because schema and guard do not exist.

- [ ] **Step 3: Implement the minimal schema and guards**

Create `organizations`, `users`, `organization_members`, and `audit_log`. Every business table added later must include `organization_id` and use repository functions that require it.

- [ ] **Step 4: Generate and apply the migration**

Run Drizzle generation and migration against the test database. Seed one pilot organization and one specialist.

- [ ] **Step 5: Run tests**

Run tenant-boundary tests plus `pnpm typecheck`.

- [ ] **Step 6: Commit**

```bash
git add db drizzle.config.ts tests/integration/tenant-boundary.test.ts
git commit -m "feat: add tenant-safe database foundation"
```

## Task 3: Business Calendar and Critical-Path Engine

**Files:**
- Create: `tender-calendar/domain/calendar/types.ts`
- Create: `tender-calendar/domain/calendar/business-calendar.ts`
- Create: `tender-calendar/domain/calendar/schedule.ts`
- Create: `tender-calendar/db/schema/business-calendar.ts`
- Test: `tender-calendar/domain/calendar/schedule.test.ts`
- Test: `tender-calendar/tests/integration/business-calendar.test.ts`

**Interfaces:**
- Produces: `BusinessCalendar.isBusinessDay(date: PlainDate): boolean`.
- Produces: `subtractDuration(anchor: Date, duration: DurationRule, calendar: BusinessCalendar): Date`.
- Produces: `calculateLatestStart(input: ScheduleInput): ScheduleResult` where result is `{ latestStart, state: 'normal' | 'due' | 'critical_insufficient_time' }`.

- [ ] **Step 1: Write failing unit tests for exact default rules**

Cover 10 business days for tax certificate, 5 business days for bid security and director signature, 7 business days plus 3-day check for technical proposal, and 2 days plus 24-hour confirmation for price proposal.

- [ ] **Step 2: Add the Review Focus test**

With a submission deadline four business days away and a ten-business-day tax-certificate lead time, assert `critical_insufficient_time` and a latest start before `now`.

- [ ] **Step 3: Run tests and verify failure**

Run: `pnpm vitest run domain/calendar/schedule.test.ts`  
Expected: FAIL because the calendar engine is absent.

- [ ] **Step 4: Implement the calendar engine**

Use organization timezone and explicit holiday/weekend rows. Never infer Russian holidays from locale alone. Support `business_days`, `calendar_days`, and `hours`.

- [ ] **Step 5: Implement editable calendar storage and import boundary**

Create `business_calendar_days` with source and verification metadata. Add `importCalendarDays(rows: CalendarDayInput[])`; production source selection remains an environment/infrastructure decision, while pilot days are seedable and editable.

- [ ] **Step 6: Run unit and integration tests**

Run calendar tests with DST/timezone edge cases, year boundary, weekend, and consecutive holidays.

- [ ] **Step 7: Commit**

```bash
git add domain/calendar db/schema/business-calendar.ts tests/integration/business-calendar.test.ts
git commit -m "feat: calculate tender critical paths"
```

## Task 4: Authentication and Single-Specialist Session

**Files:**
- Create: `tender-calendar/lib/auth.ts`
- Create: `tender-calendar/app/api/auth/[...nextauth]/route.ts`
- Create: `tender-calendar/app/(auth)/login/page.tsx`
- Create: `tender-calendar/middleware.ts`
- Modify: `tender-calendar/db/schema/users.ts`
- Test: `tender-calendar/tests/integration/auth.test.ts`
- Test: `tender-calendar/tests/e2e/login.spec.ts`

**Interfaces:**
- Produces: `auth()` session with `userId` and `organizationId` only.
- Produces: `requireSpecialistSession(): Promise<SpecialistSession>`.
- Consumes: tenant guard from Task 2.

- [ ] **Step 1: Write failing session and route-protection tests**

Assert no password column exists, unauthenticated dashboard access redirects to login, and Yandex identity maps only to a pre-invited specialist record.

- [ ] **Step 2: Run tests and verify failure**

Run auth integration tests; expect missing Auth.js configuration.

- [ ] **Step 3: Configure Auth.js with Yandex ID OAuth**

Request only identity scopes needed for login. Keep Yandex Disk authorization as a separate explicit connection so login does not silently grant file access.

- [ ] **Step 4: Add login UI and middleware**

Show the organization name and a single «Войти через Яндекс ID» action. Reject accounts not pre-invited to the pilot organization.

- [ ] **Step 5: Run integration and Playwright login tests**

Mock OAuth in tests. Verify cookies are secure in production and session output contains no OAuth tokens.

- [ ] **Step 6: Commit**

```bash
git add lib/auth.ts app/api/auth app/\(auth\) middleware.ts db/schema/users.ts tests
git commit -m "feat: authenticate pilot specialist"
```

## Task 5: Tender Notice, Lots, Decisions, and Workflow

**Files:**
- Create: `tender-calendar/db/schema/tenders.ts`
- Create: `tender-calendar/domain/tenders/types.ts`
- Create: `tender-calendar/domain/tenders/workflow.ts`
- Create: `tender-calendar/domain/tenders/repository.ts`
- Test: `tender-calendar/domain/tenders/workflow.test.ts`
- Test: `tender-calendar/tests/integration/multi-lot.test.ts`

**Interfaces:**
- Produces: `createNotice(input: CreateNoticeInput): Promise<TenderNotice>`.
- Produces: `createLot(input: CreateLotInput): Promise<TenderLot>`.
- Produces: `transitionLot(lotId: string, transition: LotTransition, actor: SpecialistSession): Promise<TenderLot>`.
- Produces: states from the design: `found`, `assessment`, `awaiting_decision`, `participating`, `preparation`, `ready`, `submitted`, `procedure`, `won`, `lost`, `rejected`, `contract_signed`, `declined`, `cancelled`, `archived`.

- [ ] **Step 1: Write failing workflow tests**

Assert allowed transitions, mandatory reason for decline/rejection, director decision recorded by the specialist, and actual event time stored separately from entry time.

- [ ] **Step 2: Add the multi-lot Review Focus integration test**

Create one notice with two lots; accept one and decline the other. Assert their plans, document readiness, security state, and outcomes do not cross while notice metadata and source snapshots are shared.

- [ ] **Step 3: Run tests and verify failure**

Run workflow and multi-lot tests; expect missing schema and services.

- [ ] **Step 4: Implement schema and workflow service**

Create `tender_notices`, `tender_lots`, `lot_decisions`, `lot_status_history`, and source/manual date fields. Enforce transitions in the domain service, not only the UI.

- [ ] **Step 5: Run tests and migration checks**

Run unit/integration suites and verify organization scope on every repository method.

- [ ] **Step 6: Commit**

```bash
git add db/schema/tenders.ts domain/tenders tests/integration/multi-lot.test.ts
git commit -m "feat: model tender lot workflow"
```

## Task 6: Tasks, Templates, and Document Readiness

**Files:**
- Create: `tender-calendar/db/schema/tasks.ts`
- Create: `tender-calendar/db/schema/documents.ts`
- Create: `tender-calendar/domain/documents/templates.ts`
- Create: `tender-calendar/domain/documents/readiness.ts`
- Create: `tender-calendar/domain/tenders/plan.ts`
- Test: `tender-calendar/domain/documents/readiness.test.ts`
- Test: `tender-calendar/tests/integration/plan-generation.test.ts`

**Interfaces:**
- Produces: `generateFeasibilityCheck(lotId: string, now: Date): Promise<FeasibilityResult>` before director decision.
- Produces: `generateParticipationPlan(lotId: string, templateId: string): Promise<ParticipationPlan>` after approval.
- Produces: `evaluateDocumentReadiness(input: DocumentReadinessInput): ReadinessResult`.

- [ ] **Step 1: Write failing readiness tests**

Cover valid-on-submission, expires-before-submission, absent, unknown-expiry, relative-validity-without-issue-date, and explicitly not-applicable with mandatory comment.

- [ ] **Step 2: Add the unknown-expiry Review Focus test**

Assert unknown expiry or missing issue date cannot return `ready`.

- [ ] **Step 3: Write failing plan-generation tests**

Assert feasibility warnings exist before director approval, full tasks are generated only after participation approval, and preliminary tasks close with `not_participating` after decline.

- [ ] **Step 4: Run tests and verify failure**

Run readiness and plan-generation tests; expect missing services.

- [ ] **Step 5: Implement schemas and services**

Create task dependencies, external executor labels, configurable duration rules, per-lot required-document confirmation, corporate dossier metadata, and manual override audit.

- [ ] **Step 6: Seed default templates**

Seed the seven tender-specific documents, corporate dossier types, and the exact default durations from Global Constraints for all three pilot procedure types.

- [ ] **Step 7: Run tests**

Run unit/integration suites and verify repeated plan generation is idempotent.

- [ ] **Step 8: Commit**

```bash
git add db/schema/tasks.ts db/schema/documents.ts domain/documents domain/tenders/plan.ts tests
git commit -m "feat: track tender document readiness"
```

## Task 7: Source Adapter, Snapshots, Diff, and Precedence

**Files:**
- Create: `tender-calendar/integrations/eis/source.ts`
- Create: `tender-calendar/integrations/eis/fixture-source.ts`
- Create: `tender-calendar/integrations/eis/probe.ts`
- Create: `tender-calendar/domain/sources/types.ts`
- Create: `tender-calendar/domain/sources/diff.ts`
- Create: `tender-calendar/domain/sources/apply-change.ts`
- Create: `tender-calendar/db/schema/sources.ts`
- Create: `tender-calendar/tests/fixtures/eis/*.json`
- Create: `tender-calendar/docs/decisions/eis-source.md`
- Test: `tender-calendar/domain/sources/diff.test.ts`
- Test: `tender-calendar/tests/integration/source-precedence.test.ts`

**Interfaces:**
- Produces: `EisSource.fetchNotice(registryNumber: string): Promise<SourceNotice>`.
- Produces: `EisSource.fetchChanges(sourceId: string, since: Date): Promise<SourceSnapshot>`.
- Produces: `diffSnapshots(previous: SourceSnapshot, next: SourceSnapshot): SourceChange[]`.
- Produces: `applySourceChanges(input: ApplySourceChangesInput): Promise<ApplySourceChangesResult>`.

- [ ] **Step 1: Create the technical probe and decision template**

The probe accepts 5–10 real registry numbers from environment/config and records field coverage, lot identity, update timestamps, latency, limits, and errors without persisting document contents. `eis-source.md` records the official channel, legal basis, required credentials, and go/no-go result.

- [ ] **Step 2: Write failing fixture contract tests**

For auction, quotation, and competition under both laws, assert normalized notice, lots, submission deadline, procedure date when present, security requirements, ETP link, and change/cancellation markers.

- [ ] **Step 3: Write failing diff and precedence tests**

Assert exact old/new values, no change event for identical snapshots, stable event identity, and cancellation behavior.

- [ ] **Step 4: Add the precedence Review Focus test**

Set a manual internal override and complete a task, then apply an EIS deadline change. Assert official date updates, proposed dates recalculate, override and completed task remain, and a review-required diff is created.

- [ ] **Step 5: Run tests and verify failure**

Run source tests; expect missing adapter and domain logic.

- [ ] **Step 6: Implement fixture source, snapshots, and diff**

Use canonical JSON normalization and content hash. Keep raw source snapshot separate from normalized business rows. Make `applySourceChanges` idempotent by source snapshot ID and change fingerprint.

- [ ] **Step 7: Run the live technical probe**

Run only with approved official endpoint/credentials and network permission. If submission deadlines or change markers cannot be obtained reliably for all pilot types, record `NO-GO` and keep the pilot in manual/fixture source mode; do not replace the official channel with unapproved scraping.

- [ ] **Step 8: Run tests and commit**

```bash
git add integrations/eis domain/sources db/schema/sources.ts tests docs/decisions/eis-source.md
git commit -m "feat: track EIS snapshots and changes"
```

## Task 8: Manual MVP Web Experience

**Files:**
- Create: `tender-calendar/app/(dashboard)/layout.tsx`
- Create: `tender-calendar/app/(dashboard)/attention/page.tsx`
- Create: `tender-calendar/app/(dashboard)/tenders/page.tsx`
- Create: `tender-calendar/app/(dashboard)/tenders/[lotId]/page.tsx`
- Create: `tender-calendar/app/(dashboard)/calendar/page.tsx`
- Create: `tender-calendar/components/attention/*`
- Create: `tender-calendar/components/tenders/*`
- Create: `tender-calendar/components/calendar/*`
- Test: `tender-calendar/tests/e2e/manual-workflow.spec.ts`
- Test: `tender-calendar/tests/e2e/accessibility.spec.ts`

**Interfaces:**
- Consumes: session, tender workflow, plans, readiness, and schedule services from Tasks 3–6.
- Produces: deep-linkable routes `/attention`, `/tenders`, `/tenders/:lotId`, `/calendar`.

- [ ] **Step 1: Write the failing end-to-end happy path**

Log in, create a two-lot manual notice, assess one lot, record participation, generate its plan, mark technical proposal ready, record bid security, submit, win, and sign the contract. Assert the second lot remains untouched.

- [ ] **Step 2: Write the failing attention-priority test**

Assert ordering: insufficient-time risks, unreviewed EIS changes, tasks due to start, expiring documents, missing decision/owner, then upcoming dates.

- [ ] **Step 3: Run Playwright and verify failure**

Expected: routes and components are absent.

- [ ] **Step 4: Implement the dashboard shell and manual flows**

Use Inter, 14px working text, tabular numerals, neutral surfaces, 8px card radius, one blue primary action, and text/icon/color status. Use FullCalendar Standard month/week and a mobile list.

- [ ] **Step 5: Add keyboard and responsive checks**

Test visible focus, form labels, non-color status, 200% zoom layout, and mobile list at 390px. Run axe or equivalent automated accessibility checks.

- [ ] **Step 6: Run E2E, unit, type, and lint checks**

Run `pnpm test`, `pnpm test:e2e`, `pnpm typecheck`, and `pnpm lint`.

- [ ] **Step 7: Commit**

```bash
git add app components tests/e2e
git commit -m "feat: add tender control dashboard"
```

## Task 9: Corporate Dossier and Yandex Disk

**Files:**
- Create: `tender-calendar/integrations/yandex-disk/client.ts`
- Create: `tender-calendar/integrations/yandex-disk/oauth.ts`
- Create: `tender-calendar/integrations/yandex-disk/types.ts`
- Create: `tender-calendar/lib/encryption.ts`
- Create: `tender-calendar/app/api/integrations/yandex/callback/route.ts`
- Create: `tender-calendar/app/(dashboard)/documents/page.tsx`
- Create: `tender-calendar/components/documents/*`
- Test: `tender-calendar/tests/integration/yandex-disk.test.ts`
- Test: `tender-calendar/tests/e2e/documents.spec.ts`

**Interfaces:**
- Produces: `YandexDiskClient.list(path: string)`, `metadata(path: string)`, `createFolder(path: string)`, and `getOpenUrl(path: string)`.
- Produces: `createTenderFolderStructure(registryNumber: string, lotNumber: string): Promise<TenderFolderLinks>`.
- Consumes: encrypted secret storage and document repository from Task 6.

- [ ] **Step 1: Write failing OAuth, encryption, and client tests**

Use MSW. Assert tokens are encrypted at rest, never returned to the browser/session/log, refresh correctly, and are deleted on disconnect.

- [ ] **Step 2: Write failing folder and link tests**

Assert idempotent creation of dossier/templates/tender subfolders and stable stored links without moving files when document status changes.

- [ ] **Step 3: Run tests and verify failure**

Expected: client and encryption services absent.

- [ ] **Step 4: Implement the REST client and explicit Disk connection**

Request minimum Disk scopes. Do not download or index contents. Persist resource ID/path/link and metadata only.

- [ ] **Step 5: Implement the dossier UI**

Allow selecting/linking a file, entering issue/expiry/relative-validity data, and showing valid, expiring, absent, and unknown states.

- [ ] **Step 6: Run tests and commit**

```bash
git add integrations/yandex-disk lib/encryption.ts app/api/integrations app/\(dashboard\)/documents components/documents tests
git commit -m "feat: link Yandex Disk documents"
```

## Task 10: Job Queue and Three-Hour Source Sync

**Files:**
- Create: `tender-calendar/jobs/boss.ts`
- Create: `tender-calendar/jobs/registry.ts`
- Create: `tender-calendar/jobs/source-sync.ts`
- Create: `tender-calendar/jobs/stale-sources.ts`
- Create: `tender-calendar/worker/index.ts`
- Test: `tender-calendar/tests/integration/source-jobs.test.ts`

**Interfaces:**
- Produces jobs `source.sync`, `source.stale-check`, and `notification.deliver`.
- Produces: `registerJobs(boss: PgBoss, deps: WorkerDependencies): Promise<void>`.
- Consumes: source adapter and change application from Task 7.

- [ ] **Step 1: Write failing scheduling tests**

Assert one dispatcher runs every three hours, enqueues one job per active source, and respects per-source concurrency.

- [ ] **Step 2: Write failing stale-source tests**

Assert first failure records degradation without user alert; two consecutive failures or six hours stale creates one critical event; recovery closes the stale state.

- [ ] **Step 3: Add idempotency tests**

Re-run the same source job and assert no duplicate snapshot, change, plan recalculation, or notification event.

- [ ] **Step 4: Run tests and verify failure**

Expected: job registry absent.

- [ ] **Step 5: Implement pg-boss worker and schedules**

Use job singleton/debounce keys based on organization/source/check window. Keep web and worker processes independently startable.

- [ ] **Step 6: Run integration tests and commit**

```bash
git add jobs worker tests/integration/source-jobs.test.ts
git commit -m "feat: schedule reliable EIS checks"
```

## Task 11: Telegram and MAX Notification Providers

**Files:**
- Create: `tender-calendar/domain/notifications/provider.ts`
- Create: `tender-calendar/domain/notifications/service.ts`
- Create: `tender-calendar/db/schema/notifications.ts`
- Create: `tender-calendar/integrations/telegram/provider.ts`
- Create: `tender-calendar/integrations/max/provider.ts`
- Create: `tender-calendar/jobs/notifications.ts`
- Test: `tender-calendar/domain/notifications/service.test.ts`
- Test: `tender-calendar/tests/integration/notification-providers.test.ts`

**Interfaces:**
- Produces: `NotificationProvider.send(input: NotificationMessage): Promise<DeliveryReceipt>`.
- Produces: `queueNotification(event: NotificationEvent): Promise<NotificationDelivery>`.
- Consumes: deep links from Task 8 and pg-boss from Task 10.

- [ ] **Step 1: Write failing message-format tests**

Assert every message contains tender/lot, required action, official and internal deadlines, responsible role, risk reason, and deep link; assert there are no state-changing buttons.

- [ ] **Step 2: Write failing delivery/deduplication tests**

Use unique key `organization + event + recipient + channel`. Assert retry after transient error, terminal failure logging, and no second message for the same event/channel.

- [ ] **Step 3: Add the notification Review Focus test**

Run the same notification job twice and assert exactly one provider call and one external-message ID.

- [ ] **Step 4: Run tests and verify failure**

Expected: provider contract and delivery table absent.

- [ ] **Step 5: Implement Telegram and MAX providers**

Use official HTTP APIs, request timeout, rate limiting, sanitized logs, and provider-neutral error codes. Only the specialist chat IDs are addressable.

- [ ] **Step 6: Run tests and commit**

```bash
git add domain/notifications db/schema/notifications.ts integrations/telegram integrations/max jobs/notifications.ts tests
git commit -m "feat: notify tender specialist"
```

## Task 12: Metrics, Audit, and Pilot Report

**Files:**
- Create: `tender-calendar/domain/metrics/queries.ts`
- Create: `tender-calendar/domain/metrics/report.ts`
- Create: `tender-calendar/app/(dashboard)/settings/page.tsx`
- Create: `tender-calendar/app/(dashboard)/reports/page.tsx`
- Create: `tender-calendar/components/reports/*`
- Test: `tender-calendar/domain/metrics/report.test.ts`
- Test: `tender-calendar/tests/e2e/pilot-report.spec.ts`

**Interfaces:**
- Produces: `buildPilotReport(input: PilotReportInput): Promise<PilotReport>`.
- Produces metrics: missed official/internal deadlines, incomplete-package rejections, source detection latency, specialist acknowledgement latency, readiness before internal deadline, immediate critical tasks, decline/rejection reasons.

- [ ] **Step 1: Write failing metric tests**

Assert actual event time is distinct from entry time, late entry cannot look on-time, and historical baseline is optional.

- [ ] **Step 2: Write failing report tests**

With no historical baseline, label month one as baseline and begin comparison in month two. With imported baseline, compare month one to it without fabricating percentages for missing data.

- [ ] **Step 3: Run tests and verify failure**

Expected: report service absent.

- [ ] **Step 4: Implement metrics and report UI**

Show counts, median reaction time, and readiness proportion with numerator/denominator. Provide CSV export; do not add a chart library unless the table is insufficient.

- [ ] **Step 5: Add editable company defaults**

Settings must cover timezone, duration rules, business-calendar exceptions, source activation, notification channels, and Yandex Disk connection. Every change writes an audit event.

- [ ] **Step 6: Run tests and commit**

```bash
git add domain/metrics app/\(dashboard\)/settings app/\(dashboard\)/reports components/reports tests
git commit -m "feat: report pilot outcomes"
```

## Task 13: Production Hardening and Release Gate

**Files:**
- Create: `tender-calendar/app/api/health/route.ts`
- Create: `tender-calendar/docs/runbook.md`
- Create: `tender-calendar/docs/privacy-data-map.md`
- Create: `tender-calendar/tests/e2e/release-gate.spec.ts`
- Modify: `tender-calendar/package.json`
- Modify: `tender-calendar/.env.example`

**Interfaces:**
- Produces: `/api/health` with separate web/database/worker/source freshness status and no secrets.
- Produces: documented backup, restore, token revocation, source outage, and manual-fallback procedures.

- [ ] **Step 1: Write the failing release-gate E2E suite**

Cover login, manual two-lot workflow, critical short-window warning, unknown document expiry, source diff with override preservation, Yandex link, Telegram/MAX mock delivery, stale-source alert, and report generation.

- [ ] **Step 2: Run the full release gate and record failures**

Run: `pnpm test && pnpm test:integration && pnpm test:e2e && pnpm lint && pnpm typecheck && pnpm build`.

- [ ] **Step 3: Implement health checks and operational documentation**

Document Yandex Cloud PostgreSQL 18 deployment, separate web/worker processes, encrypted secret injection, migrations, backups, restore drill, and manual mode when EIS is NO-GO.

- [ ] **Step 4: Create the privacy data map**

List every personal identifier, purpose, storage location, processor, retention decision, deletion path, and explicit prohibited data class. Mark legal-policy and consent texts as requiring qualified Russian legal review before production.

- [ ] **Step 5: Run the complete verification suite**

Expected: all commands exit 0, no skipped release-gate scenarios, and the EIS decision explicitly says GO or NO-GO rather than remaining blank.

- [ ] **Step 6: Run a fresh whole-branch code review**

Use `superpowers:requesting-code-review`; fix all Critical and Important findings, rerun the complete verification suite, and record residual non-blocking findings.

- [ ] **Step 7: Commit**

```bash
git add .
git commit -m "chore: prepare tender calendar pilot"
```

## Self-Review Result

- Spec coverage: all design sections map to Tasks 2–13; out-of-scope items remain excluded in Global Constraints.
- Step scan: each task has an explicit red/green test cycle, exact files, interfaces, verification commands, and a commit boundary.
- Type consistency: tenant session, schedule results, lot workflow, source snapshots/changes, document readiness, and notification delivery interfaces are defined once and consumed by later tasks.
- Review Focus: all five failure modes are assigned to explicit tests in Tasks 3, 5, 6, 7, 10, and 11.
- Proportion: the plan fixes interfaces and acceptance evidence without transcribing implementation bodies.

