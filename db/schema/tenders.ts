import { sql } from "drizzle-orm";
import {
  bigint, boolean, check, foreignKey, index, integer, pgEnum, pgTable, primaryKey, timestamp, unique, uniqueIndex, uuid, varchar,
} from "drizzle-orm/pg-core";
import {
  decisionKinds, lotBidSecurityStatuses, lotDocumentStatuses, lotPlanStatuses, lotStatuses,
  assessmentExecutorRoles, maxAssessmentAmountMinor, maxReasonLength, minMarginBasisPoints,
  securityMethods, technicalFeasibilities, tenderLaws, tenderPlatforms, tenderProcedures, tenderSources,
} from "../../domain/tenders/types";
import { organizations } from "./organizations";

export const tenderLaw = pgEnum("tender_law", tenderLaws);
export const tenderProcedure = pgEnum("tender_procedure", tenderProcedures);
export const tenderSource = pgEnum("tender_source", tenderSources);
export const tenderPlatform = pgEnum("tender_platform", tenderPlatforms);
export const lotStatus = pgEnum("lot_status", lotStatuses);
export const lotPlanStatus = pgEnum("lot_plan_status", lotPlanStatuses);
export const lotDocumentStatus = pgEnum("lot_document_status", lotDocumentStatuses);
export const lotBidSecurityStatus = pgEnum("lot_bid_security_status", lotBidSecurityStatuses);
export const lotDecision = pgEnum("lot_decision", decisionKinds);
export const lotDecisionMakerRole = pgEnum("lot_decision_maker_role", ["director"]);
export const lotTechnicalFeasibility = pgEnum("lot_technical_feasibility", technicalFeasibilities);
export const lotAssessmentExecutorRole = pgEnum("lot_assessment_executor_role", assessmentExecutorRoles);
export const lotSecurityMethod = pgEnum("lot_security_method", securityMethods);

const instant = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const tenderNotices = pgTable("tender_notices", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  source: tenderSource("source").notNull(),
  sourceReference: varchar("source_reference", { length: 128 }),
  sourceUrl: varchar("source_url", { length: 2048 }),
  title: varchar("title", { length: 500 }).notNull(),
  customerName: varchar("customer_name", { length: 500 }),
  law: tenderLaw("law").notNull(),
  procedure: tenderProcedure("procedure").notNull(),
  platform: tenderPlatform("platform"),
  platformUrl: varchar("platform_url", { length: 2048 }),
}, (table) => [
  unique("tender_notices_organization_id_uq").on(table.organizationId, table.id),
  unique("tender_notices_source_reference_uq").on(table.organizationId, table.source, table.sourceReference),
  check("tender_notices_eis_reference_check", sql`${table.source} <> 'eis'
    or (${table.sourceReference} is not null and ${table.sourceReference} ~ '[^[:space:]]')`),
]);

export const tenderLots = pgTable("tender_lots", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  noticeId: uuid("notice_id").notNull(),
  lotNumber: varchar("lot_number", { length: 128 }),
  sourceLotId: varchar("source_lot_id", { length: 128 }),
  sourceListed: boolean("source_listed").notNull().default(true),
  title: varchar("title", { length: 500 }).notNull(),
  status: lotStatus("status").notNull().default("found"),
  sourceSubmissionAt: instant("source_submission_at"),
  sourceProcedureAt: instant("source_procedure_at"),
  sourceBidSecurityAt: instant("source_bid_security_at"),
  sourceContractSecurityAt: instant("source_contract_security_at"),
  sourceContractSigningAt: instant("source_contract_signing_at"),
  manualSubmissionAt: instant("manual_submission_at"),
  manualProcedureAt: instant("manual_procedure_at"),
  manualBidSecurityAt: instant("manual_bid_security_at"),
  manualContractSecurityAt: instant("manual_contract_security_at"),
  manualContractSigningAt: instant("manual_contract_signing_at"),
  planStatus: lotPlanStatus("plan_status").notNull().default("not_generated"),
  documentReadiness: lotDocumentStatus("document_readiness").notNull().default("not_checked"),
  bidSecurityStatus: lotBidSecurityStatus("bid_security_status").notNull().default("not_started"),
}, (table) => [
  foreignKey({
    name: "tender_lots_organization_notice_fk",
    columns: [table.organizationId, table.noticeId],
    foreignColumns: [tenderNotices.organizationId, tenderNotices.id],
  }),
  unique("tender_lots_organization_id_uq").on(table.organizationId, table.id),
  uniqueIndex("tender_lots_notice_listed_lot_number_uq").on(table.organizationId, table.noticeId, table.lotNumber)
    .where(sql`${table.sourceListed} = true`),
  unique("tender_lots_notice_source_lot_uq").on(table.organizationId, table.noticeId, table.sourceLotId),
]);

