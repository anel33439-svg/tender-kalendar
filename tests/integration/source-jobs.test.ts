import { PgBoss } from "pg-boss";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { organizationMembers, organizations, sourceEvents, sourceSnapshots, users, workerHealth } from "../../db/schema";
import { createFixtureSource } from "../../integrations/eis/fixture-source";
import { registerJobs } from "../../jobs/registry";
import auction from "../fixtures/eis/44-auction.json";
import { createTestDb } from "../helpers/db";

const organizationId = crypto.randomUUID();
const userId = crypto.randomUUID();
const hour = 3600000;
const start = Date.parse("2026-08-17T06:00:00Z");
let testDb: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  testDb = await createTestDb();
  await testDb.privilegedDb.insert(organizations).values({ id: organizationId, name: "Test", timezone: "Europe/Moscow" });
  await testDb.privilegedDb.insert(users).values({ id: userId });
  await testDb.privilegedDb.insert(organizationMembers).values({ organizationId, userId, role: "specialist" });
}, 20000);
afterAll(() => testDb?.close());

async function setup(reference: string, manual = false) {
  const scope = testDb.db.forOrganization(userId, organizationId);
  const notice = await scope.createNotice({ source: "eis", sourceReference: reference,
    law: "44_fz", procedure: "electronic_auction", title: "Test" });
  const snapshot = { ...auction, notice: { ...auction.notice, registryNumber: reference } };
  await scope.applySourceChanges({ snapshot, noticeId: notice.id, detectedAt: new Date(start) });
  const source = createFixtureSource([snapshot]);
  const boss = new PgBoss("postgres://localhost/unused");
  const create = vi.spyOn(boss, "createQueue").mockResolvedValue(undefined);
  const schedule = vi.spyOn(boss, "schedule").mockResolvedValue(undefined);
  const work = vi.spyOn(boss, "work").mockResolvedValue("worker");
  const send = vi.spyOn(boss, "send").mockResolvedValue("job");
  let time = start + 3 * hour;
  await registerJobs(boss, { store: scope.sourceJobs, source: manual ? null : source, now: () => new Date(time) });
  const run = (name: string, data = {}) => {
    const handler = work.mock.calls.find(([queue]) => queue === name)?.at(-1);
    if (typeof handler !== "function") throw new Error("Missing handler");
    return handler([{ data } as never]);
  };
  const sync = () => run("source.sync", { organizationId, noticeId: notice.id, windowStart: time });
  const events = async () => (await testDb.privilegedDb.select().from(sourceEvents)).filter(e => e.noticeId === notice.id);
  return { scope, source, snapshot, notice, create, schedule, work, send, run, sync, events, advance: (ms = 3 * hour) => time += ms };
}

it("schedules one UTC dispatcher and serializes jobs by active source across workers", async () => {
  const { scope, notice, snapshot, create, schedule, send, run } = await setup("101");
  for (const reference of ["102", "103"]) {
    const inactive = await scope.createNotice({ source: "eis", sourceReference: reference,
      law: "44_fz", procedure: "electronic_auction", title: "Inactive" });
    await scope.applySourceChanges({ noticeId: inactive.id, detectedAt: new Date(start),
      snapshot: { ...snapshot, notice: { ...snapshot.notice, registryNumber: reference, cancelled: reference === "102" } } });
    if (reference === "103") {
      const [lot] = (await scope.getSourceState(inactive.id)).lots;
      await scope.transitionLot(lot.id, { to: "cancelled", occurredAt: new Date(start) });
    }
  }
  expect(schedule.mock.calls.filter(([name]) => name === "source.dispatch")).toEqual([
    ["source.dispatch", "0 */3 * * *", {}, expect.objectContaining({ tz: "UTC" })],
  ]);
  expect(create).toHaveBeenCalledWith("source.sync", expect.objectContaining({ policy: "singleton" }));
  await run("source.dispatch");
  expect(send).toHaveBeenCalledExactlyOnceWith("source.sync",
    { organizationId, noticeId: notice.id, windowStart: start + 3 * hour },
    expect.objectContaining({ singletonKey: organizationId + "/" + notice.id, singletonSeconds: 10800 }));
});

it("counts failed cycles once, warns once, and closes the incident on recovery", async () => {
  const { sync, scope, notice, source, advance, events, run, send } = await setup("104");
  vi.spyOn(source, "fetchChanges").mockRejectedValueOnce(Error("secret")).mockRejectedValueOnce(Error("secret"));
  await sync();
  await sync();
  expect(await scope.getSourceState(notice.id)).toMatchObject({ consecutiveFailures: 1, lastErrorCode: "unavailable" });
  expect(await events()).toEqual([]);
  advance();
  await sync();
  await run("source.stale-check");
  expect(await events()).toEqual([expect.objectContaining({ kind: "source.stale", severity: "critical", closedAt: null })]);
  expect(send).toHaveBeenCalledWith("notification.deliver", { organizationId, eventId: (await events())[0].id }, expect.anything());
  advance();
  await sync();
  expect((await events())[0].closedAt).toEqual(new Date(start + 9 * hour));
});

it("warns after six hours even when no checks ran", async () => {
  const { advance, events, run } = await setup("105");
  advance();
  await run("source.stale-check");
  expect(await events()).toEqual([]);
  advance();
  await run("source.stale-check");
  expect(await events()).toHaveLength(1);
});

