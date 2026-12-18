import { sql } from "drizzle-orm";
import { boolean, check, pgTable, text, timestamp, unique, uuid, varchar } from "drizzle-orm/pg-core";
import { organizations } from "./organizations";
import { diskScopes } from "../../integrations/yandex-disk/types";

export const yandexDiskConnections = pgTable("yandex_disk_connections", {
  id: uuid("id").primaryKey(),
  organizationId: uuid("organization_id").notNull().references(() => organizations.id),
  deviceId: varchar("device_id", { length: 50 }).notNull(),
  basePath: varchar("base_path", { length: 1024 }),
  scopes: text("scopes").array().notNull(),
  accessCiphertext: text("access_ciphertext").notNull(),
  refreshCiphertext: text("refresh_ciphertext").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  refreshedAt: timestamp("refreshed_at", { withTimezone: true }),
  disconnectPending: boolean("disconnect_pending").notNull().default(false),
}, (table) => [
  unique("yandex_disk_connections_organization_uq").on(table.organizationId),
  check("yandex_disk_connections_scopes_check", sql`${table.scopes} = ARRAY[${sql.raw(`'${diskScopes[0]}', '${diskScopes[1]}'`)}]::text[]`),
]);
