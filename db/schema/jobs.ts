import { sql } from "drizzle-orm";
import { foreignKey, pgTable, timestamp, unique, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";
import { organizations } from "./organizations";
import { sourceSnapshots } from "./sources";
import { tenderNotices } from "./tenders";

const instant = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
export const workerHealth = pgTable("worker_health", {
  organizationId: uuid("organization_id").primaryKey().references(() => organizations.id),
  lastSeenAt: instant("last_seen_at").notNull(),
});

export const sourceMonitoring = pgTable("source_monitoring", {
  organizationId: uuid("organization_id").notNull(),
  noticeId: uuid("notice_id").notNull(),
  since: instant("since").notNull(),
  lastWindow: instant("last_window"),
}, t => [
  foreignKey({ name: "monitor_notice_fk", columns: [t.organizationId, t.noticeId],
    foreignColumns: [tenderNotices.organizationId, tenderNotices.id] }),
  unique().on(t.organizationId, t.noticeId),
]);

export const sourceEvents = pgTable("source_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull(),
  noticeId: uuid("notice_id").notNull(),
  snapshotId: uuid("snapshot_id"),
  kind: varchar("kind", { enum: ["source.stale", "source.changed"] }).notNull(),
  severity: varchar("severity", { enum: ["critical", "warning"] }).notNull(),
  detectedAt: instant("detected_at").notNull(),
  queuedAt: instant("queued_at"),
  deliveredAt: instant("delivered_at"),
  closedAt: instant("closed_at"),
}, t => [
  foreignKey({ name: "event_notice_fk", columns: [t.organizationId, t.noticeId],
    foreignColumns: [tenderNotices.organizationId, tenderNotices.id] }),
  foreignKey({ name: "event_snapshot_fk", columns: [t.organizationId, t.noticeId, t.snapshotId],
    foreignColumns: [sourceSnapshots.organizationId, sourceSnapshots.noticeId, sourceSnapshots.id] }),
  unique().on(t.snapshotId),
  uniqueIndex("one_open_stale_event").on(t.organizationId, t.noticeId)
    .where(sql`${t.kind} = 'source.stale' and ${t.closedAt} is null`),
]);
