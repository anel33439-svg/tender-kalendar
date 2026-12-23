import { and, eq, sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { z } from "zod";
import { BusinessCalendar, parsePlainDate } from "../domain/calendar/business-calendar";
import { recalculateOrganization } from "../domain/calendar/recalculate";
import type { CalendarDayInput } from "../domain/calendar/types";
import type { PlanConnection } from "../domain/tenders/plan-repository";
import { createMetrics } from "../domain/metrics/queries";
import { createNotificationStore } from "../domain/notifications/service";
import { createSourceJobs } from "../jobs/source-sync";
import { createTenderRepository } from "../domain/tenders/repository";
import type { LotTransition } from "../domain/tenders/types";
import { TenderWorkflowError } from "../domain/tenders/workflow";
import { createDiskRepository } from "../integrations/yandex-disk/repository";
import { DiskError, type DiskSettings } from "../integrations/yandex-disk/types";
import type { SpecialistSession } from "../lib/auth-config";
import { createPrivilegedDb } from "./privileged";
import { pilot } from "./pilot";
import { reportFailure } from "../lib/diagnostics";
import * as schema from "./schema";
import {
  auditAction, auditLog, auditObjectType, businessCalendarDays, organizationMembers, organizations, users,
} from "./schema";
import type { AuditEventInput, OrganizationMembership } from "./schema";

export type { AuditEventInput, OrganizationMembership } from "./schema";

const uuid = z.guid();
const auditPayload = z.object({
  action: z.enum(auditAction.enumValues),
  objectType: z.enum(auditObjectType.enumValues),
  objectId: z.uuid(),
});
const calendarDayInput = z.object({
  date: z.string(),
  isBusinessDay: z.boolean(),
  source: z.string().trim().min(1),
  verifiedAt: z.date().nullable(),
});
const calendarDayFields = {
  date: businessCalendarDays.date,
  isBusinessDay: businessCalendarDays.isBusinessDay,
  source: businessCalendarDays.source,
  verifiedAt: businessCalendarDays.verifiedAt,
};
const membershipFields = {
  organizationId: organizationMembers.organizationId,
  userId: organizationMembers.userId,
  role: organizationMembers.role,
};
const yandexIdentity = z.object({
  subject: z.string().regex(/^\d{1,32}$/),
  email: z.string().trim().toLowerCase().pipe(z.email()),
  displayName: z.string().trim().min(1).max(160).nullable(),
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
    lock = false,
  ): Promise<OrganizationMembership> {
    if (!uuid.safeParse(userId).success || !uuid.safeParse(organizationId).success) {
      throw new OrganizationScopeError();
    }

    const query = connection.select(membershipFields).from(organizationMembers)
      .innerJoin(users, eq(users.id, organizationMembers.userId)).where(and(
        eq(organizationMembers.userId, userId),
        eq(organizationMembers.organizationId, organizationId),
        eq(users.active, true),
      ));
    // Share locks also block disabling the user while an authorized write is in progress.
    const [membership] = await (lock ? query.for("share") : query);
    if (!membership) throw new OrganizationScopeError();
    return membership;
  }

  function requireOrganizationScope(
    userId: string,
    organizationId: string,
  ): Promise<OrganizationMembership> {
    return requireMembership(db, userId, organizationId);
  }

  async function resolvePilotIdentity(
    identity: z.input<typeof yandexIdentity>,
    saveDisplayName = false,
  ): Promise<OrganizationMembership | null> {
    const parsed = yandexIdentity.safeParse(identity);
    if (!parsed.success) return null;
    const { subject, email, displayName } = parsed.data;

    function selectInvitation(connection: Pick<typeof db, "select">) {
      return connection.select(membershipFields).from(organizationMembers)
        .innerJoin(users, eq(users.id, organizationMembers.userId)).where(and(
          eq(organizationMembers.organizationId, pilot.organizationId),
          eq(organizationMembers.userId, pilot.specialistId),
          eq(organizationMembers.role, "specialist"),
          eq(users.yandexSubject, subject),
          eq(users.workingEmail, email),
          eq(users.active, true),
        ));
    }

    if (!saveDisplayName || displayName === null) {
      const [membership] = await selectInvitation(db);
      return membership ?? null;
    }
    return db.transaction(async (tx) => {
      const [membership] = await selectInvitation(tx).for("update");
      if (!membership) return null;
      await tx.update(users).set({ displayName }).where(eq(users.id, membership.userId));
      return membership;
    });
  }

  async function writeAuditEvent(input: AuditEventInput): Promise<void> {
    const payload = auditPayload.safeParse(input);
    if (!payload.success) throw new Error("Invalid audit event");
    const { organizationId, userId } = input;

    await db.transaction(async (tx) => {
      await requireMembership(tx, userId, organizationId, true);
      await tx.insert(auditLog).values({ organizationId, userId, ...payload.data });
    });
  }

  function forOrganization(userId: string, organizationId: string) {
    const organizationFilter = eq(organizations.id, organizationId);
    const calendarFilter = eq(businessCalendarDays.organizationId, organizationId);

    function selectCalendarDays(connection: Pick<typeof db, "select">) {
      return connection.select(calendarDayFields).from(businessCalendarDays)
        .where(calendarFilter).orderBy(businessCalendarDays.date);
    }

    async function getOrganization() {
      return db.transaction(async (tx) => {
        await requireMembership(tx, userId, organizationId, true);
        const [organization] = await tx.select().from(organizations).where(organizationFilter);
        return organization;
      });
    }

    async function renameOrganization(name: string): Promise<void> {
      await db.transaction(async (tx) => {
        await requireMembership(tx, userId, organizationId, true);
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

    async function importCalendarDays(rows: readonly CalendarDayInput[]): Promise<void> {
      await db.transaction(async (tx) => {
        await requireMembership(tx, userId, organizationId, true);
        if (rows.length === 0) return;

        const dates = new Set<string>();
        const values = rows.map((row) => {
          const parsed = calendarDayInput.parse(row);
          const date = parsePlainDate(parsed.date).toString();
          if (dates.has(date)) throw new RangeError("Duplicate calendar date");
          dates.add(date);
          return { ...parsed, date, organizationId };
        });
        // Consistent row locking order for overlapping imports.
        values.sort((first, second) => first.date.localeCompare(second.date));
        await tx.insert(businessCalendarDays).values(values).onConflictDoUpdate({
          target: [businessCalendarDays.organizationId, businessCalendarDays.date],
          set: {
            isBusinessDay: sql`excluded.is_business_day`,
            source: sql`excluded.source`,
            verifiedAt: sql`excluded.verified_at`,
          },
        });
        await tx.insert(auditLog).values({ userId, organizationId, action: "calendar.update", objectType: "organization", objectId: organizationId });
        await recalculateOrganization(tx, organizationId, new Date());
      });
    }

    async function listCalendarDays(): Promise<CalendarDayInput[]> {
      return db.transaction(async (tx) => {
        await requireMembership(tx, userId, organizationId, true);
        return selectCalendarDays(tx);
      });
    }

    async function loadBusinessCalendar(): Promise<BusinessCalendar> {
      return db.transaction(async (tx) => {
        await requireMembership(tx, userId, organizationId, true);
        const [organization] = await tx.select({ timezone: organizations.timezone })
          .from(organizations).where(organizationFilter);
        return new BusinessCalendar(organization.timezone, await selectCalendarDays(tx));
      });
    }

    async function scoped<Result>(operation: (tx: PlanConnection<DriverResult>) => Promise<Result>) {
      try {
        return await db.transaction(async (tx) => {
          await requireMembership(tx, userId, organizationId, true);
          return operation(tx);
        });
      } catch (error) {
        if (error instanceof OrganizationScopeError || error instanceof TenderWorkflowError) throw error;
        // Driver errors can contain SQL parameters. Translate only after rollback.
        reportFailure("database.operation", error);
        throw new TenderWorkflowError("storage_failure");
      }
    }
    const tenders = createTenderRepository<DriverResult>({ userId, organizationId }, scoped);
    const sourceJobs = createSourceJobs<DriverResult>({ userId, organizationId }, scoped);
    function yandexDisk(settings: DiskSettings | null) {
      return createDiskRepository<DriverResult>({ userId, organizationId }, settings, async (operation) => {
        try {
          return await db.transaction(async (tx) => {
            await requireMembership(tx, userId, organizationId, true);
            return operation(tx);
          });
        } catch (error) {
          if (error instanceof OrganizationScopeError || error instanceof DiskError) throw error;
          reportFailure("disk.operation", error);
          throw new DiskError("provider_unavailable");
        }
      });
    }
    const metrics = createMetrics<DriverResult>({ userId, organizationId }, scoped);
    const notifications = createNotificationStore<DriverResult>({ userId, organizationId }, scoped);
    return { metrics, getOrganization, renameOrganization, importCalendarDays, listCalendarDays, loadBusinessCalendar, yandexDisk, sourceJobs, notifications, ...tenders };
  }

  function transitionLot(lotId: string, transition: LotTransition, actor: SpecialistSession) {
    return forOrganization(actor.userId, actor.organizationId).transitionLot(lotId, transition);
  }

  return { requireOrganizationScope, resolvePilotIdentity, writeAuditEvent, forOrganization, transitionLot };
}

export function createDb(databaseUrl: string) {
  const db = createPrivilegedDb(databaseUrl);
  return { ...createTenantBoundary(db), close: () => db.$client.end() };
}

export type Db = ReturnType<typeof createDb>;
