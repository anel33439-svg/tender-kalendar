import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OrganizationScopeError } from "../../db/client";
import { auditLog, organizationMembers, organizations, users } from "../../db/schema";
import { lotDecisions, lotStatusHistory, tenderLots } from "../../db/schema/tenders";
import { TenderWorkflowError } from "../../domain/tenders/workflow";
import { createTestDb } from "../helpers/db";

const orgA = "00000000-0000-4000-8000-00000000300a";
const orgB = "00000000-0000-4000-8000-00000000300b";
const userA = "00000000-0000-4000-8000-00000000301a";
const userB = "00000000-0000-4000-8000-00000000301b";
const revokedUser = "00000000-0000-4000-8000-00000000301c";
const occurredAt = new Date("2026-08-14T08:30:00Z");
const sourceSubmissionAt = new Date("2026-08-31T08:00:00Z");
const manualSubmissionAt = new Date("2026-08-27T08:00:00Z");
const noticeInput = {
  source: "eis",
  sourceReference: "0167200003426000051",
  title: "Engineering equipment installation",
  customerName: "Example contracting authority",
  law: "44_fz",
  procedure: "electronic_auction",
} as const;

describe("organization-scoped tender lots", () => {
  let testDb: Awaited<ReturnType<typeof createTestDb>>;
  const scopeA = () => testDb.db.forOrganization(userA, orgA);
  const scopeB = () => testDb.db.forOrganization(userB, orgB);

  beforeAll(async () => {
    testDb = await createTestDb();
    await testDb.privilegedDb.insert(organizations).values([
      { id: orgA, name: "Organization A", timezone: "Europe/Moscow" },
      { id: orgB, name: "Organization B", timezone: "Europe/Moscow" },
    ]);
    await testDb.privilegedDb.insert(users).values([{ id: userA }, { id: userB }, { id: revokedUser }]);
    await testDb.privilegedDb.insert(organizationMembers).values([
      { organizationId: orgA, userId: userA, role: "specialist" },
      { organizationId: orgB, userId: userB, role: "specialist" },
      { organizationId: orgA, userId: revokedUser, role: "specialist" },
    ]);
  }, 15_000);

  afterAll(async () => testDb?.close());

  async function createDecisionLot() {
    const scope = scopeA();
    const notice = await scope.createNotice({ ...noticeInput, source: "manual", sourceReference: null });
    const lot = await scope.createLot({ noticeId: notice.id, title: "Works" });
    await scope.transitionLot(lot.id, { to: "assessment", occurredAt });
    return scope.transitionLot(lot.id, { to: "awaiting_decision", occurredAt });
  }

  it("shares one notice while keeping outcome, readiness and dates independent per lot", async () => {
    const scope = scopeA();
    const notice = await scope.createNotice(noticeInput);
    const a = await scope.createLot({
      noticeId: notice.id, title: "Ventilation", lotNumber: "1", sourceSubmissionAt, manualSubmissionAt,
    });
    const b = await scope.createLot({
      noticeId: notice.id, title: "Water supply", lotNumber: "2", sourceSubmissionAt,
    });
    for (const lot of [a, b]) {
      await scope.transitionLot(lot.id, { to: "assessment", occurredAt });
      await scope.transitionLot(lot.id, { to: "awaiting_decision", occurredAt });
    }
    await scope.transitionLot(a.id, { to: "participating", occurredAt });
    await scope.updateLotReadiness(a.id, {
      planStatus: "generated", documentReadiness: "ready", bidSecurityStatus: "deposit_transferred",
    });
    await scope.transitionLot(b.id, { to: "declined", reason: "No capacity", occurredAt });

    expect(await scope.getLot(a.id)).toMatchObject({
      noticeId: notice.id, status: "participating", sourceSubmissionAt, manualSubmissionAt,
      planStatus: "generated", documentReadiness: "ready", bidSecurityStatus: "deposit_transferred",
    });
    expect(await scope.getLot(b.id)).toMatchObject({
      noticeId: notice.id, status: "declined", sourceSubmissionAt, manualSubmissionAt: null,
      planStatus: "not_generated", documentReadiness: "not_checked", bidSecurityStatus: "not_started",
    });
    expect(await scope.getNotice(notice.id)).toMatchObject(noticeInput);
  });

  it("records the director's decision, fixed audit actor and separate event and entry times", async () => {
    const lot = await createDecisionLot();
    const transition = { to: "declined", occurredAt, reason: "  No capacity  ", userId: userB } as const;
    await testDb.db.transitionLot(lot.id, transition, { userId: userA, organizationId: orgA });

    const [decision] = await testDb.privilegedDb.select().from(lotDecisions).where(eq(lotDecisions.lotId, lot.id));
    const [history] = await testDb.privilegedDb.select().from(lotStatusHistory)
      .where(and(eq(lotStatusHistory.lotId, lot.id), eq(lotStatusHistory.toStatus, "declined")));
    expect(decision).toMatchObject({
      organizationId: orgA, decision: "declined", decisionMakerRole: "director",
      recordedByUserId: userA, occurredAt, reason: "No capacity",
    });
    expect(history).toMatchObject({
      organizationId: orgA, fromStatus: "awaiting_decision", toStatus: "declined",
      recordedByUserId: userA, occurredAt, enteredAt: decision.enteredAt, reason: "No capacity",
    });
    expect(decision.enteredAt.getTime()).toBeGreaterThan(occurredAt.getTime());
    const audits = await testDb.privilegedDb.select().from(auditLog).where(eq(auditLog.objectId, lot.id));
    expect(audits).toHaveLength(3);
    for (const entry of audits) {
      expect(entry).toMatchObject({ organizationId: orgA, userId: userA, action: "lot.update", objectType: "lot" });
    }
  });

  it("returns a request for more information to assessment and records the director's decision", async () => {
    const lot = await createDecisionLot();
    const updated = await scopeA().transitionLot(lot.id, { to: "assessment", occurredAt });
    const [decision] = await testDb.privilegedDb.select().from(lotDecisions).where(eq(lotDecisions.lotId, lot.id));
    expect(updated.status).toBe("assessment");
    expect(decision).toMatchObject({ decision: "needs_information", decisionMakerRole: "director" });
  });

  it("validates notice input and keeps reference conflicts inside the tenant", async () => {
    const scope = scopeA();
    await expect(scope.createNotice({ ...noticeInput, sourceReference: null }))
      .rejects.toBeInstanceOf(TenderWorkflowError);
    await expect(scope.createNotice({ ...noticeInput, title: " " })).rejects.toBeInstanceOf(TenderWorkflowError);
    const input = { ...noticeInput, sourceReference: "0167200003426000052" };
    const notice = await scope.createNotice(input);
    await expect(scope.createNotice(input)).rejects.toBeInstanceOf(TenderWorkflowError);
    await expect(scopeB().createNotice(input)).resolves.toMatchObject({ organizationId: orgB });
    await scope.createLot({ noticeId: notice.id, title: "Lot one", lotNumber: "1" });
    await expect(scope.createLot({ noticeId: notice.id, title: "Duplicate", lotNumber: "1" }))
      .rejects.toBeInstanceOf(TenderWorkflowError);
  });

  it("keeps manual dates out of official source fields", async () => {
    const scope = scopeA();
    const notice = await scope.createNotice({ ...noticeInput, source: "manual", sourceReference: null });
    await expect(scope.createLot({ noticeId: notice.id, title: "Manual lot", sourceSubmissionAt }))
      .rejects.toBeInstanceOf(TenderWorkflowError);
    await expect(scope.createLot({ noticeId: notice.id, title: "Manual lot", manualSubmissionAt }))
      .resolves.toMatchObject({ manualSubmissionAt, sourceSubmissionAt: null });
  });

  it("scopes every operation and rejects cross-tenant joins even for members of their own organization", async () => {
    const lot = await createDecisionLot();
    const otherScope = scopeB();
    expect(await otherScope.getNotice(lot.noticeId)).toBeNull();
    expect(await otherScope.getLot(lot.id)).toBeNull();
    await expect(otherScope.createLot({ noticeId: lot.noticeId, title: "Cross-tenant lot" }))
      .rejects.toBeInstanceOf(TenderWorkflowError);
    await expect(otherScope.transitionLot(lot.id, { to: "participating", occurredAt }))
      .rejects.toBeInstanceOf(TenderWorkflowError);
    await expect(otherScope.updateLotReadiness(lot.id, { documentReadiness: "ready" }))
      .rejects.toBeInstanceOf(TenderWorkflowError);
    const forgedScope = testDb.db.forOrganization(userB, orgA);
    await expect(forgedScope.createNotice(noticeInput)).rejects.toBeInstanceOf(OrganizationScopeError);
    await expect(testDb.privilegedDb.insert(tenderLots).values({
      organizationId: orgB, noticeId: lot.noticeId, title: "Cross-tenant lot",
    })).rejects.toThrow();
    expect((await scopeA().getLot(lot.id))?.status).toBe("awaiting_decision");
  });

  it("rechecks access after the membership behind a bound repository is revoked", async () => {
    const lot = await createDecisionLot();
    const scope = testDb.db.forOrganization(revokedUser, orgA);
    expect(await scope.getLot(lot.id)).not.toBeNull();
    await testDb.privilegedDb.delete(organizationMembers)
      .where(and(eq(organizationMembers.organizationId, orgA), eq(organizationMembers.userId, revokedUser)));
    await expect(scope.getNotice(lot.noticeId)).rejects.toBeInstanceOf(OrganizationScopeError);
    await expect(scope.getLot(lot.id)).rejects.toBeInstanceOf(OrganizationScopeError);
    await expect(scope.createNotice(noticeInput)).rejects.toBeInstanceOf(OrganizationScopeError);
    await expect(scope.createLot({ noticeId: lot.noticeId, title: "Revoked" }))
      .rejects.toBeInstanceOf(OrganizationScopeError);
    await expect(scope.transitionLot(lot.id, { to: "participating", occurredAt }))
      .rejects.toBeInstanceOf(OrganizationScopeError);
    await expect(scope.updateLotReadiness(lot.id, { documentReadiness: "ready" }))
      .rejects.toBeInstanceOf(OrganizationScopeError);
  });

  it("rolls back invalid decisions without changing the lot, history or audit", async () => {
    const lot = await createDecisionLot();
    await expect(scopeA().transitionLot(lot.id, { to: "declined", occurredAt, reason: "  " }))
      .rejects.toMatchObject({ name: "TenderWorkflowError", code: "reason_required" });
    const history = await testDb.privilegedDb.select().from(lotStatusHistory).where(eq(lotStatusHistory.lotId, lot.id));
    const audits = await testDb.privilegedDb.select().from(auditLog).where(eq(auditLog.objectId, lot.id));
    const decisions = await testDb.privilegedDb.select().from(lotDecisions).where(eq(lotDecisions.lotId, lot.id));
    expect(history).toHaveLength(2);
    expect(audits).toHaveLength(2);
    expect(decisions).toHaveLength(0);
    expect((await scopeA().getLot(lot.id))?.status).toBe("awaiting_decision");
    await expect(testDb.privilegedDb.insert(lotDecisions).values({
      organizationId: orgA, lotId: lot.id, decision: "declined", reason: "\t",
      occurredAt, recordedByUserId: userA,
    })).rejects.toThrow();
  });

  it("rolls back the status and decision history when the required audit insert fails", async () => {
    const lot = await createDecisionLot();
    const { privilegedDb } = testDb;
    await privilegedDb.execute(sql.raw(
      `ALTER TABLE audit_log ADD CONSTRAINT test_reject_tender_audit CHECK (object_id <> '${lot.id}') NOT VALID`,
    ));
    try {
      await expect(scopeA().transitionLot(lot.id, { to: "participating", occurredAt })).rejects.toThrow();
    } finally {
      await privilegedDb.execute(sql`ALTER TABLE audit_log DROP CONSTRAINT test_reject_tender_audit`);
    }
    expect((await scopeA().getLot(lot.id))?.status).toBe("awaiting_decision");
    expect(await privilegedDb.select().from(lotDecisions).where(eq(lotDecisions.lotId, lot.id))).toHaveLength(0);
    expect(await privilegedDb.select().from(lotStatusHistory).where(eq(lotStatusHistory.lotId, lot.id))).toHaveLength(2);
  });

  it("reports a failed decision insert without exposing the reason and rolls back the transition", async () => {
    const lot = await createDecisionLot();
    const { privilegedDb } = testDb;
    const reason = "Synthetic confidential decision reason";
    await privilegedDb.execute(sql.raw(
      `ALTER TABLE lot_decisions ADD CONSTRAINT test_reject_tender_decision CHECK (lot_id <> '${lot.id}')`,
    ));
    try {
      const transition = scopeA().transitionLot(lot.id, { to: "declined", occurredAt, reason });
      await expect(transition).rejects.not.toThrow(reason);
      await expect(transition).rejects.toMatchObject({
        name: "TenderWorkflowError", code: "storage_failure", message: "Unable to complete the tender operation",
      });
      await expect(transition).rejects.not.toHaveProperty("cause");
    } finally {
      await privilegedDb.execute(sql`ALTER TABLE lot_decisions DROP CONSTRAINT test_reject_tender_decision`);
    }
    expect((await scopeA().getLot(lot.id))?.status).toBe("awaiting_decision");
    expect(await privilegedDb.select().from(lotDecisions).where(eq(lotDecisions.lotId, lot.id))).toHaveLength(0);
    expect(await privilegedDb.select().from(lotStatusHistory).where(eq(lotStatusHistory.lotId, lot.id))).toHaveLength(2);
    expect(await privilegedDb.select().from(auditLog).where(eq(auditLog.objectId, lot.id))).toHaveLength(2);
  });

  it("commits only one of two competing director decisions", async () => {
    const lot = await createDecisionLot();
    const scope = scopeA();
    const results = await Promise.allSettled([
      scope.transitionLot(lot.id, { to: "participating", occurredAt }),
      scope.transitionLot(lot.id, { to: "declined", reason: "No capacity", occurredAt }),
    ]);
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    expect(results.filter(({ status }) => status === "rejected")).toHaveLength(1);
    const decisions = await testDb.privilegedDb.select().from(lotDecisions).where(eq(lotDecisions.lotId, lot.id));
    expect(decisions).toHaveLength(1);
    expect((await scope.getLot(lot.id))?.status).toBe(decisions[0].decision);
  });
});
