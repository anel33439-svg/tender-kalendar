import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { organizations, users, organizationMembers, lotObservations, tenderLots } from "../../db/schema";
import { createTestDb } from "../helpers/db";

const organizationId = crypto.randomUUID();
const userId = crypto.randomUUID();
let fixture: Awaited<ReturnType<typeof createTestDb>>;
const scope = () => fixture.db.forOrganization(userId, organizationId);
const day = (d: number) => new Date(Date.UTC(2026, 0, d, 12));
beforeAll(async () => {
  fixture = await createTestDb();
  const db = fixture.privilegedDb;
  await db.insert(organizations).values({ id: organizationId, name: "Pilot", timezone: "UTC" });
  await db.insert(users).values({ id: userId });
  await db.insert(organizationMembers).values({ organizationId, userId, role: "specialist" });
  await scope().seedProcedureTemplates();
}, 20000);
afterEach(() => vi.useRealTimers());
afterAll(() => fixture?.close());

async function setup(due: Date, security = false) {
  const notice = await scope().createNotice({ title:"Pilot", source:"eis", law:"44_fz",
    sourceReference:crypto.randomUUID(), procedure:"electronic_auction" });
  const { id } = await scope().createLot({ noticeId:notice.id, title:"Lot", sourceSubmissionAt:due,
    sourceBidSecurityAt: security ? due : null });
  for (const to of ["assessment","awaiting_decision","participating"] as const) {
    await scope().transitionLot(id, {to, occurredAt:day(1)});
  }
  const template = (await scope().listProcedureTemplates()).find(t => t.procedure === "electronic_auction")!;
  const plan = await scope().generateParticipationPlan(id, template.id, day(1));
  await scope().transitionLot(id, {to:"preparation", occurredAt:day(1)});
  return plan;
}
async function january() {
  return (await scope().metrics.report(new Date("2030-01-01"))).months[0];
}

it("requires a submission event and preserves January misses after February cancellation", async () => {
  const {lotId, tasks} = await setup(day(9));
  await scope().updatePlanTask(lotId, tasks.find(t => t.key === "application")!.id, { status:"done" });
  await fixture.privilegedDb.update(tenderLots).set({sourceSubmissionAt: new Date("2029-01-01")}).where(eq(tenderLots.id, lotId));
  const future = await scope().metrics.report(new Date("2030-01-01"));
  expect(future.months.find(m => m.month === "2029-01")?.official).toBe(1);
  await fixture.privilegedDb.update(tenderLots).set({sourceSubmissionAt: day(9)}).where(eq(tenderLots.id, lotId));
  await scope().transitionLot(lotId, { to:"cancelled", occurredAt:day(40) });
  expect(await january()).toMatchObject({official:1,total:1});
});

it("uses actual security and submission times and structured returns and rejections", async () => {
  const {lotId} = await setup(day(10), true);
  const before = await january();
  await scope().updateLotReadiness(lotId, {bidSecurityStatus:"deposit_transferred", occurredAt:day(8)});
  await scope().submitLot(lotId, {occurredAt:day(9), overrideReason:"exception"});
  await scope().recordReturn(lotId, { occurredAt:day(10), incompletePackage:true, reason:"не хватает документа" });
  await scope().transitionLot(lotId, {to:"procedure", occurredAt:day(11)});
  await scope().transitionLot(lotId, {to:"rejected", occurredAt:day(12), incompletePackage:false,
    reason:"неполный пакет не был причиной"});
  const after = await january();
  expect(after.official).toBe(before.official - 2);
  expect(after.lateEntries).toBe(before.lateEntries + 2);
  const totals = (await scope().metrics.report(new Date("2030-01-01"))).months;
  expect(totals.reduce((n,m) => n + m.incomplete,0)).toBe(1);
  expect(totals.reduce((n,m) => n + m.returned,0)).toBe(1);
});

it.each([8,12])("preserves only pre-cutoff package evidence when dossier changes on day %i", async invalidDay => {
  vi.setSystemTime(day(3));
  const { lotId, documents } = await setup(day(10));
  const before = await january();
  const tax = await scope().upsertDossierDocument({type:"tax_clearance",title:"Tax",issuedOn:"2026-01-01",
    externalUrl:"https://disk.yandex.ru/d/tax", expiresOn:"2026-01-31"});
  for (const doc of documents.filter(d => d.stage === "submission")) {
    await scope().updateLotDocument(lotId,doc.id,doc.key === "tax_clearance" ? {dossierDocumentId:tax.id} :
      {status:"not_applicable",comment:"fixture"});
  }
  await scope().confirmLotChecklist(lotId);
  expect((await january()).ready).toBe(before.ready + 1);
  vi.setSystemTime(day(invalidDay));
  await scope().upsertDossierDocument({...tax, expiresOn:"2026-01-05"});
  expect((await scope().getParticipationPlan(lotId))?.packageReadyAt).toBeNull();
  await scope().submitLot(lotId, {occurredAt:day(invalidDay), overrideReason:"exception"});
  expect((await january()).ready).toBe(before.ready + Number(invalidDay > 10));
});

it("counts a revoked security confirmation despite a completed task", async () => {
  const { lotId, tasks } = await setup(day(10), true);
  const before = await january();
  vi.setSystemTime(day(7));
  const security = tasks.find(task => task.key === "bid_security")!;
  await scope().updatePlanTask(lotId, security.id, { status: "done", occurredAt: day(7) });
  expect((await january()).official).toBe(before.official - 1);
  vi.setSystemTime(day(8));
  await scope().updateLotReadiness(lotId, { bidSecurityStatus: "not_started" });
  expect(await january()).toMatchObject({ official: before.official, internal: before.internal });
});

it.each([true, false])("uses the security interval covering the cutoff, newest inserted first = %s", async newestFirst => {
  const { lotId } = await setup(day(10), true);
  const before = await january();
  const common = { lotId, organizationId, kind: "bid_security" as const };
  const intervals = [
    { ...common, occurredAt: day(8), enteredAt: day(9), endedAt: day(11) },
    { ...common, occurredAt: day(12), enteredAt: day(13), endedAt: null },
  ];
  await fixture.privilegedDb.insert(lotObservations).values(newestFirst ? intervals.reverse() : intervals);
  expect(await january()).toMatchObject({ official: before.official - 1, internal: before.internal - 1 });
});
