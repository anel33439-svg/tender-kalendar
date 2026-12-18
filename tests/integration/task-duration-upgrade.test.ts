import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { PgliteSession } from "drizzle-orm/pglite/session";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { createTenantBoundary } from "../../db/client";
import * as schema from "../../db/schema";
import type { TaskRule } from "../../domain/documents/templates";

it("retains seeded reminder dates when upgrading existing templates and plans from migration 0005", async () => {
  const migrationsFolder = fileURLToPath(new URL("../../db/migrations", import.meta.url));
  const migrationConfig = { migrationsFolder };
  const migrations = readMigrationFiles(migrationConfig);
  const db = drizzle(new PGlite(), { schema });

  try {
    const dialect = new PgDialect();
    const legacySession = new PgliteSession<Record<string, never>, Record<string, never>>(db.$client, dialect, undefined);
    await dialect.migrate(migrations.slice(0, 6), legacySession, migrationConfig);
    const [organization] = await db.insert(schema.organizations)
      .values({ name: "Legacy engineering company", timezone: "Europe/Moscow" }).returning();
    const [specialist] = await db.insert(schema.users).values({}).returning();
    await db.insert(schema.organizationMembers)
      .values({ organizationId: organization.id, userId: specialist.id, role: "specialist" });
    const [notice] = await db.insert(schema.tenderNotices).values({
      organizationId: organization.id, source: "manual", title: "Ventilation installation", law: "44_fz",
      procedure: "electronic_request_for_quotations",
    }).returning();
    const deadline = new Date("2026-08-28T08:00:00Z");
    const legacyStart = new Date("2026-08-19T08:00:00Z");
    const handoff = new Date("2026-08-25T08:00:00Z");
    // Seed only columns available at migration 0005.
    const { rows: [oldLot, nextLot] } = await db.execute<{ id: string }>(sql`
      insert into tender_lots (organization_id, notice_id, title, status, plan_status, manual_submission_at)
      values
        (${organization.id}, ${notice.id}, 'Existing plan', 'preparation', 'generated', ${deadline.toISOString()}),
        (${organization.id}, ${notice.id}, 'New plan', 'participating', 'not_generated', ${deadline.toISOString()})
      returning id
    `);
    const technical: TaskRule = {
      key: "technical_proposal", title: "Техническое предложение", anchor: "submission", executorRole: "engineer",
      duration: { unit: "business_days", amount: 7 }, prerequisites: [],
    };
    const check: TaskRule = {
      key: "technical_proposal_check", title: "Проверить техническое предложение",
      anchor: "submission", executorRole: "specialist", duration: { unit: "calendar_days", amount: 3 },
      prerequisites: ["technical_proposal"],
    };
    const editedRule: TaskRule = {
      key: "price_proposal", title: "Ценовое предложение для согласования", anchor: "submission",
      executorRole: "director", duration: { unit: "calendar_days", amount: 4 }, prerequisites: [],
    };
    const [template] = await db.insert(schema.procedureTemplates).values({
      organizationId: organization.id, procedure: notice.procedure, documents: [], tasks: [technical, check, editedRule],
    }).returning();
    await db.execute(sql`
      insert into lot_participation_plans (organization_id, lot_id, template_id)
      values (${organization.id}, ${oldLot.id}, ${template.id})
    `);
    // The legacy table does not have a duration_basis column.
    await db.execute(sql`
      insert into lot_tasks (
        organization_id, lot_id, key, title, phase, anchor, duration_unit, duration_amount,
        internal_deadline_at, planned_start_at, schedule_state, status, executor_label, manual_deadline_at, comment
      ) values
        (${organization.id}, ${oldLot.id}, 'technical_proposal', ${technical.title}, 'participation', 'submission',
         'business_days', 7, ${handoff.toISOString()}, ${legacyStart.toISOString()}, 'normal',
         'in_progress', 'Проектная группа', ${handoff.toISOString()}, 'Работа начата'),
        (${organization.id}, ${oldLot.id}, 'price_proposal', ${editedRule.title}, 'participation', 'submission',
         'calendar_days', 4, null, null, 'unconfigured', 'not_started', null, null, null)
    `);

    await migrate(db, migrationConfig);
    const scope = createTenantBoundary(db).forOrganization(specialist.id, organization.id);
    await scope.seedProcedureTemplates();
    const upgradedTemplate = (await scope.listProcedureTemplates()).find((item) => item.id === template.id);
    expect.soft(upgradedTemplate?.tasks).toEqual([
      { ...technical, durationBasis: "anchor_offset" }, { ...check, durationBasis: "anchor_offset" }, editedRule,
    ]);
    const existing = await scope.getParticipationPlan(oldLot.id);
    expect.soft(existing?.tasks.find((task) => task.key === technical.key)).toMatchObject({
      durationBasis: "anchor_offset", plannedStartAt: legacyStart, status: "in_progress",
      executorLabel: "Проектная группа", manualDeadlineAt: handoff, comment: "Работа начата",
    });
    expect.soft(existing?.tasks.find((task) => task.key === editedRule.key)).toMatchObject({
      durationBasis: "work", durationUnit: "calendar_days", durationAmount: 4, title: editedRule.title,
    });
    const newPlan = await scope.generateParticipationPlan(nextLot.id, template.id, new Date("2026-08-17T08:00:00Z"));
    expect(newPlan.tasks.find((task) => task.key === technical.key)).toMatchObject({
      plannedStartAt: legacyStart, internalDeadlineAt: handoff, scheduleState: "normal",
    });
  } finally {
    await db.$client.close();
  }
});
