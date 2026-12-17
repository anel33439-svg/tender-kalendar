import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { fileURLToPath } from "node:url";
import { createTenantBoundary } from "../../db/client";
import * as schema from "../../db/schema";

const migrationsFolder = fileURLToPath(new URL("../../db/migrations", import.meta.url));

export async function createTestDb() {
  const client = new PGlite();
  const db = drizzle({ client, schema });

  try {
    await migrate(db, { migrationsFolder });
    return Object.assign(db, createTenantBoundary(db));
  } catch (error) {
    await client.close();
    throw error;
  }
}
