import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, integer, jsonb, pgEnum, pgTable, timestamp, unique, uuid, varchar } from "drizzle-orm/pg-core";
import { durationBases, durationUnits, executorRoles, scheduleStates, taskAnchors, taskStatuses } from "../../domain/documents/templates";
import type { DocumentRule, TaskRule } from "../../domain/documents/templates";
import { organizations } from "./organizations";
import { tenderLots, tenderProcedure } from "./tenders";

const instant = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
export const executorRole = pgEnum("external_executor_role", executorRoles);
export const durationUnit = pgEnum("task_duration_unit", durationUnits);
export const durationBasis = pgEnum("task_duration_basis", durationBases);
export const anchor = pgEnum("lot_task_anchor", taskAnchors);
export const phase = pgEnum("lot_task_phase", ["preliminary", "participation"]);
export const status = pgEnum("lot_task_status", taskStatuses);
export const scheduleState = pgEnum("lot_task_schedule_state", scheduleStates);

export const procedureTemplates = pgTable("procedure_templates", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  procedure: tenderProcedure("procedure").notNull(),
  documents: jsonb("documents").$type<DocumentRule[]>().notNull(),
  tasks: jsonb("tasks").$type<TaskRule[]>().notNull(),
}, (table) => [
  unique("procedure_templates_organization_id_uq").on(table.organizationId, table.id),
  unique("procedure_templates_organization_procedure_uq").on(table.organizationId, table.procedure),
]);

export const lotParticipationPlans = pgTable("lot_participation_plans", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  lotId: uuid("lot_id").notNull(),
  templateId: uuid("template_id").notNull(),
  taskRules: jsonb("task_rules").$type<TaskRule[]>(),
  packageReadyAt: instant("package_ready_at"),
  checklistConfirmedAt: instant("checklist_confirmed_at"),
}, (table) => [
  unique("lot_participation_plans_organization_lot_uq").on(table.organizationId, table.lotId),
  foreignKey({
    name: "lot_participation_plans_organization_lot_fk",
    columns: [table.organizationId, table.lotId],
    foreignColumns: [tenderLots.organizationId, tenderLots.id],
  }),
  foreignKey({
    name: "lot_participation_plans_organization_template_fk",
    columns: [table.organizationId, table.templateId],
    foreignColumns: [procedureTemplates.organizationId, procedureTemplates.id],
  }),
]);

export const lotTasks = pgTable("lot_tasks", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  lotId: uuid("lot_id").notNull(),
  key: varchar("key", { length: 64 }).notNull(),
  title: varchar("title", { length: 250 }).notNull(),
  phase: phase("phase").notNull(),
  anchor: anchor("anchor").notNull(),
  officialDeadlineAt: instant("official_deadline_at"),
  internalDeadlineAt: instant("internal_deadline_at"),
  manualDeadlineAt: instant("manual_deadline_at"),
  createdAt: instant("created_at"),
  initiallyCritical: boolean("initially_critical"),
  completedAt: instant("completed_at"),
  plannedStartAt: instant("planned_start_at"),
  durationUnit: durationUnit("duration_unit"),
  durationAmount: integer("duration_amount"),
  durationBasis: durationBasis("duration_basis").notNull().default("work"),
  scheduleState: scheduleState("schedule_state").notNull(),
  executorRole: executorRole("executor_role"),
  executorLabel: varchar("executor_label", { length: 120 }),
  status: status("status").notNull().default("not_started"),
  externalUrl: varchar("external_url", { length: 2048 }),
  comment: varchar("comment", { length: 1000 }),
}, (table) => [
  unique("lot_tasks_organization_lot_id_uq").on(table.organizationId, table.lotId, table.id),
  unique("lot_tasks_organization_lot_phase_key_uq").on(table.organizationId, table.lotId, table.phase, table.key),
  foreignKey({
    name: "lot_tasks_organization_lot_fk",
    columns: [table.organizationId, table.lotId],
    foreignColumns: [tenderLots.organizationId, tenderLots.id],
  }),
  check("lot_tasks_duration_check", sql`(${table.durationUnit} is null and ${table.durationAmount} is null)
    or (${table.durationUnit} is not null and ${table.durationAmount} is not null
      and ${table.durationAmount} between 0 and (case when ${table.durationUnit} = 'hours' then 8784 else 366 end))`),
]);

export const lotTaskDependencies = pgTable("lot_task_dependencies", {
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  lotId: uuid("lot_id").notNull(),
  taskId: uuid("task_id").notNull(),
  prerequisiteId: uuid("prerequisite_id").notNull(),
}, (table) => [
  unique("lot_task_dependencies_edge_uq").on(table.organizationId, table.lotId, table.taskId, table.prerequisiteId),
  foreignKey({
    name: "lot_task_dependencies_organization_task_fk",
    columns: [table.organizationId, table.lotId, table.taskId],
    foreignColumns: [lotTasks.organizationId, lotTasks.lotId, lotTasks.id],
  }),
  foreignKey({
    name: "lot_task_dependencies_organization_prerequisite_fk",
    columns: [table.organizationId, table.lotId, table.prerequisiteId],
    foreignColumns: [lotTasks.organizationId, lotTasks.lotId, lotTasks.id],
  }),
  check("lot_task_dependencies_no_self_check", sql`${table.taskId} <> ${table.prerequisiteId}`),
]);