it("recovers a committed change after queue failure without repeating the provider call or plan update", async () => {
  const { scope, snapshot, notice, source, sync, send, events } = await setup("106");
  await scope.seedProcedureTemplates();
  const [lot] = (await scope.getSourceState(notice.id)).lots;
  for (const to of ["assessment", "awaiting_decision", "participating"] as const)
    await scope.transitionLot(lot.id, { to, occurredAt: new Date(start) });
  const template = (await scope.listProcedureTemplates()).find(t => t.procedure === "electronic_auction")!;
  await scope.generateParticipationPlan(lot.id, template.id, new Date(start));
  const changed = createFixtureSource([{ id: "changed", notice: { ...snapshot.notice, updatedAt: "2026-08-17T08:00:00Z",
    lots: [{ ...snapshot.notice.lots[0], submissionAt: "2026-09-02T08:00:00Z" }] } }]);
  const fetch = vi.spyOn(source, "fetchChanges").mockImplementation(changed.fetchChanges);
  send.mockRejectedValueOnce(Error("private"));
  await expect(sync()).rejects.toThrow("Worker job failed");
  const plan = await scope.getParticipationPlan(lot.id);
  expect(plan?.tasks).toContainEqual(expect.objectContaining({ officialDeadlineAt: new Date("2026-09-02T08:00:00Z") }));
  expect(await events()).toEqual([expect.objectContaining({ kind: "source.changed", queuedAt: null })]);
  await sync();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(await scope.getParticipationPlan(lot.id)).toEqual(plan);
  expect(await scope.listSourceChanges(notice.id)).toHaveLength(1);
  expect((await testDb.privilegedDb.select().from(sourceSnapshots)).filter(s => s.noticeId === notice.id)).toHaveLength(2);
  expect(await events()).toEqual([expect.objectContaining({ queuedAt: expect.any(Date) })]);
});

it("keeps manual mode healthy without dispatching or raising source alerts", async () => {
  const { run, work, schedule, advance, events } = await setup("107", true);
  advance();
  advance();
  expect(work.mock.calls.map(([name]) => name)).toEqual(["source.stale-check"]);
  expect(schedule.mock.calls.map(([name]) => name)).toEqual(["source.stale-check"]);
  await run("source.stale-check");
  expect(await events()).toEqual([]);
  expect(await testDb.privilegedDb.select().from(workerHealth)).toMatchObject([{ lastSeenAt: new Date(start + 9 * hour) }]);
});

it("installs the schedules and throttles duplicate sends with real pg-boss SQL", async () => {
  const client = testDb.privilegedDb.$client;
  const boss = new PgBoss({
    supervise: false, schedule: false,
    db: { async executeSql(sql, args) {
      if (args?.length) return client.query(sql, args);
      return { rows: (await client.exec(sql)).flatMap(result => result.rows) };
    } },
  });
  const errors: unknown[] = [];
  boss.on("error", error => errors.push(error));
  try {
    await boss.start();
    const store = testDb.db.forOrganization(userId, organizationId).sourceJobs;
    await boss.createQueue("source.sync", { policy: "singleton" });
    const options = { singletonSeconds: 10800, singletonKey: organizationId + "/" + crypto.randomUUID() };
    const id = await boss.send("source.sync", {}, options);
    expect(id).toBeTruthy();
    expect(await boss.send("source.sync", {}, options)).toBeNull();
    await registerJobs(boss, { store, source: null });
    expect(await boss.fetch("source.sync")).toMatchObject([{ id }]);
    await registerJobs(boss, { store, source: createFixtureSource([auction]) });
    expect(await boss.getSchedules("source.dispatch")).toMatchObject([{ cron: "0 */3 * * *" }]);
  } finally {
    await boss.stop();
  }
  expect(errors).toEqual([]);
}, 20000);

it("requeues an expired delivery until acknowledged, then leaves the incident open without redelivery", async () => {
  const { run, advance, scope, send, notice } = await setup("108", true);
  const [{ id: eventId }] = await testDb.privilegedDb.insert(sourceEvents).values({
    organizationId, noticeId: notice.id, detectedAt: new Date(start), kind: "source.stale", severity: "critical",
  }).returning();
  const deliveries = () => send.mock.calls.filter(([, data]) => (data as { eventId: string }).eventId === eventId);
  await run("source.stale-check");
  advance(5 * 60000);
  await run("source.stale-check");
  expect(deliveries()).toHaveLength(1);
  advance(5 * 60000);
  await run("source.stale-check");
  expect(deliveries()).toHaveLength(2);
  expect(deliveries()[1]).toEqual(deliveries()[0]);
  const deliveredAt = new Date(start + 3 * hour + 10 * 60000);
  await scope.sourceJobs.acknowledgeDelivery(eventId, deliveredAt);
  advance();
  await scope.sourceJobs.acknowledgeDelivery(eventId, new Date(start + 6 * hour));
  await run("source.stale-check");
  expect(deliveries()).toHaveLength(2);
  expect((await testDb.privilegedDb.select().from(sourceEvents)).find(e => e.id === eventId))
    .toMatchObject({ deliveredAt, closedAt: null });
});
