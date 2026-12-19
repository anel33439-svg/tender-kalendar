import { boolean, integer, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";

export const organizations = pgTable("organizations", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  timezone: text("timezone").notNull(),
});

export const pilotSettings = pgTable("pilot_settings", {
  organizationId: uuid("organization_id").primaryKey().references(() => organizations.id),
  approachingHours: integer("approaching_hours").notNull().default(24),
  directorDays: integer("director_days").notNull().default(7),
  telegram: boolean("telegram").notNull().default(true),
  max: boolean("max").notNull().default(true),
  monitoring: boolean("monitoring").notNull().default(true),
  firstMonth: text("first_month"),
  baseline: jsonb("baseline").$type<Partial<Record<string, number>>>(),
});
