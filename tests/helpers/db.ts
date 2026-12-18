import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { fileURLToPath } from "node:url";
import { createTenantBoundary } from "../../db/client";
import * as schema from "../../db/schema";

const migrationsFolder = fileURLToPath(new URL("../../db/migrations", import.meta.url));

export async function createTestDb() {
  const client = new PGlite();
  const privilegedDb = drizzle({ client, schema });

  try {
    await migrate(privilegedDb, { migrationsFolder });
    return {
      db: createTenantBoundary(privilegedDb),
      privilegedDb,
      close: () => client.close(),
    };
  } catch (error) {
    await client.close();
    throw error;
  }
}
