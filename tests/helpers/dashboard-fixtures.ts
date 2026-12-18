import { drizzle } from "drizzle-orm/pglite";
import type { PGlite } from "@electric-sql/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { createTenantBoundary } from "../../db/client";
import { pilot } from "../../db/pilot";
import * as schema from "../../db/schema";
import { seedPilot } from "../../db/seed";
import { createFixtureSource } from "../../integrations/eis/fixture-source";
import auction from "../fixtures/eis/44-auction.json";

export async function seedDashboardTestDb(client: PGlite) {
  const sql = drizzle({ client, schema });
  await migrate(sql, { migrationsFolder: "db/migrations" });
  await seedPilot(sql, {
    ORGANIZATION_TIMEZONE: "Europe/Moscow",
    PILOT_ORGANIZATION_NAME: "Пилотная организация",
  });
  const { organizationId, specialistId } = pilot;
  const scope = createTenantBoundary(sql).forOrganization(specialistId, organizationId);
  const now = Date.now();
  const inDays = (days: number) => new Date(now + days * 86_400_000);
  const quotation = await scope.createNotice({
    title: "Обслуживание пожарной сигнализации", customerName: "Городской архив",
    source: "manual", law: "44_fz", procedure: "electronic_request_for_quotations",
  });
  const lot = await scope.createLot({
    noticeId: quotation.id, title: "Обслуживание сигнализации", lotNumber: "1", manualSubmissionAt: inDays(2),
  });
  await scope.generateFeasibilityCheck(lot.id, new Date(now));
  const tender = await scope.createNotice({
    title: "Ремонт вентиляции", customerName: "Городская больница",
    source: "manual", law: "223_fz", procedure: "electronic_auction",
  });
  const planLot = await scope.createLot({
    noticeId: tender.id, title: "Ремонт вентиляции главного корпуса", manualSubmissionAt: inDays(12),
  });
  for (const to of ["assessment", "awaiting_decision", "participating"] as const) {
    await scope.transitionLot(planLot.id, { to, occurredAt: new Date(now) });
  }
  await scope.generateParticipationPlan(planLot.id, (await scope.listProcedureTemplates())
    .find(({ procedure }) => procedure === "electronic_auction")!.id, new Date(now));
  await sql.insert(schema.lotTasks).values({
    organizationId, lotId: planLot.id, title: "Проверить смету", key: "review_estimate",
    phase: "participation", anchor: "submission", plannedStartAt: inDays(-1),
    internalDeadlineAt: inDays(1), scheduleState: "normal", executorRole: "engineer",
  });
  await sql.insert(schema.dossierDocuments).values({
    organizationId, type: "tax_clearance", title: "Справка об отсутствии задолженности по налогам",
    externalUrl: "https://example.test/dossier/tax",
    issuedOn: inDays(-2).toISOString().slice(0, 10), expiresOn: inDays(5).toISOString().slice(0, 10),
  });
  const fixtures = createFixtureSource([auction]);
  const original = await fixtures.fetchChanges(auction.notice.sourceId, new Date(0));
  const baseline = { ...original, notice: {
    ...original.notice,
    lots: original.notice.lots.map((item) => ({ ...item, submissionAt: inDays(2).toISOString() })),
  } };
  const eis = await scope.createNotice({
    title: baseline.notice.title, source: "eis", law: baseline.notice.law,
    procedure: baseline.notice.procedure, sourceReference: baseline.notice.registryNumber,
  });
  await scope.applySourceChanges({ noticeId: eis.id, snapshot: baseline, detectedAt: inDays(-2) });
  const [eisLot] = (await scope.getDashboardData()).lots
    .filter(({ notice }) => notice.id === eis.id).map(({ lot }) => lot);
  for (const to of ["assessment", "awaiting_decision", "participating"] as const) {
    await scope.transitionLot(eisLot.id, { to, occurredAt: new Date(now) });
  }
  const plan = await scope.generateParticipationPlan(eisLot.id, (await scope.listProcedureTemplates())
    .find(({ procedure }) => procedure === baseline.notice.procedure)!.id, new Date(now));
  for (const entry of plan.documents.filter((item) => item.stage === "submission" && item.dossierType !== "tax_clearance")) {
    await scope.updateLotDocument(eisLot.id, entry.id, { status: "not_applicable", comment: "Тестовое исключение" });
  }
  await scope.confirmLotChecklist(eisLot.id);
  await scope.transitionLot(eisLot.id, { to: "preparation", occurredAt: new Date(now) });
  await scope.transitionLot(eisLot.id, { to: "ready", occurredAt: new Date(now) });
  await scope.applySourceChanges({
    noticeId: eis.id,
    snapshot: { ...baseline, id: "dashboard-new-revision", notice: {
      ...baseline.notice, updatedAt: new Date(Date.parse(baseline.notice.updatedAt) + 86_400_000).toISOString(),
      lots: baseline.notice.lots.map((item) => ({ ...item, submissionAt: inDays(20).toISOString() })),
    } },
    detectedAt: inDays(-1),
  });
}
