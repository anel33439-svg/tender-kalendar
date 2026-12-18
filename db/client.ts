import { and, eq } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { z } from "zod";
import { createPrivilegedDb } from "./privileged";
import * as schema from "./schema";
import { auditAction, auditLog, auditObjectType, organizationMembers, organizations } from "./schema";
import type { AuditEventInput, OrganizationMembership } from "./schema";

export type { AuditEventInput, OrganizationMembership } from "./schema";

const uuid = z.guid();
const auditPayload = z.object({
  action: z.enum(auditAction.enumValues),
  objectType: z.enum(auditObjectType.enumValues),
  objectId: z.uuid(),
});

export class OrganizationScopeError extends Error {
  constructor() {
    super("Organization access denied");
    this.name = "OrganizationScopeError";
  }
}

export function createTenantBoundary<DriverResult extends PgQueryResultHKT>(
  db: PgDatabase<DriverResult, typeof schema>,
) {
  async function requireMembership(
    connection: Pick<typeof db, "select">,
    userId: string,
    organizationId: string,
    lock?: "key share",
  ): Promise<OrganizationMembership> {
    if (!uuid.safeParse(userId).success || !uuid.safeParse(organizationId).success) {
      throw new OrganizationScopeError();
    }

    const query = connection.select().from(organizationMembers).where(and(
      eq(organizationMembers.userId, userId),
      eq(organizationMembers.organizationId, organizationId),
    ));
    const [membership] = await (lock ? query.for(lock) : query);
    if (!membership) throw new OrganizationScopeError();
    return membership;
  }

  function requireOrganizationScope(
    userId: string,
    organizationId: string,
  ): Promise<OrganizationMembership> {
    return requireMembership(db, userId, organizationId);
  }

  async function writeAuditEvent(input: AuditEventInput): Promise<void> {
    const payload = auditPayload.safeParse(input);
    if (!payload.success) throw new Error("Invalid audit event");
    const { organizationId, userId } = input;

    await db.transaction(async (tx) => {
      await requireMembership(tx, userId, organizationId, "key share");
      await tx.insert(auditLog).values({ organizationId, userId, ...payload.data });
    });
  }

  function forOrganization(userId: string, organizationId: string) {
    const organizationFilter = eq(organizations.id, organizationId);

    async function getOrganization() {
      return db.transaction(async (tx) => {
        await requireMembership(tx, userId, organizationId, "key share");
        const [organization] = await tx.select().from(organizations).where(organizationFilter);
        return organization;
      });
    }

    async function renameOrganization(name: string): Promise<void> {
      await db.transaction(async (tx) => {
        await requireMembership(tx, userId, organizationId, "key share");
        await tx.update(organizations).set({ name }).where(organizationFilter);
        await tx.insert(auditLog).values({
          organizationId,
          userId,
          action: "organization.rename",
          objectType: "organization",
          objectId: organizationId,
        });
      });
    }

    return { getOrganization, renameOrganization };
  }

  return { requireOrganizationScope, writeAuditEvent, forOrganization };
}

export function createDb(databaseUrl: string) {
  const db = createPrivilegedDb(databaseUrl);
  return { ...createTenantBoundary(db), close: () => db.$client.end() };
}

export type Db = ReturnType<typeof createDb>;
