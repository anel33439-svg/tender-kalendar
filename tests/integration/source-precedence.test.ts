import { PGlite } from "@electric-sql/pglite";
import { and, eq, sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { PgliteSession } from "drizzle-orm/pglite/session";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eisSourceChecks, lotStatusHistory, organizationMembers, organizations, sourceSnapshots, tenderLots, tenderNotices, users } from "../../db/schema";
import { normalizeSnapshot } from "../../domain/sources/diff";
import { createTestDb } from "../helpers/db";
import auction from "../fixtures/eis/44-auction.json";

const org = "00000000-0000-4000-8000-00000000600a";
const otherOrg = "00000000-0000-4000-8000-00000000600b";
const user = "00000000-0000-4000-8000-00000000601a";
const now = new Date("2026-08-17T08:00:00Z");
const checkedAt = new Date("2026-08-19T08:00:00Z");

describe("EIS snapshots and official deadlines", () => {
  let testDb: Awaited<ReturnType<typeof createTestDb>>;
  const scope = () => testDb.db.forOrganization(user, org);
  beforeAll(async () => {
    testDb = await createTestDb();
    await testDb.privilegedDb.insert(organizations).values([
      { id: org, name: "Engineering", timezone: "Europe/Moscow" },
      { id: otherOrg, name: "Second organization", timezone: "Europe/Moscow" },
    ]);
    await testDb.privilegedDb.insert(users).values({ id: user });
    await testDb.privilegedDb.insert(organizationMembers).values([
      { userId: user, organizationId: org, role: "specialist" },
      { userId: user, organizationId: otherOrg, role: "specialist" },
    ]);
    await scope().seedProcedureTemplates();
  }, 15_000);
  afterAll(async () => testDb?.close());

  async function importNotice(registryNumber: string, lots = auction.notice.lots) {
    const notice = await scope().createNotice({
      title: auction.notice.title, law: "44_fz", procedure: "electronic_auction", source: "eis",
      sourceReference: registryNumber,
    });
    const snapshot = { id: "initial", notice: { ...auction.notice, registryNumber, lots } };
    await scope().applySourceChanges({ noticeId: notice.id, snapshot, detectedAt: now });
    return { notice, snapshot };
  }

  it("recalculates proposal dates without overwriting completed work or manual edits", async () => {
    const { notice, snapshot: initial } = await importNotice(auction.notice.registryNumber);
    const [lot] = (await scope().getSourceState(notice.id)).lots;
    for (const to of ["assessment", "awaiting_decision", "participating"] as const) {
      await scope().transitionLot(lot.id, { to, occurredAt: now });
    }
    const template = (await scope().listProcedureTemplates()).find((item) => item.procedure === "electronic_auction")!;
    const plan = await scope().generateParticipationPlan(lot.id, template.id, now);
    const technical = plan.tasks.find((item) => item.key === "technical_proposal")!;
    const finished = plan.tasks.find((item) => item.key === "price_proposal_check")!;
    const manualDeadlineAt = new Date("2026-08-22T08:00:00Z");
    await scope().updatePlanTask(lot.id, technical.id, {
      manualDeadlineAt, executorLabel: "Engineering", comment: "Check attachment",
    });
    await scope().updatePlanTask(lot.id, finished.id, { status: "done" });
    const snapshot = { id: "extended", notice: { ...initial.notice, updatedAt: "2026-08-18T08:00:00Z",
      lots: [{ ...initial.notice.lots[0], submissionAt: "2026-09-02T08:00:00Z" }] } };
    const result = await scope().applySourceChanges({ noticeId: notice.id, snapshot, detectedAt: checkedAt });
    expect(await scope().getLot(lot.id)).toMatchObject({ sourceSubmissionAt: new Date("2026-09-02T08:00:00Z") });
    const after = await scope().getParticipationPlan(lot.id);
    expect(after?.tasks.find((item) => item.id === technical.id)).toMatchObject({
      // Seven business days before the preserved manual deadline, not the extended source date.
      officialDeadlineAt: new Date("2026-09-02T08:00:00Z"), plannedStartAt: new Date("2026-08-13T08:00:00Z"),
      manualDeadlineAt, executorLabel: "Engineering", comment: "Check attachment",
    });
    expect(after?.tasks.find((item) => item.id === finished.id)).toMatchObject({
      status: "done", officialDeadlineAt: finished.officialDeadlineAt, plannedStartAt: finished.plannedStartAt,
    });
    const changes = await scope().listSourceChanges(notice.id);
    expect(changes).toEqual([expect.objectContaining({
      field: "submissionAt", oldValue: "2026-08-28T08:00:00.000Z", newValue: "2026-09-02T08:00:00.000Z",
      reviewState: "review_required", lotId: lot.id, detectedAt: checkedAt, affectedTaskIds: expect.arrayContaining([technical.id]),
    })]);
    expect(changes[0].affectedTaskIds).not.toContain(finished.id);
    expect(result.changes).toEqual(changes);
    expect(await scope().applySourceChanges({ noticeId: notice.id, snapshot, detectedAt: new Date("2026-08-20T08:00:00Z") }))
      .toMatchObject({ disposition: "replayed", changes: [] });
    expect(await scope().applySourceChanges({ noticeId: notice.id, snapshot: { ...initial, id: "old-resend" }, detectedAt: checkedAt }))
      .toMatchObject({ disposition: "stale", changes: [] });
    expect(await scope().listSourceChanges(notice.id)).toEqual(changes);
    expect(changes[0].reviewedAt).toBeNull();
    await scope().reviewSourceChange(changes[0].id);
    const [reviewed] = await scope().listSourceChanges(notice.id);
    expect(reviewed.reviewedAt).toBeInstanceOf(Date);
    await expect(scope().reviewSourceChange(changes[0].id)).rejects.toThrow();
    expect((await scope().listSourceChanges(notice.id))[0].reviewedAt).toEqual(reviewed.reviewedAt);
    const report = await scope().metrics.report(new Date("2027-01-01T00:00Z"));
    expect(report.months.find(m => m.month === "2026-08")).toMatchObject({ detection: 1440 });
    expect(report.months.find(m => m.month === "2026-09")?.official).toBeGreaterThan(0);
    expect((await testDb.db.forOrganization(user, otherOrg).metrics.report()).months[0].detection).toBeNull();
  });

  it("cancels active lots once and preserves terminal outcomes", async () => {
    const lots = [auction.notice.lots[0], { ...auction.notice.lots[0], sourceLotId: "lot-2", lotNumber: "2" }];
    const { notice, snapshot } = await importNotice("1000000000000000002", lots);
    const [active, terminal] = (await scope().getSourceState(notice.id)).lots;
    await scope().transitionLot(terminal.id, { to: "assessment", occurredAt: now });
    await scope().transitionLot(terminal.id, { to: "awaiting_decision", occurredAt: now });
    await scope().transitionLot(terminal.id, { to: "declined", occurredAt: now, reason: "Insufficient time" });
    const cancelledSnapshot = { id: "cancelled", notice: { ...snapshot.notice, cancelled: true,
      updatedAt: checkedAt.toISOString() } };
    await scope().applySourceChanges({ noticeId: notice.id, snapshot: cancelledSnapshot, detectedAt: checkedAt });
    await scope().applySourceChanges({ noticeId: notice.id, snapshot: cancelledSnapshot, detectedAt: checkedAt });
    expect(await scope().getLot(active.id)).toMatchObject({ status: "cancelled" });
    expect(await scope().getLot(terminal.id)).toMatchObject({ status: "declined" });
    expect((await scope().getSourceState(notice.id)).monitoringActive).toBe(false);
    expect(await testDb.privilegedDb.select().from(lotStatusHistory).where(and(
      eq(lotStatusHistory.lotId, active.id), eq(lotStatusHistory.toStatus, "cancelled"),
    ))).toHaveLength(1);
  });

  it("records safe check health and enforces notice ownership", async () => {
    const { notice, snapshot } = await importNotice("1000000000000000003");
    const outsider = testDb.db.forOrganization(user, otherOrg);
    await expect(outsider.applySourceChanges({ noticeId: notice.id, snapshot, detectedAt: now }))
      .rejects.toMatchObject({ code: "not_found" });
    await expect(outsider.getSourceState(notice.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(scope().recordSourceCheckFailure(notice.id, checkedAt, "secret" as never))
      .rejects.toMatchObject({ code: "invalid_input" });
    await scope().recordSourceCheckFailure(notice.id, checkedAt, "unavailable");
    await scope().recordSourceCheckFailure(notice.id, checkedAt, "unavailable");
    expect(await scope().getSourceState(notice.id)).toMatchObject({ lastAttemptedAt: checkedAt,
      lastSuccessfulAt: now, consecutiveFailures: 1, lastErrorCode: "unavailable" });
    const later = new Date("2026-08-19T11:00:00Z");
    await scope().applySourceChanges({ noticeId: notice.id, snapshot, detectedAt: later });
    expect(await scope().getSourceState(notice.id)).toMatchObject({ lastAttemptedAt: later,
      lastSuccessfulAt: later, consecutiveFailures: 0, lastErrorCode: null });
  });

  it("rolls back the new snapshot and cancellation when recording workflow history fails", async () => {
    const { notice, snapshot } = await importNotice("1000000000000000004");
    const [lot] = (await scope().getSourceState(notice.id)).lots;
    const cancelled = { id: "cancelled", notice: { ...snapshot.notice, cancelled: true,
      updatedAt: checkedAt.toISOString() } };
    await testDb.privilegedDb.execute(sql`alter table lot_status_history add constraint test_block_source_cancellation
      check (to_status <> 'cancelled') not valid`);
    try {
      await expect(scope().applySourceChanges({ noticeId: notice.id, snapshot: cancelled, detectedAt: checkedAt }))
        .rejects.toMatchObject({ code: "storage_failure", message: "Unable to complete the tender operation" });
      expect(await scope().getLot(lot.id)).toMatchObject({ status: "found" });
      expect((await scope().getSourceState(notice.id)).snapshot?.providerSnapshotId).toBe("initial");
      expect(await scope().listSourceChanges(notice.id)).toEqual([]);
      expect(await testDb.privilegedDb.select().from(sourceSnapshots)
        .where(eq(sourceSnapshots.noticeId, notice.id))).toHaveLength(1);
    } finally {
      await testDb.privilegedDb.execute(sql`alter table lot_status_history drop constraint test_block_source_cancellation`);
    }
    expect(await scope().applySourceChanges({ noticeId: notice.id, snapshot: cancelled, detectedAt: checkedAt }))
      .toMatchObject({ disposition: "applied" });
    expect(await scope().getLot(lot.id)).toMatchObject({ status: "cancelled" });
  });

  it("rejects an identity change or conflicting payload for a snapshot ID", async () => {
    const { notice, snapshot } = await importNotice("1000000000000000005");
    await expect(scope().applySourceChanges({ noticeId: notice.id, detectedAt: checkedAt,
      snapshot: { ...snapshot, notice: { ...snapshot.notice, cancelled: true } },
    })).rejects.toMatchObject({ code: "conflict" });
    await expect(scope().applySourceChanges({ noticeId: notice.id, detectedAt: checkedAt,
      snapshot: { ...snapshot, id: "unexpected", notice: { ...snapshot.notice, sourceId: "different" } },
    })).rejects.toMatchObject({ code: "invalid_input" });
    expect((await scope().getSourceState(notice.id)).snapshot?.providerSnapshotId).toBe("initial");
  });

  it("cannot roll back a newer applied deadline with an unseen revision and the same provider timestamp", async () => {
    const { notice, snapshot } = await importNotice("1000000000000000006");
    const updatedAt = "2026-08-18T08:00:00Z";
    const newer = { id: "applied", notice: { ...snapshot.notice, updatedAt, changeMarker: "applied",
      lots: [{ ...snapshot.notice.lots[0], submissionAt: "2026-08-31T08:00:00Z" }] } };
    await scope().applySourceChanges({ noticeId: notice.id, snapshot: newer, detectedAt: checkedAt });
    const delayed = { id: "delayed", notice: { ...snapshot.notice, updatedAt, changeMarker: "delayed" } };
    expect(await scope().applySourceChanges({ noticeId: notice.id, snapshot: delayed,
      detectedAt: new Date("2026-08-20T08:00:00Z") })).toMatchObject({ disposition: "stale", changes: [] });
    expect(await scope().getSourceState(notice.id)).toMatchObject({
      snapshot: { providerSnapshotId: "applied" }, lots: [{ sourceSubmissionAt: new Date("2026-08-31T08:00:00Z") }],
    });
  });

  it("releases the display number of a removed lot without losing its participation history", async () => {
    const { notice, snapshot } = await importNotice("1000000000000000007");
    const [original] = (await scope().getSourceState(notice.id)).lots;
    await scope().transitionLot(original.id, { to: "assessment", occurredAt: now });
    const replacement = { id: "replacement", notice: { ...snapshot.notice, updatedAt: checkedAt.toISOString(),
      lots: [{ ...snapshot.notice.lots[0], sourceLotId: "new-lot" }] } };
    const result = await scope().applySourceChanges({ noticeId: notice.id, snapshot: replacement, detectedAt: checkedAt });
    const state = await scope().getSourceState(notice.id);
    expect(state.lots).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: original.id, sourceLotId: "lot-1", lotNumber: "1", status: "assessment", sourceListed: false }),
      expect.objectContaining({ sourceLotId: "new-lot", lotNumber: "1", status: "found", sourceListed: true }),
    ]));
    const next = state.lots.find((lot) => lot.sourceLotId === "new-lot");
    expect(next?.id).not.toBe(original.id);
    expect(result.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: "lotPresent", lotId: original.id, oldValue: true, newValue: false }),
      expect.objectContaining({ field: "lotPresent", lotId: next?.id, oldValue: false, newValue: true }),
    ]));
    expect(await testDb.privilegedDb.select().from(lotStatusHistory).where(eq(lotStatusHistory.lotId, original.id)))
      .toEqual([expect.objectContaining({ toStatus: "assessment" })]);
  });

  it("retains expired deadlines and package denominator after delisting", async () => {
    const { notice, snapshot } = await importNotice("1000000000000000135");
    const [lot] = (await scope().getSourceState(notice.id)).lots;
    for (const to of ["assessment", "awaiting_decision", "participating"] as const) {
      await scope().transitionLot(lot.id, { to, occurredAt: now });
    }
    const template = (await scope().listProcedureTemplates()).find(t => t.procedure === "electronic_auction")!;
    await scope().generateParticipationPlan(lot.id, template.id, now);
    const august = async () => (await scope().metrics.report(new Date("2027-01-01"))).months.find(m => m.month === "2026-08")!;
    const before = await august();
    expect(before.official).toBeGreaterThan(0);
    const detectedAt = new Date("2026-09-03T10:00:00Z");
    await scope().applySourceChanges({ noticeId: notice.id, detectedAt, snapshot: { id:"replaced",
      notice: { ...snapshot.notice, updatedAt: detectedAt.toISOString(), lots: [{ ...snapshot.notice.lots[0], sourceLotId:"new" }] } } });
    expect(await august()).toMatchObject({ official:before.official, total:before.total });
  });

  it.each([false, true])("restores a tax task when a deadline extension invalidates a reusable certificate (prior task: %s)",
    async (priorTask) => {
      const { notice, snapshot } = await importNotice(priorTask ? "1000000000000000009" : "1000000000000000008");
      const [lot] = (await scope().getSourceState(notice.id)).lots;
      const initialNow = new Date("2026-08-24T08:00:00Z");
      let existingId: string | undefined;
      if (priorTask) {
        const { warnings } = await scope().generateFeasibilityCheck(lot.id, initialNow);
        existingId = warnings.find((task) => task.key === "tax_certificate")!.id;
        await scope().updatePlanTask(lot.id, existingId, { comment: "Acquisition started", status: "in_progress" });
      }
      const certificate = await scope().upsertDossierDocument({
        type: "tax_clearance", title: "Tax clearance", externalUrl: "https://disk.yandex.ru/d/test", expiresOn: "2026-08-28",
      });
      try {
        for (const to of ["assessment", "awaiting_decision", "participating"] as const) {
          await scope().transitionLot(lot.id, { to, occurredAt: initialNow });
        }
        const template = (await scope().listProcedureTemplates()).find((item) => item.procedure === "electronic_auction")!;
        const plan = await scope().generateParticipationPlan(lot.id, template.id, initialNow);
        for (const doc of plan.documents.filter(d => d.stage === "submission")) {
          await scope().updateLotDocument(lot.id, doc.id, doc.key === "tax_clearance" ? { dossierDocumentId: certificate.id } :
            {status: "not_applicable", comment: "fixture"});
        }
        await scope().confirmLotChecklist(lot.id);
        expect((await scope().getParticipationPlan(lot.id))!.packageReadyAt).toBeInstanceOf(Date);
        const initialTask = plan.tasks.find((task) => task.key === "tax_certificate");
        if (priorTask) expect(initialTask).toMatchObject({ id: existingId, scheduleState: "satisfied_by_dossier" });
        else expect(initialTask).toBeUndefined();
        const detectedAt = new Date("2026-08-27T08:00:00Z");
        const extended = { id: "extended", notice: { ...snapshot.notice, updatedAt: detectedAt.toISOString(),
          lots: [{ ...snapshot.notice.lots[0], submissionAt: "2026-09-02T08:00:00Z" }] } };
        const applied = await scope().applySourceChanges({ noticeId: notice.id, snapshot: extended, detectedAt });
        expect((await scope().getParticipationPlan(lot.id))!.packageReadyAt).toBeNull();
        const tasks = (await scope().getParticipationPlan(lot.id))!.tasks.filter((task) => task.key === "tax_certificate");
        expect(tasks).toEqual([expect.objectContaining({
          ...(priorTask ? { id: existingId, comment: "Acquisition started", status: "in_progress" } : { status: "not_started" }),
          phase: "participation", officialDeadlineAt: new Date("2026-09-02T08:00:00Z"),
          plannedStartAt: new Date("2026-08-19T08:00:00Z"), scheduleState: "critical_insufficient_time",
        })]);
        expect(applied.changes).toContainEqual(expect.objectContaining({
          field: "submissionAt", affectedTaskIds: expect.arrayContaining([tasks[0].id]),
        }));
      } finally {
        await scope().upsertDossierDocument({ id: certificate.id, type: "tax_clearance", title: certificate.title, externalUrl: null });
      }
    });

  it("rejects signed or fragment-bearing source URLs before persisting any metadata", async () => {
    const { notice, snapshot } = await importNotice("1000000000000000090");
    const signed = { id: "signed", notice: { ...snapshot.notice, updatedAt: checkedAt.toISOString(),
      lots: [{ ...snapshot.notice.lots[0],
        documentLinks: ["https://docs.example.test/tender?X-Amz-Signature=synthetic-signed-secret"],
      }],
    } };
    const fragment = { id: "fragment", notice: { ...snapshot.notice, updatedAt: checkedAt.toISOString(),
      platformUrl: "https://platform.example.test/item#access_token=synthetic-secret",
    } };
    for (const next of [signed, fragment]) {
      await expect(scope().applySourceChanges({ noticeId: notice.id, snapshot: next, detectedAt: checkedAt }))
        .rejects.toMatchObject({ code: "invalid_input" });
    }
    expect(await testDb.privilegedDb.select().from(sourceSnapshots)
      .where(eq(sourceSnapshots.noticeId, notice.id))).toHaveLength(1);
    expect(await scope().listSourceChanges(notice.id)).toEqual([]);
  });
});

