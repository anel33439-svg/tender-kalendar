import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, pgEnum, pgTable, timestamp, unique, uuid, varchar } from "drizzle-orm/pg-core";
import { documentStages, documentStatuses, dossierTypes } from "../../domain/documents/templates";
import { organizations } from "./organizations";
import { executorRole, lotParticipationPlans } from "./tasks";
import { tenderLots } from "./tenders";

const instant = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
export const dossierType = pgEnum("dossier_document_type", dossierTypes);
export const lotDocumentKind = pgEnum("lot_document_kind", ["lot", "dossier", "special"]);
export const lotDocumentStage = pgEnum("lot_document_stage", documentStages);
export const lotChecklistDocumentStatus = pgEnum("lot_checklist_document_status", documentStatuses);

export const dossierDocuments = pgTable("dossier_documents", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  type: dossierType("type").notNull(),
  title: varchar("title", { length: 250 }).notNull(),
  externalUrl: varchar("external_url", { length: 2048 }),
  diskPath: varchar("disk_path", { length: 1024 }),
  diskResourceId: varchar("disk_resource_id", { length: 255 }),
  version: varchar("version", { length: 100 }),
  issuedOn: date("issued_on"),
  expiresOn: date("expires_on"),
  expiresAt: instant("expires_at"),
  maxAgeDays: integer("max_age_days"),
  ownerRole: executorRole("owner_role"),
  comment: varchar("comment", { length: 1000 }),
}, (table) => [
  unique("dossier_documents_organization_type_id_uq").on(table.organizationId, table.type, table.id),
  check("dossier_documents_date_order_check", sql`${table.expiresOn} >= ${table.issuedOn}`),
  check("dossier_documents_age_check", sql`${table.maxAgeDays} between 0 and 3660`),
]);

export const lotRequiredDocuments = pgTable("lot_required_documents", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  lotId: uuid("lot_id").notNull(),
  key: varchar("key", { length: 64 }).notNull(),
  kind: lotDocumentKind("kind").notNull(),
  dossierType: dossierType("dossier_type"),
  dossierDocumentId: uuid("dossier_document_id"),
  title: varchar("title", { length: 250 }).notNull(),
  stage: lotDocumentStage("stage").notNull(),
  required: boolean("required").notNull(),
  maxAgeDays: integer("max_age_days"),
  status: lotChecklistDocumentStatus("status").notNull().default("not_started"),
  externalUrl: varchar("external_url", { length: 2048 }),
  diskPath: varchar("disk_path", { length: 1024 }),
  diskResourceId: varchar("disk_resource_id", { length: 255 }),
  comment: varchar("comment", { length: 1000 }),
}, (table) => [
  unique("lot_required_documents_organization_lot_key_uq").on(table.organizationId, table.lotId, table.key),
  foreignKey({
    name: "lot_required_documents_organization_plan_fk",
    columns: [table.organizationId, table.lotId],
    foreignColumns: [lotParticipationPlans.organizationId, lotParticipationPlans.lotId],
  }),
  foreignKey({
    name: "lot_required_documents_organization_dossier_fk",
    columns: [table.organizationId, table.dossierType, table.dossierDocumentId],
    foreignColumns: [dossierDocuments.organizationId, dossierDocuments.type, dossierDocuments.id],
  }),
  check("lot_required_documents_dossier_type_check", sql`(${table.kind} = 'dossier') = (${table.dossierType} is not null)
    and (${table.kind} = 'dossier' or ${table.dossierDocumentId} is null)`),
  check("lot_required_documents_age_check", sql`${table.maxAgeDays} between 0 and 3660`),
  check("lot_required_documents_exemption_check", sql`${table.status} <> 'not_applicable'
    or (${table.comment} is not null and ${table.comment} ~ '[^[:space:]]')`),
]);

export const lotReadinessOverrides = pgTable("lot_readiness_overrides", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  lotId: uuid("lot_id").notNull(),
  calculatedReadiness: varchar("calculated_readiness", { length: 12 }).notNull().default("incomplete"),
  reason: varchar("reason", { length: 1000 }).notNull(),
  recordedByUserId: uuid("recorded_by_user_id").notNull(),
  occurredAt: instant("occurred_at").notNull(),
  enteredAt: instant("entered_at").notNull().defaultNow(),
}, (table) => [
  index("lot_readiness_overrides_organization_lot_idx").on(table.organizationId, table.lotId),
  foreignKey({
    name: "lot_readiness_overrides_organization_lot_fk",
    columns: [table.organizationId, table.lotId],
    foreignColumns: [tenderLots.organizationId, tenderLots.id],
  }),
  check("lot_readiness_overrides_reason_check", sql`${table.reason} ~ '[^[:space:]]'`),
  check("lot_readiness_overrides_calculated_check", sql`${table.calculatedReadiness} = 'incomplete'`),
]);
