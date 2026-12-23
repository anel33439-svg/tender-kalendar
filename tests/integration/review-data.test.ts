import { afterAll, beforeAll, expect, it } from "vitest";
import { createTestDb } from "../helpers/db";
import { organizations, users, organizationMembers, lotTasks } from "../../db/schema";
import auction from "../fixtures/eis/44-auction.json";

let fixture: Awaited<ReturnType<typeof createTestDb>>;
let scope: ReturnType<Awaited<ReturnType<typeof createTestDb>>["db"]["forOrganization"]>;
beforeAll(async () => {
  fixture = await createTestDb();
  const organizationId = crypto.randomUUID(), userId = crypto.randomUUID();
  await fixture.privilegedDb.insert(organizations).values({ id: organizationId, name: "Review data", timezone: "UTC" });
  await fixture.privilegedDb.insert(users).values({ id: userId });
  await fixture.privilegedDb.insert(organizationMembers).values({ organizationId, userId, role: "specialist" });
  scope = fixture.db.forOrganization(userId, organizationId);
}, 20000);
afterAll(() => fixture?.close());

it("loads only the requested lot and its tasks for notification delivery", async () => {
  const notice = await scope.createNotice({ title: "Manual", source: "manual", law: "44_fz", procedure: "electronic_auction" });
  const a = await scope.createLot({ noticeId: notice.id, title: "A" });
  const b = await scope.createLot({ noticeId: notice.id, title: "Unrelated" });
  const [task] = await fixture.privilegedDb.insert(lotTasks).values([
    { organizationId: a.organizationId, lotId: a.id, key: "review_a", title: "A", phase: "preliminary", anchor: "submission", scheduleState: "awaiting_date" },
    { organizationId: b.organizationId, lotId: b.id, key: "review_b", title: "B", phase: "preliminary", anchor: "submission", scheduleState: "awaiting_date" },
  ]).returning();
  const data = await scope.getDashboardData({ lotId: a.id });
  expect(data.lots.map(r => r.lot.id)).toEqual([a.id]);
  expect(data.tasks.map(t => t.id)).toEqual([task.id]);
  expect((await scope.getDashboardData({ taskId: task.id })).lots.map(r => r.lot.id)).toEqual([a.id]);
  await scope.transitionLot(b.id, { to: "cancelled", occurredAt: new Date() });
  expect((await scope.getDashboardData({ activeOnly: true })).lots.map(r => r.lot.id)).toEqual([a.id]);
  const missing = await scope.getDashboardData({ lotId: crypto.randomUUID() });
  expect(missing.lots).toEqual([]);
  expect(missing.tasks).toEqual([]);
});

it("keeps reviewed source changes in the snapshot context but out of the attention feed", async () => {
  const notice = await scope.createNotice({ title: "Source", source: "eis", sourceReference: auction.notice.registryNumber,
    law: "44_fz", procedure: "electronic_auction" });
  const detectedAt = new Date("2026-12-21T10:00:00Z");
  await scope.applySourceChanges({ noticeId: notice.id, snapshot: auction, detectedAt });
  const next = structuredClone(auction);
  next.id += "-review";
  next.notice.updatedAt = new Date(+new Date(auction.notice.updatedAt) + 3600000).toISOString();
  next.notice.title += " changed";
  next.notice.lots[0].submissionAt = new Date(+new Date(next.notice.lots[0].submissionAt) + 86400000).toISOString();
  const applied = await scope.applySourceChanges({ noticeId: notice.id, snapshot: next, detectedAt: new Date(+detectedAt + 3600000) });
  for (const change of applied.changes) await scope.reviewSourceChange(change.id);
  expect((await scope.getDashboardData()).changes).toEqual([]);
  const data = await scope.getDashboardData({ noticeId: notice.id, snapshotId: applied.snapshotId });
  expect(data.changes.map(c => c.id).sort()).toEqual(applied.changes.map(c => c.id).sort());
  expect(data.changes.every(c => c.reviewState === "reviewed")).toBe(true);
});
