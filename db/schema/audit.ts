import { index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { organizations } from "./organizations";

export const auditLog = pgTable("audit_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  // Keep the pseudonymous actor ID even after the user's identity is deleted.
  userId: uuid("user_id").notNull(),
  action: text("action").notNull(),
  objectType: text("object_type").notNull(),
  objectId: text("object_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index("audit_log_organization_created_at_idx").on(table.organizationId, table.createdAt)]);

export type AuditEventInput = Pick<
  typeof auditLog.$inferInsert,
  "organizationId" | "userId" | "action" | "objectType" | "objectId"
>;
