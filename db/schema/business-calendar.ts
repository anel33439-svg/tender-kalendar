import { boolean, date, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { organizations } from "./organizations";

export const businessCalendarDays = pgTable("business_calendar_days", {
  organizationId: uuid("organization_id").notNull().references(() => organizations.id, {
    onDelete: "cascade",
  }),
  date: date("date", { mode: "string" }).notNull(),
  isBusinessDay: boolean("is_business_day").notNull(),
  source: text("source").notNull(),
  verifiedAt: timestamp("verified_at", { withTimezone: true, mode: "date" }),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.date] }),
]);
