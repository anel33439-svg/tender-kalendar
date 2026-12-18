import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { lotStatusHistory, organizationMembers, organizations, sourceSnapshots, users } from "../../db/schema";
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
      officialDeadlineAt: new Date("2026-09-02T08:00:00Z"), plannedStartAt: new Date("2026-08-24T08:00:00Z"),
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
});
