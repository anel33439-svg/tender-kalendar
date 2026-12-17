import { index, pgEnum, pgTable, primaryKey, uuid } from "drizzle-orm/pg-core";
import { organizations } from "./organizations";

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
});

export const organizationRole = pgEnum("organization_role", ["specialist"]);

export const organizationMembers = pgTable("organization_members", {
  organizationId: uuid("organization_id").notNull().references(() => organizations.id, {
    onDelete: "cascade",
  }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  role: organizationRole("role").notNull(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.userId] }),
  index("organization_members_user_id_idx").on(table.userId),
]);

export type OrganizationMembership = typeof organizationMembers.$inferSelect;
