import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { Pool } from "pg";
import { z } from "zod";
import * as schema from "./schema";
import { auditLog, organizationMembers } from "./schema";
import type { AuditEventInput, OrganizationMembership } from "./schema";

export type { AuditEventInput, OrganizationMembership } from "./schema";

const uuid = z.guid();

export class OrganizationScopeError extends Error {
  constructor() {
    super("Organization access denied");
    this.name = "OrganizationScopeError";
  }
}

export function createTenantBoundary<DriverResult extends PgQueryResultHKT>(
  db: PgDatabase<DriverResult, typeof schema>,
) {
  function membershipQuery(
    connection: Pick<typeof db, "select">,
    userId: string,
    organizationId: string,
  ) {
    if (!uuid.safeParse(userId).success || !uuid.safeParse(organizationId).success) {
      throw new OrganizationScopeError();
    }

    return connection.select().from(organizationMembers).where(and(
      eq(organizationMembers.userId, userId),
      eq(organizationMembers.organizationId, organizationId),
    ));
  }

  async function requireOrganizationScope(
    userId: string,
    organizationId: string,
  ): Promise<OrganizationMembership> {
    const [membership] = await membershipQuery(db, userId, organizationId);
    if (!membership) throw new OrganizationScopeError();
    return membership;
  }

  async function writeAuditEvent(input: AuditEventInput): Promise<void> {
    const { organizationId, userId, action, objectType, objectId } = input;

    await db.transaction(async (tx) => {
      // Hold the membership until commit so revocation cannot race the insert.
      const [membership] = await membershipQuery(tx, userId, organizationId).for("key share");
      if (!membership) throw new OrganizationScopeError();

      await tx.insert(auditLog).values({ organizationId, userId, action, objectType, objectId });
    });
  }

  return { requireOrganizationScope, writeAuditEvent };
}

export function createDb(databaseUrl: string) {
  const client = new Pool({ connectionString: databaseUrl });
  const db = drizzle({ client, schema });
  return Object.assign(db, createTenantBoundary(db));
}

export type Db = ReturnType<typeof createDb>;
