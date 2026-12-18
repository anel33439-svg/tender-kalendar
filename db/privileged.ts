import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

// Unrestricted database connection for seed and maintenance code.
export function createPrivilegedDb(databaseUrl: string) {
  const client = new Pool({ connectionString: databaseUrl });
  return drizzle({ client, schema });
}