export const lotAssessments = pgTable("lot_assessments", {
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  lotId: uuid("lot_id").notNull(),
  technicalFeasibility: lotTechnicalFeasibility("technical_feasibility"),
  executorRole: lotAssessmentExecutorRole("executor_role").notNull(),
  documentationReviewed: boolean("documentation_reviewed").notNull().default(false),
  initialPriceMinor: bigint("initial_price_minor", { mode: "number" }),
  estimatedCostMinor: bigint("estimated_cost_minor", { mode: "number" }),
  estimatedMarginBps: integer("estimated_margin_bps"),
  bidSecurityAmountMinor: bigint("bid_security_amount_minor", { mode: "number" }),
  bidSecurityMethod: lotSecurityMethod("bid_security_method"),
  keyRisks: varchar("key_risks", { length: maxReasonLength }),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.lotId] }),
  foreignKey({
    name: "lot_assessments_organization_lot_fk",
    columns: [table.organizationId, table.lotId],
    foreignColumns: [tenderLots.organizationId, tenderLots.id],
  }),
  check("lot_assessment_price_bounds", sql`${table.initialPriceMinor} between 0 and ${sql.raw(String(maxAssessmentAmountMinor))}`),
  check("lot_assessment_cost_bounds", sql`${table.estimatedCostMinor} between 0 and ${sql.raw(String(maxAssessmentAmountMinor))}`),
  check("lot_assessment_security_bounds", sql`${table.bidSecurityAmountMinor} between 0 and ${sql.raw(String(maxAssessmentAmountMinor))}`),
  check("lot_assessment_margin_bounds", sql`${table.estimatedMarginBps} between ${sql.raw(String(minMarginBasisPoints))} and 10000`),
]);

export const lotDecisions = pgTable("lot_decisions", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  lotId: uuid("lot_id").notNull(),
  decision: lotDecision("decision").notNull(),
  decisionMakerRole: lotDecisionMakerRole("decision_maker_role").notNull().default("director"),
  recordedByUserId: uuid("recorded_by_user_id").notNull(),
  occurredAt: instant("occurred_at").notNull(),
  enteredAt: instant("entered_at").notNull().defaultNow(),
  reason: varchar("reason", { length: maxReasonLength }),
}, (table) => [
  foreignKey({
    name: "lot_decisions_organization_lot_fk",
    columns: [table.organizationId, table.lotId],
    foreignColumns: [tenderLots.organizationId, tenderLots.id],
  }),
  index("lot_decisions_organization_lot_idx").on(table.organizationId, table.lotId),
  check("lot_decisions_decline_reason_check", sql`${table.decision} <> 'declined'
    or (${table.reason} is not null and ${table.reason} ~ '[^[:space:]]')`),
]);

export const lotStatusHistory = pgTable("lot_status_history", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  lotId: uuid("lot_id").notNull(),
  fromStatus: lotStatus("from_status").notNull(),
  incompletePackage: boolean("incomplete_package"),
  toStatus: lotStatus("to_status").notNull(),
  recordedByUserId: uuid("recorded_by_user_id").notNull(),
  occurredAt: instant("occurred_at").notNull(),
  enteredAt: instant("entered_at").notNull().defaultNow(),
  reason: varchar("reason", { length: maxReasonLength }),
}, (table) => [
  foreignKey({
    name: "lot_status_history_organization_lot_fk",
    columns: [table.organizationId, table.lotId],
    foreignColumns: [tenderLots.organizationId, tenderLots.id],
  }),
  index("lot_status_history_organization_lot_idx").on(table.organizationId, table.lotId),
  check("lot_status_history_outcome_reason_check", sql`${table.toStatus} not in ('declined', 'rejected')
    or (${table.reason} is not null and ${table.reason} ~ '[^[:space:]]')`),
]);

export const observationKind = pgEnum("observation_kind", [
  "ready_interval", "returned", "bid_security", "contract_security",
]);
export const lotObservations = pgTable("lot_observations", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull(),
  lotId: uuid("lot_id").notNull(),
  kind: observationKind("kind").notNull(),
  occurredAt: instant("occurred_at").notNull(),
  enteredAt: instant("entered_at").notNull().defaultNow(),
  endedAt: instant("ended_at"),
  incompletePackage: boolean("incomplete_package"),
  reason: varchar("reason", { length: maxReasonLength }),
}, table => [
  foreignKey({ name: "lot_observations_lot_fk", columns: [table.organizationId, table.lotId],
    foreignColumns: [tenderLots.organizationId, tenderLots.id] }),
  index("lot_observations_lot_idx").on(table.organizationId, table.lotId),
]);
