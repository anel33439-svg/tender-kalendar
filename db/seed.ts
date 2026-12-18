import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { getEnv } from "../lib/env";
import type { AppEnv } from "../lib/env";
import { createPrivilegedDb } from "./privileged";
import * as schema from "./schema";
import { organizationMembers, organizations, users } from "./schema";

const organizationId = "748b8b4b-4e7b-4ae2-a232-cd5623fcea66";
const specialistId = "c890483e-3c62-4609-a812-2a5d447360b5";

export async function seedPilot<DriverResult extends PgQueryResultHKT>(
  db: PgDatabase<DriverResult, typeof schema>,
  env: Pick<AppEnv, "ORGANIZATION_TIMEZONE">,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.insert(organizations).values({
      id: organizationId,
      name: "Пилотная организация",
      timezone: env.ORGANIZATION_TIMEZONE,
    }).onConflictDoNothing();
    await tx.insert(users).values({ id: specialistId }).onConflictDoNothing();
    await tx.insert(organizationMembers).values({
      organizationId,
      userId: specialistId,
      role: "specialist",
    }).onConflictDoNothing();
  });
}

if (import.meta.main) {
  const env = getEnv();
  const db = createPrivilegedDb(env.DATABASE_URL);
  try {
    await seedPilot(db, env);
  } finally {
    await db.$client.end();
  }
}
