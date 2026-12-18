import { and, eq, isNull } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { getEnv } from "../lib/env";
import { seedProcedureDefaults } from "../domain/tenders/plan-repository";
import type { AppEnv } from "../lib/env";
import { createPrivilegedDb } from "./privileged";
import { pilot } from "./pilot";
import * as schema from "./schema";
import { organizationMembers, organizations, users } from "./schema";

export async function seedPilot<DriverResult extends PgQueryResultHKT>(
  db: PgDatabase<DriverResult, typeof schema>,
  env: Pick<AppEnv, "ORGANIZATION_TIMEZONE" | "PILOT_ORGANIZATION_NAME" | "PILOT_SPECIALIST_EMAIL" |
    "PILOT_SPECIALIST_YANDEX_ID">,
): Promise<void> {
  const { organizationId, specialistId } = pilot;
  const workingEmail = env.PILOT_SPECIALIST_EMAIL?.trim().toLowerCase();
  const yandexSubject = env.PILOT_SPECIALIST_YANDEX_ID?.trim();
  if (Boolean(workingEmail) !== Boolean(yandexSubject)) {
    throw new Error("Configure both specialist invitation fields");
  }
  await db.transaction(async (tx) => {
    const [createdOrganization] = await tx.insert(organizations).values({
      id: organizationId,
      name: env.PILOT_ORGANIZATION_NAME ?? pilot.defaultOrganizationName,
      timezone: env.ORGANIZATION_TIMEZONE,
    }).onConflictDoNothing().returning({ id: organizations.id });

    // Provision access only on initial setup. A missing account or membership in an existing pilot may be revoked.
    if (createdOrganization) {
      const [createdSpecialist] = await tx.insert(users).values({ id: specialistId })
        .onConflictDoNothing().returning({ id: users.id });
      if (createdSpecialist) {
        await tx.insert(organizationMembers).values({
          organizationId,
          userId: specialistId,
          role: "specialist",
        });
      }
    }

    if (workingEmail && yandexSubject) {
      await tx.update(users).set({ workingEmail, yandexSubject }).where(and(
        eq(users.id, specialistId), isNull(users.workingEmail), isNull(users.yandexSubject),
      ));
    }
    await seedProcedureDefaults(tx, organizationId);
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
