import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, OrganizationScopeError } from "../../db/client";
import type { AuditEventInput } from "../../db/client";
import { auditLog, organizationMembers, organizations, users } from "../../db/schema";
import { seedPilot } from "../../db/seed";
import { createTestDb } from "../helpers/db";

const organizationA = "00000000-0000-4000-8000-00000000000a";
const organizationB = "00000000-0000-4000-8000-00000000000b";
const userA = "00000000-0000-4000-8000-00000000001a";
const userB = "00000000-0000-4000-8000-00000000001b";
const lotId = "00000000-0000-4000-8000-00000000002a";

it("exposes tenant operations on the production client without privileged SQL access", async () => {
  const db = createDb("postgresql://unused:unused@127.0.0.1/unused");

  try {
    for (const property of ["select", "insert", "update", "delete", "execute", "transaction", "query", "$client"]) {
      expect(db).not.toHaveProperty(property);
    }
    expect(db.forOrganization).toBeTypeOf("function");
  } finally {
    await db.close();
  }
});

describe("tenant boundary", () => {
  type TestDb = Awaited<ReturnType<typeof createTestDb>>;
  let privilegedDb: TestDb["privilegedDb"];
  let db: TestDb["db"];
  let close: TestDb["close"];

  beforeAll(async () => {
    ({ db, privilegedDb, close } = await createTestDb());
    await privilegedDb.insert(organizations).values([
      { id: organizationA, name: "Organization A", timezone: "Europe/Moscow" },
      { id: organizationB, name: "Organization B", timezone: "Asia/Tokyo" },
    ]);
    await privilegedDb.insert(users).values([{ id: userA }, { id: userB }]);
    await privilegedDb.insert(organizationMembers).values([
      { organizationId: organizationA, userId: userA, role: "specialist" },
      { organizationId: organizationB, userId: userB, role: "specialist" },
    ]);
  }, 15_000);

  afterAll(async () => {
    await close?.();
  });

  it("returns the membership for the requested user and organization", async () => {
    await expect(db.requireOrganizationScope(userA, organizationA)).resolves.toMatchObject({
      organizationId: organizationA,
      userId: userA,
      role: "specialist",
    });
  });

  it("denies organization record reads from outside the member's scope", async () => {
    await expect(db.forOrganization(userA, organizationA).getOrganization()).resolves.toMatchObject({
      id: organizationA,
      timezone: "Europe/Moscow",
    });
    await expect(db.forOrganization(userA, organizationB).getOrganization()).rejects.toBeInstanceOf(
      OrganizationScopeError,
    );
    await expect(db.requireOrganizationScope(userA, "invalid-uuid")).rejects.toBeInstanceOf(
      OrganizationScopeError,
    );
  });

  it("renames only the authorized organization and audits the mutation", async () => {
    const scope = db.forOrganization(userA, organizationA);
    await scope.renameOrganization("Renamed organization A");
    await expect(scope.getOrganization()).resolves.toMatchObject({ name: "Renamed organization A" });
    await expect(
      db.forOrganization(userA, organizationB).renameOrganization("Forbidden rename"),
    ).rejects.toBeInstanceOf(OrganizationScopeError);
    await expect(db.forOrganization(userB, organizationB).getOrganization()).resolves.toMatchObject({
      name: "Organization B",
    });

    const events = await privilegedDb.select().from(auditLog)
      .where(eq(auditLog.action, "organization.rename"));
    expect(events).toMatchObject([{
      organizationId: organizationA,
      userId: userA,
      objectType: "organization",
      objectId: organizationA,
    }]);
  });

  it("rechecks membership when an existing tenant facade is used after revocation", async () => {
    const revokedUser = "00000000-0000-4000-8000-00000000001c";
    await privilegedDb.insert(users).values({ id: revokedUser });
    await privilegedDb.insert(organizationMembers).values({
      organizationId: organizationA,
      userId: revokedUser,
      role: "specialist",
    });
    const scope = db.forOrganization(revokedUser, organizationA);
    await expect(scope.getOrganization()).resolves.toMatchObject({ id: organizationA });
    await privilegedDb.delete(organizationMembers).where(and(
      eq(organizationMembers.organizationId, organizationA),
      eq(organizationMembers.userId, revokedUser),
    ));
    await expect(scope.getOrganization()).rejects.toBeInstanceOf(OrganizationScopeError);
    await expect(scope.renameOrganization("Forbidden rename")).rejects.toBeInstanceOf(
      OrganizationScopeError,
    );
  });

  it("denies cross-organization writes without persisting an audit event", async () => {
    await expect(
      db.writeAuditEvent({
        organizationId: organizationB,
        userId: userA,
        action: "lot.update",
        objectType: "lot",
        objectId: lotId,
      }),
    ).rejects.toBeInstanceOf(OrganizationScopeError);

    const rows = await privilegedDb.select().from(auditLog)
      .where(eq(auditLog.organizationId, organizationB));
    expect(rows).toEqual([]);
  });

  it.each([
    ["action", "192.0.2.1"],
    ["objectType", "+70000000000"],
    ["objectId", "private file contents"],
  ])("rejects sensitive text in the audit %s field before inserting", async (field, value) => {
    const validInput: AuditEventInput = {
      organizationId: organizationB,
      userId: userB,
      action: "lot.update",
      objectType: "lot",
      objectId: lotId,
    };
    const input = { ...validInput, [field]: value };

    await expect(db.writeAuditEvent(input)).rejects.toThrow("Invalid audit event");
    const rows = await privilegedDb.select().from(auditLog)
      .where(eq(auditLog.organizationId, organizationB));
    expect(rows).toEqual([]);
  });

  it("stores the internal user ID, action, object and UTC instant", async () => {
    await privilegedDb.execute(sql`set time zone 'Asia/Tokyo'`);
    const input = {
      organizationId: organizationA,
      userId: userA,
      action: "lot.update",
      objectType: "lot",
      objectId: lotId,
      ip: "192.0.2.1",
      phone: "+70000000000",
      documentContents: "private file contents",
    } as const;
    const before = Date.now();
    await db.writeAuditEvent(input);
    const after = Date.now();

    const rows = await privilegedDb.select().from(auditLog).where(and(
      eq(auditLog.organizationId, organizationA),
      eq(auditLog.objectId, lotId),
    ));
    expect(rows).toEqual([{
      id: expect.any(String),
      organizationId: organizationA,
      userId: userA,
      action: "lot.update",
      objectType: "lot",
      objectId: lotId,
      createdAt: expect.any(Date),
    }]);
    const timestamp = rows[0].createdAt;
    expect(timestamp.getTime()).toBeGreaterThanOrEqual(before);
    expect(timestamp.getTime()).toBeLessThanOrEqual(after);
  });
});

it("seeds one pilot organization and one specialist across repeated runs", async () => {
  const { privilegedDb, close } = await createTestDb();

  try {
    await seedPilot(privilegedDb, { ORGANIZATION_TIMEZONE: "Europe/Moscow" });
    await seedPilot(privilegedDb, { ORGANIZATION_TIMEZONE: "Europe/Moscow" });

    const [organization, ...otherOrganizations] = await privilegedDb.select().from(organizations);
    const [specialist, ...otherUsers] = await privilegedDb.select().from(users);
    const memberships = await privilegedDb.select().from(organizationMembers);
    expect(otherOrganizations).toEqual([]);
    expect(otherUsers).toEqual([]);
    expect(organization).toMatchObject({ timezone: "Europe/Moscow" });
    expect(memberships).toEqual([{
      organizationId: organization.id,
      userId: specialist.id,
      role: "specialist",
    }]);
  } finally {
    await close();
  }
}, 15_000);
