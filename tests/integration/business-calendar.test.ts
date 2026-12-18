import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OrganizationScopeError } from "../../db/client";
import { organizationMembers, organizations, users } from "../../db/schema";
import { subtractDuration } from "../../domain/calendar/schedule";
import { createTestDb } from "../helpers/db";

const organizationA = "00000000-0000-4000-8000-00000000200a";
const organizationB = "00000000-0000-4000-8000-00000000200b";
const userA = "00000000-0000-4000-8000-00000000201a";
const userB = "00000000-0000-4000-8000-00000000201b";
const verifiedAt = new Date("2026-12-01T12:00:00Z");

describe("organization-scoped production calendar", () => {
  let testDb: Awaited<ReturnType<typeof createTestDb>>;

  beforeAll(async () => {
    testDb = await createTestDb();
    await testDb.privilegedDb.insert(organizations).values([
      { id: organizationA, name: "Organization A", timezone: "Europe/Moscow" },
      { id: organizationB, name: "Organization B", timezone: "Asia/Tokyo" },
    ]);
    await testDb.privilegedDb.insert(users).values([{ id: userA }, { id: userB }]);
    await testDb.privilegedDb.insert(organizationMembers).values([
      { organizationId: organizationA, userId: userA, role: "specialist" },
      { organizationId: organizationB, userId: userB, role: "specialist" },
    ]);
  }, 15_000);

  afterAll(async () => {
    await testDb?.close();
  });

  it("loads imported exceptions for scheduling in the tenant's timezone", async () => {
    const scope = testDb.db.forOrganization(userA, organizationA);
    const input = {
      date: "2026-12-14",
      isBusinessDay: false,
      source: "pilot",
      verifiedAt,
    };
    await scope.importCalendarDays([input]);

    expect(await scope.listCalendarDays()).toContainEqual(input);
    const calendar = await scope.loadBusinessCalendar();
    expect(subtractDuration(
      new Date("2026-12-14T22:00:00Z"), // 01:00 Tuesday in Moscow
      { unit: "business_days", amount: 1 },
      calendar,
    )).toEqual(new Date("2026-12-10T22:00:00Z"));
  });

  it("upserts calendar days and replaces stale verification metadata", async () => {
    const scope = testDb.db.forOrganization(userA, organizationA);
    const input = { date: "2026-12-26", isBusinessDay: true, source: "pilot", verifiedAt };
    await scope.importCalendarDays([input]);
    const correction = { ...input, isBusinessDay: false, source: "manual", verifiedAt: null };
    await scope.importCalendarDays([correction]);
    await scope.importCalendarDays([correction]);

    const records = await scope.listCalendarDays();
    expect(records.filter(({ date }) => date === input.date)).toEqual([correction]);
  });

  it("keeps calendar changes within the authorized organization", async () => {
    const scopeA = testDb.db.forOrganization(userA, organizationA);
    const scopeB = testDb.db.forOrganization(userB, organizationB);
    const input = { date: "2026-12-28", isBusinessDay: true, source: "manual", verifiedAt: null };
    await scopeA.importCalendarDays([{ ...input, isBusinessDay: false }]);
    await scopeB.importCalendarDays([input]);

    const outsideScope = testDb.db.forOrganization(userA, organizationB);
    await expect(outsideScope.importCalendarDays([{ ...input, isBusinessDay: false }]))
      .rejects.toBeInstanceOf(OrganizationScopeError);
    await expect(outsideScope.listCalendarDays()).rejects.toBeInstanceOf(OrganizationScopeError);
    await expect(outsideScope.loadBusinessCalendar()).rejects.toBeInstanceOf(OrganizationScopeError);
    expect((await scopeB.loadBusinessCalendar()).isBusinessDay(input.date)).toBe(true);
    expect((await scopeA.loadBusinessCalendar()).isBusinessDay(input.date)).toBe(false);
  });

  it("ignores an organization ID embedded in an import row", async () => {
    const scope = testDb.db.forOrganization(userA, organizationA);
    const input = {
      date: "2026-12-24",
      isBusinessDay: false,
      source: "manual",
      verifiedAt: null,
      organizationId: organizationB,
    };
    await scope.importCalendarDays([input]);
    expect((await scope.loadBusinessCalendar()).isBusinessDay(input.date)).toBe(false);
    const other = await testDb.db.forOrganization(userB, organizationB).loadBusinessCalendar();
    expect(other.isBusinessDay(input.date)).toBe(true);
  });

  it("rejects a batch with an invalid date without importing its valid rows", async () => {
    const scope = testDb.db.forOrganization(userA, organizationA);
    const input = { date: "2026-12-25", isBusinessDay: false, source: "pilot", verifiedAt: null };
    await expect(scope.importCalendarDays([input, { ...input, date: "2026-02-29" }])).rejects.toThrow();
    expect((await scope.listCalendarDays()).map(({ date }) => date)).not.toContain(input.date);
  });

  it("rejects ambiguous duplicate dates within an import", async () => {
    const scope = testDb.db.forOrganization(userA, organizationA);
    const input = { date: "2027-01-02", isBusinessDay: false, source: "pilot", verifiedAt: null };
    await expect(scope.importCalendarDays([input, { ...input, isBusinessDay: true }])).rejects.toThrow();
    expect((await scope.listCalendarDays()).map(({ date }) => date)).not.toContain(input.date);
  });

  it("checks membership again when an existing calendar scope is used after revocation", async () => {
    const thirdUser = "00000000-0000-4000-8000-00000000201c";
    await testDb.privilegedDb.insert(users).values({ id: thirdUser });
    await testDb.privilegedDb.insert(organizationMembers).values({
      organizationId: organizationA,
      userId: thirdUser,
      role: "specialist",
    });
    const scope = testDb.db.forOrganization(thirdUser, organizationA);
    await expect(scope.listCalendarDays()).resolves.toBeInstanceOf(Array);
    await testDb.privilegedDb.delete(organizationMembers).where(and(
      eq(organizationMembers.userId, thirdUser),
      eq(organizationMembers.organizationId, organizationA),
    ));
    await expect(scope.importCalendarDays([])).rejects.toBeInstanceOf(OrganizationScopeError);
    await expect(scope.listCalendarDays()).rejects.toBeInstanceOf(OrganizationScopeError);
  });
});
