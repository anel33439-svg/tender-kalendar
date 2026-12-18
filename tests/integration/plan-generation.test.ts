import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditLog, organizationMembers, organizations, users } from "../../db/schema";
import { lotReadinessOverrides } from "../../db/schema/documents";
import { lotTasks } from "../../db/schema/tasks";
import { createTestDb } from "../helpers/db";

const org = "00000000-0000-4000-8000-00000000400a";
const otherOrg = "00000000-0000-4000-8000-00000000400b";
const user = "00000000-0000-4000-8000-00000000401a";
const now = new Date("2026-08-24T08:00:00Z");
const deadline = new Date("2026-08-28T08:00:00Z");

describe("lot preparation plans", () => {
  let testDb: Awaited<ReturnType<typeof createTestDb>>;
  const scope = () => testDb.db.forOrganization(user, org);
  const template = async () => (await scope().listProcedureTemplates())
    .find((entry) => entry.procedure === "electronic_request_for_quotations")!;

  beforeAll(async () => {
    testDb = await createTestDb();
    await testDb.privilegedDb.insert(organizations).values([
      { id: org, name: "Engineering Company", timezone: "Europe/Moscow" },
      { id: otherOrg, name: "Second Company", timezone: "Europe/Moscow" },
    ]);
    await testDb.privilegedDb.insert(users).values({ id: user });
    await testDb.privilegedDb.insert(organizationMembers).values([
      { userId: user, organizationId: org, role: "specialist" },
      { userId: user, organizationId: otherOrg, role: "specialist" },
    ]);
    await scope().seedProcedureTemplates();
  }, 15_000);
  afterAll(async () => testDb?.close());

  async function decisionLot(submissionAt: Date | null = deadline) {
    const notice = await scope().createNotice({
      title: "Ventilation installation", source: "manual", law: "44_fz",
      procedure: "electronic_request_for_quotations",
    });
    const lot = await scope().createLot({ title: "Equipment", noticeId: notice.id, manualSubmissionAt: submissionAt });
    await scope().transitionLot(lot.id, { to: "assessment", occurredAt: now });
    return scope().transitionLot(lot.id, { to: "awaiting_decision", occurredAt: now });
  }

  it("reports a critically late tax request and closes only preliminary work on decline", async () => {
    const { id } = await decisionLot();
    const result = await scope().generateFeasibilityCheck(id, now);
    expect(result.warnings).toContainEqual(expect.objectContaining({
      key: "tax_certificate", scheduleState: "critical_insufficient_time",
      plannedStartAt: new Date("2026-08-14T08:00:00Z"),
    }));
    expect((await scope().generateFeasibilityCheck(id, now)).warnings.map((entry) => entry.id))
      .toEqual(result.warnings.map((entry) => entry.id));
    await expect(scope().generateParticipationPlan(id, (await template()).id)).rejects.toMatchObject({
      code: "invalid_transition",
    });
    await scope().transitionLot(id, { to: "declined", occurredAt: now, reason: "Insufficient preparation time" });
    const tasks = await testDb.privilegedDb.select().from(lotTasks).where(eq(lotTasks.lotId, id));
    expect(tasks).toHaveLength(result.warnings.length);
    expect(tasks.every((entry) => entry.phase === "preliminary" && entry.status === "not_participating")).toBe(true);
  });

  it("seeds procedure checklists and generates an idempotent graph with explicit missing dates", async () => {
    const templates = await scope().listProcedureTemplates();
    expect(templates).toHaveLength(3);
    for (const item of templates) {
      expect(item.documents).toHaveLength(15);
      expect(item.tasks).toEqual(expect.arrayContaining([
        expect.objectContaining({ key: "tax_certificate", duration: { unit: "business_days", amount: 10 } }),
        expect.objectContaining({ key: "bid_security", duration: { unit: "business_days", amount: 5 } }),
        expect.objectContaining({ key: "director_signature", duration: { unit: "business_days", amount: 5 } }),
        expect.objectContaining({ key: "technical_proposal", duration: { unit: "business_days", amount: 7 } }),
        expect.objectContaining({ key: "technical_proposal_check", duration: { unit: "calendar_days", amount: 3 } }),
        expect.objectContaining({ key: "price_proposal", duration: { unit: "calendar_days", amount: 2 } }),
        expect.objectContaining({ key: "price_proposal_check", duration: { unit: "hours", amount: 24 } }),
      ]));
    }
    const { id } = await decisionLot(null);
    await scope().transitionLot(id, { to: "participating", occurredAt: now });
    const templateId = (await template()).id;
    const plan = await scope().generateParticipationPlan(id, templateId);
    const technical = plan.tasks.find((entry) => entry.key === "technical_proposal")!;
    const check = plan.tasks.find((entry) => entry.key === "technical_proposal_check")!;
    expect(technical).toMatchObject({ scheduleState: "awaiting_date", officialDeadlineAt: null, internalDeadlineAt: null });
    expect(plan.dependencies).toContainEqual(expect.objectContaining({ taskId: check.id, prerequisiteId: technical.id }));
    await scope().updatePlanTask(id, technical.id, { status: "in_progress", executorLabel: "Проектная группа",
      externalUrl: "https://disk.yandex.ru/d/test", comment: "Awaiting equipment list" });
    await scope().confirmLotChecklist(id, now);
    await scope().addLotRequirement(id, "Сметный расчёт");
    await scope().confirmLotChecklist(id, now);
    const regenerated = await scope().generateParticipationPlan(id, templateId);
    expect(regenerated.id).toBe(plan.id);
    expect(regenerated.tasks).toHaveLength(plan.tasks.length);
    expect(regenerated.tasks).toContainEqual(expect.objectContaining({
      id: technical.id, status: "in_progress", executorLabel: "Проектная группа",
      externalUrl: "https://disk.yandex.ru/d/test", comment: "Awaiting equipment list",
    }));
    expect(regenerated.documents).toContainEqual(expect.objectContaining({ title: "Сметный расчёт" }));
  });

  it("carries work already started into the approved plan and protects calculated readiness", async () => {
    const { id } = await decisionLot();
    const { warnings } = await scope().generateFeasibilityCheck(id, now);
    const tax = warnings.find((entry) => entry.key === "tax_certificate")!;
    await scope().updatePlanTask(id, tax.id, { status: "in_progress", comment: "Запрошена", executorLabel: "Бухгалтерия" });
    await scope().transitionLot(id, { to: "participating", occurredAt: now });
    const plan = await scope().generateParticipationPlan(id, (await template()).id, now);
    expect(plan.tasks.filter((entry) => entry.key === "tax_certificate")).toEqual([expect.objectContaining({
      id: tax.id, phase: "participation", status: "in_progress", comment: "Запрошена", executorLabel: "Бухгалтерия",
    })]);
    expect(plan.tasks.find((entry) => entry.key === "technical_proposal")?.internalDeadlineAt)
      .toEqual(new Date("2026-08-25T08:00:00Z"));
    await expect(scope().updateLotReadiness(id, { documentReadiness: "ready" }))
      .rejects.toMatchObject({ code: "invalid_input" });
    expect(await scope().getLot(id)).toMatchObject({ documentReadiness: "incomplete" });
  });

  it("requires a confirmed ready package or an auditable reason to submit", async () => {
    const { id } = await decisionLot();
    await scope().transitionLot(id, { to: "participating", occurredAt: now });
    const plan = await scope().generateParticipationPlan(id, (await template()).id);
    await scope().transitionLot(id, { to: "preparation", occurredAt: now });
    await expect(scope().transitionLot(id, { to: "ready", occurredAt: now }))
      .rejects.toMatchObject({ code: "package_incomplete" });
    await expect(scope().submitLot(id, { occurredAt: now, overrideReason: "   " }))
      .rejects.toMatchObject({ code: "reason_required" });
    const tax = plan.documents.find((entry) => entry.key === "tax_clearance")!;
    await expect(scope().updateLotDocument(id, tax.id, { status: "not_applicable" })).rejects.toThrow();
    await scope().confirmLotChecklist(id, now);
    await scope().upsertDossierDocument({
      type: "tax_clearance", title: "Tax clearance", externalUrl: "https://disk.yandex.ru/d/tax", version: "1",
      issuedOn: "2026-08-01", ownerRole: "accountant",
    });
    const state = await scope().getLotPackageReadiness(id);
    expect(state.documents).toContainEqual(expect.objectContaining({ id: tax.id, readiness: "unknown_expiry" }));
    await expect(scope().submitLot(id, { occurredAt: now, overrideReason: "Approved exception" }))
      .resolves.toMatchObject({ status: "submitted", documentReadiness: "incomplete" });
    const [override] = await testDb.privilegedDb.select().from(lotReadinessOverrides)
      .where(eq(lotReadinessOverrides.lotId, id));
    expect(override).toMatchObject({ recordedByUserId: user, occurredAt: now,
      calculatedReadiness: "incomplete", reason: "Approved exception" });
    expect(override.enteredAt.getTime()).toBeGreaterThan(now.getTime());
    const [audit] = await testDb.privilegedDb.select().from(auditLog)
      .where(and(eq(auditLog.objectId, override.id), eq(auditLog.action, "readiness.override")));
    expect(audit).toMatchObject({ userId: user, objectType: "readiness_override" });
    expect(JSON.stringify(audit)).not.toContain("Approved exception");
  });

  it("invalidates ordinary submission if a required document becomes incomplete after ready", async () => {
    const { id } = await decisionLot();
    await scope().transitionLot(id, { to: "participating", occurredAt: now });
    const { documents } = await scope().generateParticipationPlan(id, (await template()).id);
    await scope().transitionLot(id, { to: "preparation", occurredAt: now });
    for (const entry of documents.filter((document) => document.stage === "submission")) {
      await scope().updateLotDocument(id, entry.id, { status: "not_applicable", comment: "Check fixture exemption" });
    }
    await scope().confirmLotChecklist(id, now);
    await scope().transitionLot(id, { to: "ready", occurredAt: now });
    const technical = documents.find((entry) => entry.key === "technical_proposal")!;
    await scope().updateLotDocument(id, technical.id, { status: "needs_correction" });
    await expect(scope().transitionLot(id, { to: "submitted", occurredAt: now }))
      .rejects.toMatchObject({ code: "package_incomplete" });
    await scope().updateLotDocument(id, technical.id, { status: "ready" });
    await expect(scope().submitLot(id, { occurredAt: now })).resolves.toMatchObject({ status: "submitted" });
  });

  it("keeps templates scoped and rejects a duration large enough to stall calendar calculation", async () => {
    const original = await template();
    const outside = testDb.db.forOrganization(user, otherOrg);
    const { id } = await decisionLot();
    await expect(outside.generateFeasibilityCheck(id, now)).rejects.toMatchObject({ code: "not_found" });
    await expect(outside.saveProcedureTemplate(original.id, original)).rejects.toMatchObject({ code: "not_found" });
    await expect(scope().saveProcedureTemplate(original.id, {
      documents: original.documents,
      tasks: original.tasks.map((item) => item.key === "tax_certificate"
        ? { ...item, duration: { unit: "business_days", amount: 1000000 } } : item),
    })).rejects.toMatchObject({ code: "invalid_input" });
    expect((await template()).tasks).toEqual(original.tasks);
  });
});
