import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { createTenantBoundary } from "./client";
import * as schema from "./schema";
import { healthPolicy } from "../domain/operations/policy";
import type { SpecialistSession } from "../lib/auth-config";
import { reportFailure } from "../lib/diagnostics";

// Isolate probes from the application's pool; cancellation destroys this connection only.
export function createHealthDatabase(databaseUrl: string, actor: SpecialistSession) {
  const pool = new Pool({
    connectionString: databaseUrl, max: 1,
    connectionTimeoutMillis: healthPolicy.connectMs,
    statement_timeout: healthPolicy.statementMs,
    application_name: "tender-calendar-health",
    idleTimeoutMillis: 10_000,
  });
  pool.on("error", error => reportFailure("database.operation", error));
  return {
    async load(signal: AbortSignal) {
      signal.throwIfAborted();
      const client = await pool.connect();
      let released = false;
      const discard = () => {
        if (!released) { released = true; client.release(true); }
      };
      signal.addEventListener("abort", discard, { once: true });
      try {
        signal.throwIfAborted();
        const db = drizzle({ client, schema });
        return await createTenantBoundary(db).forOrganization(actor.userId, actor.organizationId).sourceJobs.health();
      } finally {
        signal.removeEventListener("abort", discard);
        if (signal.aborted) discard();
        else if (!released) { released = true; client.release(); }
      }
    },
    close: () => pool.end(),
  };
}
