import { afterAll, beforeAll, expect, it } from "vitest";
import { createTestDb } from "../helpers/db";
import { organizations, users, organizationMembers } from "../../db/schema";

let fixture: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => { fixture = await createTestDb(); }, 20000);
afterAll(() => fixture?.close());
const now = new Date("2026-02-01T03:00:00Z");
async function setup(deadline = new Date("2026-02-10T03:00:00Z")) {
  const organizationId = crypto.randomUUID(), userId = crypto.randomUUID();
  await fixture.privilegedDb.insert(organizations).values({ id: organizationId, name: "Review", timezone: "Europe/Moscow" });
  await fixture.privilegedDb.insert(users).values({ id: userId });
  await fixture.privilegedDb.insert(organizationMembers).values({ organizationId, userId, role: "specialist" });
  const scope = fixture.db.forOrganization(userId, organizationId);
  await scope.seedProcedureTemplates();
  const notice = await scope.createNotice({ source: "manual", title: "Review", law: "44_fz", procedure: "electronic_auction" });
  const lot = await scope.createLot({ noticeId: notice.id, title: "Lot", manualSubmissionAt: deadline });
  const template = (await scope.listProcedureTemplates()).find(t => t.procedure === "electronic_auction")!;
  return { scope, lot, template };
}

it("recalculates predecessors after an earlier manual handoff and preserves completed work", async () => {
  const { scope, lot, template } = await setup();
  await scope.saveProcedureTemplate(template.id, { documents: [], tasks: [
    { key: "work", title: "Work", anchor: "submission", executorRole: "engineer", duration: { unit: "calendar_days", amount: 2 }, prerequisites: [] },
    { key: "review", title: "Review", anchor: "submission", executorRole: "director", duration: { unit: "calendar_days", amount: 4 }, prerequisites: ["work"] },
  ] });
  for (const to of ["assessment", "awaiting_decision", "participating"] as const) await scope.transitionLot(lot.id, { to, occurredAt: now });
  const plan = await scope.generateParticipationPlan(lot.id, template.id, now);
  const work = plan.tasks.find(t => t.key === "work")!, review = plan.tasks.find(t => t.key === "review")!;
  await scope.updatePlanTask(lot.id, review.id, { manualDeadlineAt: new Date("2026-02-08T03:00:00Z") });
  const updated = (await scope.getParticipationPlan(lot.id))!;
  expect(updated.tasks.find(t => t.id === work.id)).toMatchObject({
    internalDeadlineAt: new Date("2026-02-04T03:00:00Z"), plannedStartAt: new Date("2026-02-02T03:00:00Z"),
  });
  await scope.updatePlanTask(lot.id, work.id, { status: "done", comment: "Preserve" });
  const completed = (await scope.getParticipationPlan(lot.id))!.tasks.find(t => t.id === work.id);
  await scope.updatePlanTask(lot.id, review.id, { manualDeadlineAt: new Date("2026-02-07T03:00:00Z") });
  expect((await scope.getParticipationPlan(lot.id))!.tasks.find(t => t.id === work.id)).toEqual(completed);
  await scope.updatePlanTask(lot.id, review.id, { manualDeadlineAt: null });
  expect((await scope.getParticipationPlan(lot.id))!.tasks.find(t => t.id === review.id)?.internalDeadlineAt)
    .toEqual(new Date("2026-02-10T03:00:00Z"));
});

it("recalculates existing business-day tasks on calendar and timezone edits", async () => {
  const { scope, lot, template } = await setup(new Date("2026-02-09T03:00:00Z"));
  await scope.saveProcedureTemplate(template.id, { documents: [], tasks: [
    { key: "work", title: "Work", anchor: "submission", executorRole: "engineer", duration: { unit: "business_days", amount: 1 }, prerequisites: [] },
  ] });
  for (const to of ["assessment", "awaiting_decision", "participating"] as const) await scope.transitionLot(lot.id, { to, occurredAt: now });
  await scope.generateParticipationPlan(lot.id, template.id, now);
  const start = async () => (await scope.getParticipationPlan(lot.id))!.tasks[0].plannedStartAt;
  expect(await start()).toEqual(new Date("2026-02-06T03:00:00Z"));
  await scope.importCalendarDays([{ date: "2026-02-06", isBusinessDay: false, source: "review", verifiedAt: now }]);
  expect(await start()).toEqual(new Date("2026-02-05T03:00:00Z"));
  await scope.metrics.configure({ timezone: "America/Los_Angeles", approachingHours: 24, directorDays: 7, telegram: true, max: false, monitoring: false });
  expect(await start()).toEqual(new Date("2026-02-06T03:00:00Z"));
  expect((await scope.getLot(lot.id))?.manualSubmissionAt).toEqual(new Date("2026-02-09T03:00:00Z"));
});

it("removes obsolete preliminary dossier warnings and restores them when a certificate expires", async () => {
  const { scope, lot } = await setup(new Date("2026-02-05T03:00:00Z"));
  const check = await scope.generateFeasibilityCheck(lot.id, now);
  expect(check.warnings.some(t => t.key === "tax_certificate")).toBe(true);
  const certificate = await scope.upsertDossierDocument({ type: "tax_clearance", title: "Valid", externalUrl: "https://disk.yandex.ru/d/review", expiresOn: "2026-12-31" });
  const task = async () => (await scope.getDashboardData()).tasks.find(t => t.lotId === lot.id && t.key === "tax_certificate");
  expect(await task()).toMatchObject({ scheduleState: "satisfied_by_dossier", plannedStartAt: null });
  expect((await scope.generateFeasibilityCheck(lot.id, now)).warnings).toEqual([]);
  await scope.upsertDossierDocument({ ...certificate, expiresOn: "2026-01-01" });
  expect(await task()).toMatchObject({ scheduleState: "critical_insufficient_time" });
});

it("does not rewrite completed preliminary work on a repeated feasibility check", async () => {
  const { scope, lot } = await setup(new Date("2026-02-05T03:00:00Z"));
  const { warnings } = await scope.generateFeasibilityCheck(lot.id, now);
  const task = warnings.find(t => t.key === "tax_certificate")!;
  await scope.updatePlanTask(lot.id, task.id, { status: "done", comment: "Already obtained" });
  const before = (await scope.getDashboardData()).tasks.find(t => t.id === task.id);
  await scope.updateLotMilestones(lot.id, { manualSubmissionAt: new Date("2026-02-04T03:00:00Z") }, now);
  await scope.generateFeasibilityCheck(lot.id, now);
  expect((await scope.getDashboardData()).tasks.find(t => t.id === task.id)).toEqual(before);
});
