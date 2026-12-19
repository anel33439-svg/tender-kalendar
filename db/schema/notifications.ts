import { foreignKey, integer, pgTable, primaryKey, timestamp, uuid, varchar } from "drizzle-orm/pg-core";
import { organizationMembers } from "./users";

export const notificationDeliveries = pgTable("notification_deliveries", {
  organizationId: uuid("organization_id").notNull(),
  eventId: varchar("event_id", { length: 180 }).notNull(),
  recipientId: uuid("recipient_id").notNull(),
  channel: varchar("channel", { enum: ["telegram", "max"] }).notNull(),
  status: varchar("status", { enum: ["sending", "retry", "sent", "failed"] }).notNull(),
  attempts: integer("attempts").notNull(),
  attemptedAt: timestamp("attempted_at", { withTimezone: true }).notNull(),
  externalId: varchar("external_id", { length: 256 }),
  error: varchar("error", { enum: ["transient", "uncertain", "rejected"] }),
}, t => [
  primaryKey({ columns: [t.organizationId, t.eventId, t.recipientId, t.channel] }),
  foreignKey({ columns: [t.organizationId, t.recipientId],
    foreignColumns: [organizationMembers.organizationId, organizationMembers.userId] }).onDelete("cascade"),
]);