it("reconciles previously removed lot numbers when migrating a database from 0007", async () => {
  const client = new PGlite();
  const db = drizzle(client);
  try {
    const config = { migrationsFolder: fileURLToPath(new URL("../../db/migrations", import.meta.url)) };
    const dialect = new PgDialect();
    await dialect.migrate(readMigrationFiles(config).slice(0, 8),
      new PgliteSession<Record<string, never>, Record<string, never>>(client, dialect, undefined), config);
    await db.insert(organizations).values({ id: org, name: "Legacy company", timezone: "Europe/Moscow" });
    const [notice] = await db.insert(tenderNotices).values({ organizationId: org, source: "eis",
      sourceReference: auction.notice.registryNumber, title: auction.notice.title, law: "44_fz",
      procedure: "electronic_auction" }).returning();
    await db.execute(sql`insert into tender_lots (organization_id, notice_id, lot_number, source_lot_id, title, status)
      values (${org}, ${notice.id}, '1', 'lot-1', 'Removed', 'assessment'),
      (${org}, ${notice.id}, '2', 'lot-2', 'Current', 'found')`);
    const payload = normalizeSnapshot({ ...auction, notice: { ...auction.notice,
      lots: [{ ...auction.notice.lots[0], sourceLotId: "lot-2", lotNumber: "2" }],
    } });
    const [snapshot] = await db.insert(sourceSnapshots).values({ organizationId: org, noticeId: notice.id,
      contentHash: "test-hash", payload, providerSnapshotId: payload.id, detectedAt: now }).returning();
    await db.insert(eisSourceChecks).values({ organizationId: org, noticeId: notice.id, currentSnapshotId: snapshot.id,
      lastAttemptedAt: now, lastSuccessfulAt: now });
    await migrate(db, config);
    expect(await db.select().from(tenderLots)).toEqual(expect.arrayContaining([
      expect.objectContaining({ lotNumber: "1", sourceLotId: "lot-1", sourceListed: false, status: "assessment" }),
      expect.objectContaining({ lotNumber: "2", sourceLotId: "lot-2", sourceListed: true, status: "found" }),
    ]));
  } finally {
    await client.close();
  }
});
