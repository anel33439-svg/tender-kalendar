import { index, pgEnum, pgTable, timestamp, uuid } from "drizzle-orm/pg-core";
import { organizations } from "./organizations";

export const auditAction = pgEnum("audit_action", ["lot.update", "organization.rename", "readiness.override", "disk.connect", "disk.disconnect", "disk.base_update", "document.update", "settings.update", "calendar.update", "template.update", "baseline.update", "source.review"]);
export const auditObjectType = pgEnum("audit_object_type", ["lot", "organization", "readiness_override", "disk_connection", "document", "source_change"]);

export const auditLog = pgTable("audit_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  // Keep the pseudonymous actor ID even after the user's identity is deleted.
  userId: uuid("user_id").notNull(),
  action: auditAction("action").notNull(),
  objectType: auditObjectType("object_type").notNull(),
  objectId: uuid("object_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index("audit_log_organization_created_at_idx").on(table.organizationId, table.createdAt)]);

export type AuditEventInput = Pick<
  typeof auditLog.$inferInsert,
  "organizationId" | "userId" | "action" | "objectType" | "objectId"
>;
