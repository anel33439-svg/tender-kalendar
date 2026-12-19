import { foreignKey, index, integer, jsonb, pgEnum, pgTable, timestamp, unique, uuid, varchar } from "drizzle-orm/pg-core";
import { sourceChangeFields, sourceErrorCodes } from "../../domain/sources/types";
import type { SourceChangeValue, SourceSnapshot } from "../../domain/sources/types";
import { organizations } from "./organizations";
import { tenderLots, tenderNotices } from "./tenders";

const instant = (name: string) => timestamp(name, { mode: "date", withTimezone: true });
export const sourceChangeField = pgEnum("source_change_field", sourceChangeFields);
export const sourceErrorCode = pgEnum("source_error_code", sourceErrorCodes);
export const sourceChangeReviewState = pgEnum("source_change_review_state", ["review_required", "reviewed"]);

export const sourceSnapshots = pgTable("source_snapshots", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  noticeId: uuid("notice_id").notNull(),
  providerSnapshotId: varchar("provider_snapshot_id", { length: 128 }).notNull(),
  contentHash: varchar("content_hash", { length: 64 }),
  payload: jsonb("payload").$type<SourceSnapshot>().notNull(),
  detectedAt: instant("detected_at").notNull(),
}, (table) => [
  foreignKey({ name: "source_snapshots_organization_notice_fk", columns: [table.organizationId, table.noticeId],
    foreignColumns: [tenderNotices.organizationId, tenderNotices.id] }),
  unique("source_snapshots_organization_notice_id_uq").on(table.organizationId, table.noticeId, table.id),
  unique("source_snapshots_provider_snapshot_uq").on(table.organizationId, table.noticeId, table.providerSnapshotId),
]);

export const eisSourceChecks = pgTable("eis_source_checks", {
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  noticeId: uuid("notice_id").notNull(),
  currentSnapshotId: uuid("current_snapshot_id"),
  lastAttemptedAt: instant("last_attempted_at").notNull(),
  lastSuccessfulAt: instant("last_successful_at"),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  lastErrorCode: sourceErrorCode("last_error_code"),
}, (table) => [
  foreignKey({ name: "eis_source_checks_organization_notice_fk", columns: [table.organizationId, table.noticeId],
    foreignColumns: [tenderNotices.organizationId, tenderNotices.id] }),
  foreignKey({ name: "eis_source_checks_current_snapshot_fk", columns: [table.organizationId, table.noticeId, table.currentSnapshotId],
    foreignColumns: [sourceSnapshots.organizationId, sourceSnapshots.noticeId, sourceSnapshots.id] }),
  unique("eis_source_checks_organization_notice_uq").on(table.organizationId, table.noticeId),
]);

export const sourceChanges = pgTable("source_changes", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  noticeId: uuid("notice_id").notNull(),
  snapshotId: uuid("snapshot_id").notNull(),
  lotId: uuid("lot_id"),
  sourceLotId: varchar("source_lot_id", { length: 128 }),
  fingerprint: varchar("fingerprint", { length: 64 }).notNull(),
  field: sourceChangeField("field").notNull(),
  oldValue: jsonb("old_value").$type<SourceChangeValue>(),
  newValue: jsonb("new_value").$type<SourceChangeValue>(),
  detectedAt: instant("detected_at").notNull(),
  affectedTaskIds: uuid("affected_task_ids").array().notNull(),
  reviewedAt: instant("reviewed_at"),
  reviewState: sourceChangeReviewState("review_state").notNull().default("review_required"),
}, (table) => [
  foreignKey({ name: "source_changes_organization_snapshot_fk", columns: [table.organizationId, table.noticeId, table.snapshotId],
    foreignColumns: [sourceSnapshots.organizationId, sourceSnapshots.noticeId, sourceSnapshots.id] }),
  foreignKey({ name: "source_changes_organization_lot_fk", columns: [table.organizationId, table.lotId],
    foreignColumns: [tenderLots.organizationId, tenderLots.id] }),
  unique("source_changes_snapshot_fingerprint_uq").on(table.snapshotId, table.fingerprint),
  index("source_changes_organization_notice_detected_idx").on(table.organizationId, table.noticeId, table.detectedAt),
]);
