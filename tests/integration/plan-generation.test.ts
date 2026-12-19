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

  it("adds contract milestones after award without changing official dates, unrelated schedules, or manual task overrides", async () => {
    const notice = await scope().createNotice({
      title: "Control wiring", source: "eis", sourceReference: "award-milestones", law: "44_fz",
      procedure: "electronic_request_for_quotations",
    });
    const lot = await scope().createLot({
      title: "Awarded lot", noticeId: notice.id, sourceSubmissionAt: deadline,
      sourceContractSecurityAt: new Date("2026-09-08T11:00:00Z"),
    });
    for (const to of ["assessment", "awaiting_decision", "participating"] as const) {
      await scope().transitionLot(lot.id, { to, occurredAt: now });
    }
    const plan = await scope().generateParticipationPlan(lot.id, (await template()).id, now);
    await scope().transitionLot(lot.id, { to: "preparation", occurredAt: now });
    await scope().submitLot(lot.id, { occurredAt: now, overrideReason: "Test fixture" });
    await scope().transitionLot(lot.id, { to: "procedure", occurredAt: now });
    await scope().transitionLot(lot.id, { to: "won", occurredAt: now });
    const signing = plan.tasks.find((task) => task.key === "contract_signing")!;
    const manualDeadlineAt = new Date("2026-09-03T09:00:00Z");
    await scope().updatePlanTask(lot.id, signing.id, {
      manualDeadlineAt, status: "in_progress", comment: "Awaiting director review", executorRole: "director",
    });
    expect(signing.scheduleState).toBe("awaiting_date");
    const manualContractSigningAt = new Date("2026-09-06T09:00:00Z");
    await expect(testDb.db.forOrganization(user, otherOrg).updateLotMilestones(lot.id, {
      manualContractSigningAt,
    }, now)).rejects.toMatchObject({ code: "not_found" });
    await scope().updateLotMilestones(lot.id, { manualContractSigningAt }, now);
    const { tasks } = (await scope().getParticipationPlan(lot.id))!;
    expect(await scope().getLot(lot.id)).toMatchObject({
      manualContractSigningAt, sourceContractSigningAt: null, sourceSubmissionAt: deadline,
      sourceContractSecurityAt: new Date("2026-09-08T11:00:00Z"),
    });
    expect(tasks.find(({ key }) => key === "contract_signing")).toMatchObject({
      manualDeadlineAt, internalDeadlineAt: manualContractSigningAt, officialDeadlineAt: null,
      scheduleState: "unconfigured", status: "in_progress", comment: "Awaiting director review", executorRole: "director",
    });
    expect(tasks.find(({ key }) => key === "contract_security")).toMatchObject({
      internalDeadlineAt: manualContractSigningAt, officialDeadlineAt: new Date("2026-09-08T11:00:00Z"),
    });
    expect(tasks.find(({ key }) => key === "technical_proposal"))
      .toEqual(plan.tasks.find(({ key }) => key === "technical_proposal"));
  });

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
    expect(plan.tasks.find((entry) => entry.key === "technical_proposal")).toMatchObject({
      internalDeadlineAt: new Date("2026-08-25T08:00:00Z"),
      plannedStartAt: new Date("2026-08-19T08:00:00Z"),
    });
    await expect(scope().updateLotReadiness(id, { documentReadiness: "ready" }))
      .rejects.toMatchObject({ code: "invalid_input" });
    expect(await scope().getLot(id)).toMatchObject({ documentReadiness: "incomplete" });
  });

  it("rejects signed or credential-bearing links for dossier and lot documents", async () => {
    const { id } = await decisionLot();
    await scope().transitionLot(id, { to: "participating", occurredAt: now });
    const plan = await scope().generateParticipationPlan(id, (await template()).id);
    const proposal = plan.documents.find((entry) => entry.key === "technical_proposal")!;
    for (const externalUrl of ["https://files.test/a?signature=secret", "https://files.test/a#access_token=secret",
      "https://user:password@files.test/a", "https://downloader.disk.yandex.ru/disk/signed"]) {
      await expect(scope().upsertDossierDocument({ type: "tax_clearance", title: "Tax", externalUrl })).rejects.toThrow();
      await expect(scope().updateLotDocument(id, proposal.id, { externalUrl })).rejects.toThrow();
    }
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

  it("subtracts a predecessor's work duration from the effective dependency handoff", async () => {
    const original = await template();
    const { id } = await decisionLot(new Date("2026-02-10T08:00:00Z"));
    await scope().transitionLot(id, { to: "participating", occurredAt: now });
    await scope().saveProcedureTemplate(original.id, {
      documents: original.documents,
      tasks: [
        { key: "work", title: "Prepare work", anchor: "submission", executorRole: "engineer",
          duration: { unit: "calendar_days", amount: 2 }, prerequisites: [] },
        { key: "review", title: "Review work", anchor: "submission", executorRole: "specialist",
          duration: { unit: "calendar_days", amount: 4 }, prerequisites: ["work"] },
      ],
    });
    try {
      const plan = await scope().generateParticipationPlan(id, original.id, new Date("2026-02-05T08:00:00Z"));
      expect(plan.tasks.find((entry) => entry.key === "work")).toMatchObject({
        internalDeadlineAt: new Date("2026-02-06T08:00:00Z"),
        plannedStartAt: new Date("2026-02-04T08:00:00Z"), scheduleState: "critical_insufficient_time",
      });
    } finally {
      await scope().saveProcedureTemplate(original.id, original);
    }
  });

  it("reconciles dossier addition against an existing critical task", async () => {
    const { id } = await decisionLot();
    await scope().transitionLot(id, { to: "participating", occurredAt: now });
    const plan = await scope().generateParticipationPlan(id, (await template()).id, now);
    const task = plan.tasks.find((entry) => entry.key === "tax_certificate")!;
    expect(task.scheduleState).toBe("critical_insufficient_time");
    const certificate = await scope().upsertDossierDocument({ type: "tax_clearance", title: "Added",
      externalUrl: "https://disk.yandex.ru/d/added", expiresOn: "2026-08-31" });
    try {
      expect((await scope().getParticipationPlan(id))!.tasks.find((entry) => entry.id === task.id))
        .toMatchObject({ scheduleState: "satisfied_by_dossier", plannedStartAt: null });
    } finally {
      await scope().upsertDossierDocument({ ...certificate, externalUrl: null });
    }
  });

  it("reconciles dossier metadata, selection and applicability without a submission change", async () => {
    const certificate = await scope().upsertDossierDocument({ type: "tax_clearance", title: "Reconcile",
      externalUrl: "https://disk.yandex.ru/d/reconcile", expiresOn: "2026-08-31" });
    try {
      const { id } = await decisionLot();
      await scope().transitionLot(id, { to: "participating", occurredAt: now });
      const plan = await scope().generateParticipationPlan(id, (await template()).id, now);
      expect(plan.tasks.some((task) => task.key === "tax_certificate")).toBe(false);
      const [unrelated] = await testDb.privilegedDb.insert(lotTasks).values({ organizationId: org, lotId: id,
        key: "custom_review", title: "Custom review", phase: "participation", anchor: "submission",
        plannedStartAt: now, internalDeadlineAt: deadline, scheduleState: "normal" }).returning();
      await scope().upsertDossierDocument({ ...certificate, expiresOn: "2026-08-21" });
      const state = async () => (await scope().getParticipationPlan(id))!.tasks.find((task) => task.key === "tax_certificate");
      expect(await state()).toMatchObject({ scheduleState: "critical_insufficient_time" });
      const task = (await state())!;
      const manualDeadlineAt = new Date("2026-08-25T08:00:00Z");
      await scope().updatePlanTask(id, task.id, { status: "in_progress", comment: "Requested",
        executorLabel: "Accountant", manualDeadlineAt });
      await scope().upsertDossierDocument({ ...certificate, expiresOn: "2026-08-31" });
      expect(await state()).toMatchObject({ id: task.id, scheduleState: "satisfied_by_dossier", plannedStartAt: null,
        status: "in_progress", comment: "Requested", executorLabel: "Accountant", manualDeadlineAt });
      const tax = plan.documents.find((document) => document.key === "tax_clearance")!;
      const expired = await scope().upsertDossierDocument({ type: "tax_clearance", title: "Expired",
        externalUrl: "https://disk.yandex.ru/d/expired", expiresOn: "2026-08-21" });
      await scope().updateLotDocument(id, tax.id, { dossierDocumentId: expired.id });
      expect(await state()).toMatchObject({ scheduleState: "critical_insufficient_time" });
      await scope().updateLotDocument(id, tax.id, { status: "not_applicable", comment: "Exception" });
      expect(await state()).toMatchObject({ scheduleState: "satisfied_by_dossier", plannedStartAt: null });
      await scope().updateLotDocument(id, tax.id, { status: "not_started" });
      expect(await state()).toMatchObject({ scheduleState: "critical_insufficient_time" });
      await scope().updateLotDocument(id, tax.id, { dossierDocumentId: certificate.id });
      expect(await state()).toMatchObject({ scheduleState: "satisfied_by_dossier" });
      expect((await scope().getLot(id))!.manualSubmissionAt).toEqual(deadline);
      expect((await scope().getParticipationPlan(id))!.tasks.find((entry) => entry.id === unrelated.id)).toEqual(unrelated);
    } finally {
      await scope().upsertDossierDocument({ ...certificate, externalUrl: null });
    }
  });

  it("skips acquisition of a reusable certificate in both phases and preserves prior work", async () => {
    const { id: existingLot } = await decisionLot();
    const { warnings: existingWarnings } = await scope().generateFeasibilityCheck(existingLot, now);
    const previousTask = existingWarnings.find((entry) => entry.key === "tax_certificate")!;
    await scope().updatePlanTask(existingLot, previousTask.id, { status: "in_progress", comment: "Requested earlier" });

    const certificate = await scope().upsertDossierDocument({
      type: "tax_clearance", title: "Reusable certificate", externalUrl: "https://disk.yandex.ru/d/current-tax",
      issuedOn: "2026-08-20", expiresOn: "2026-08-31",
    });
    try {
      const { id } = await decisionLot();
      const { warnings } = await scope().generateFeasibilityCheck(id, now);
      expect(warnings.some((entry) => entry.key === "tax_certificate")).toBe(false);
      await scope().transitionLot(id, { to: "participating", occurredAt: now });
      const original = await template();
      const plan = await scope().generateParticipationPlan(id, original.id, now);
      expect(plan.tasks.some((entry) => entry.key === "tax_certificate")).toBe(false);

      await scope().transitionLot(existingLot, { to: "participating", occurredAt: now });
      const preserved = await scope().generateParticipationPlan(existingLot, original.id, now);
      expect(preserved.tasks.find((entry) => entry.key === "tax_certificate")).toMatchObject({
        id: previousTask.id, status: "in_progress", comment: "Requested earlier", phase: "participation",
        plannedStartAt: null, scheduleState: "satisfied_by_dossier",
      });
    } finally {
      await scope().upsertDossierDocument({ id: certificate.id, type: certificate.type, title: certificate.title, externalUrl: null });
    }
  });

  it("allows a won lot's contract document to be completed and keeps its submitted package locked", async () => {
    const { id } = await decisionLot();
    await scope().transitionLot(id, { to: "participating", occurredAt: now });
    const { documents } = await scope().generateParticipationPlan(id, (await template()).id, now);
    await scope().transitionLot(id, { to: "preparation", occurredAt: now });
    await scope().submitLot(id, { occurredAt: now, overrideReason: "Approved exception" });
    await scope().transitionLot(id, { to: "procedure", occurredAt: now });
    await scope().transitionLot(id, { to: "won", occurredAt: now });
    const contract = documents.find((entry) => entry.key === "contract_security")!;
    const application = documents.find((entry) => entry.key === "application")!;
    await expect(scope().updateLotDocument(id, contract.id, { status: "ready" })).resolves.toMatchObject({ status: "ready" });
    await expect(scope().updateLotDocument(id, application.id, { status: "ready" }))
      .rejects.toMatchObject({ code: "invalid_transition" });
  });

  it("rejects adding relative validity to a lot document in a template", async () => {
    const original = await template();
    try {
      await expect(scope().saveProcedureTemplate(original.id, {
        ...original,
        // @ts-expect-error Simulate a malformed request that bypasses static typing.
        documents: original.documents.map((entry) =>
          entry.key === "technical_proposal" ? { ...entry, maxAgeDays: 5 } : entry),
      })).rejects.toMatchObject({ code: "invalid_input" });
    } finally {
      await scope().saveProcedureTemplate(original.id, original);
    }
  });

  it("requires a dossier issue date for relative validity and rejects the rule on a lot document", async () => {
    const { id } = await decisionLot();
    const original = await template();
    await scope().transitionLot(id, { to: "participating", occurredAt: now });
    const plan = await scope().generateParticipationPlan(id, original.id, now);
    const tax = plan.documents.find((entry) => entry.key === "tax_clearance")!;
    const proposal = plan.documents.find((entry) => entry.key === "technical_proposal")!;
    const certificate = await scope().upsertDossierDocument({
      type: "tax_clearance", title: "Dossier without an issue date", externalUrl: "https://disk.yandex.ru/d/tax-unknown",
      expiresOn: "2026-08-31",
    });
    try {
      await scope().updateLotDocument(id, tax.id, { dossierDocumentId: certificate.id, maxAgeDays: 5 });
      expect((await scope().getLotPackageReadiness(id)).documents.find((entry) => entry.id === tax.id)?.readiness)
        .toBe("unknown_expiry");
      await expect(scope().updateLotDocument(id, proposal.id, { maxAgeDays: 5, status: "ready" }))
        .rejects.toMatchObject({ code: "invalid_input" });
    } finally {
      await scope().upsertDossierDocument({ id: certificate.id, type: certificate.type, title: certificate.title, externalUrl: null });
    }
  });
});
