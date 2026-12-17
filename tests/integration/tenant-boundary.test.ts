import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OrganizationScopeError } from "../../db/client";
import { auditLog, organizationMembers, organizations, users } from "../../db/schema";
import { seedPilot } from "../../db/seed";
import { createTestDb } from "../helpers/db";

const organizationA = "00000000-0000-4000-8000-00000000000a";
const organizationB = "00000000-0000-4000-8000-00000000000b";
const userA = "00000000-0000-4000-8000-00000000001a";
const userB = "00000000-0000-4000-8000-00000000001b";

describe("tenant boundary", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;

  beforeAll(async () => {
    db = await createTestDb();
    await db.insert(organizations).values([
      { id: organizationA, name: "Organization A", timezone: "Europe/Moscow" },
      { id: organizationB, name: "Organization B", timezone: "Asia/Tokyo" },
    ]);
    await db.insert(users).values([{ id: userA }, { id: userB }]);
    await db.insert(organizationMembers).values([
      { organizationId: organizationA, userId: userA, role: "specialist" },
      { organizationId: organizationB, userId: userB, role: "specialist" },
    ]);
  }, 15_000);

  afterAll(async () => {
    await db?.$client.close();
  });

  it("returns the membership for the requested user and organization", async () => {
    await expect(db.requireOrganizationScope(userA, organizationA)).resolves.toMatchObject({
      organizationId: organizationA,
      userId: userA,
      role: "specialist",
    });
  });

  it("denies reads for an organization with a different member", async () => {
    await expect(db.requireOrganizationScope(userA, organizationB)).rejects.toBeInstanceOf(
      OrganizationScopeError,
    );
    await expect(db.requireOrganizationScope(userA, "invalid-uuid")).rejects.toBeInstanceOf(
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
        objectId: "lot-forbidden",
      }),
    ).rejects.toBeInstanceOf(OrganizationScopeError);

    const rows = await db.select().from(auditLog).where(eq(auditLog.organizationId, organizationB));
    expect(rows).toEqual([]);
  });

  it("stores the internal user ID, action, object and UTC instant", async () => {
    await db.execute(sql`set time zone 'Asia/Tokyo'`);
    const input = {
      organizationId: organizationA,
      userId: userA,
      action: "lot.update",
      objectType: "lot",
      objectId: "lot-123",
      ip: "192.0.2.1",
      phone: "+70000000000",
      documentContents: "private file contents",
    };
    const before = Date.now();
    await db.writeAuditEvent(input);
    const after = Date.now();

    const rows = await db.select().from(auditLog).where(eq(auditLog.organizationId, organizationA));
    expect(rows).toEqual([{
      id: expect.any(String),
      organizationId: organizationA,
      userId: userA,
      action: "lot.update",
      objectType: "lot",
      objectId: "lot-123",
      createdAt: expect.any(Date),
    }]);
    const timestamp = rows[0].createdAt;
    expect(timestamp.getTime()).toBeGreaterThanOrEqual(before);
    expect(timestamp.getTime()).toBeLessThanOrEqual(after);
  });
});

it("seeds one pilot organization and one specialist across repeated runs", async () => {
  const db = await createTestDb();

  try {
    await seedPilot(db, { ORGANIZATION_TIMEZONE: "Europe/Moscow" });
    await seedPilot(db, { ORGANIZATION_TIMEZONE: "Europe/Moscow" });

    const [organization, ...otherOrganizations] = await db.select().from(organizations);
    const [specialist, ...otherUsers] = await db.select().from(users);
    const memberships = await db.select().from(organizationMembers);
    expect(otherOrganizations).toEqual([]);
    expect(otherUsers).toEqual([]);
    expect(organization).toMatchObject({ timezone: "Europe/Moscow" });
    expect(memberships).toEqual([{
      organizationId: organization.id,
      userId: specialist.id,
      role: "specialist",
    }]);
  } finally {
    await db.$client.close();
  }
}, 15_000);
