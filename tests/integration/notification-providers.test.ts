import { PgBoss } from "pg-boss";
import { eq } from "drizzle-orm";
import { registerJobs } from "../../jobs/registry";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { auditLog, notificationDeliveries, organizationMembers, organizations, users, tenderNotices, tenderLots,
  lotTasks, sourceEvents } from "../../db/schema";
import { telegramProvider } from "../../integrations/telegram/provider";
import { maxProvider } from "../../integrations/max/provider";
import { createNotifications } from "../../jobs/notifications";
import { DeliveryError } from "../../domain/notifications/provider";
import { createTestDb } from "../helpers/db";

const organizationId = crypto.randomUUID();
const userId = crypto.randomUUID();
const noticeId = crypto.randomUUID();
const lotId = crypto.randomUUID();
const now = new Date("2026-01-01T10:00Z");
let fixture: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  fixture = await createTestDb();
  const db = fixture.privilegedDb;
  await db.insert(organizations).values({ id: organizationId, name: "Test", timezone: "Europe/Moscow" });
  await db.insert(users).values({ id: userId });
  await db.insert(organizationMembers).values({ organizationId, userId, role: "specialist" });
  await db.insert(tenderNotices).values({ organizationId, id: noticeId, title: "Test", source: "manual",
    law: "44_fz", procedure: "electronic_auction" });
  await db.insert(tenderLots).values({ organizationId, noticeId, id: lotId, title: "Lot" });
  await db.insert(lotTasks).values({ organizationId, lotId, key: "task", title: "Task", phase: "preliminary",
    anchor: "submission", scheduleState: "normal", plannedStartAt: now });
}, 20000);
afterAll(() => fixture?.close());

it("handles a stale sender finishing after a replacement claim without a TypeError", async () => {
  const scope = fixture.db.forOrganization(userId, organizationId);
  const [event] = await fixture.privilegedDb.insert(sourceEvents).values({ organizationId, noticeId,
    kind: "source.stale", severity: "critical", detectedAt: now }).returning();
  let release!: (value: { externalId: string }) => void;
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const pending = new Promise<{ externalId: string }>(resolve => { release = resolve; });
  const send = vi.fn().mockImplementationOnce(() => { entered(); return pending; })
    .mockResolvedValue({ externalId: "replacement" });
  const worker = createNotifications(scope, "https://example.org", { telegram: { send } });
  const first = worker.deliver(event.id, now);
  const observed = first.then(() => null, error => error);
  await started;
  await worker.deliver(event.id, new Date(+now + 60000));
  release({ externalId: "stale" });
  const failure = await observed;
  expect(failure).not.toBeInstanceOf(TypeError);
  expect(failure === null || failure.message === "Retry delivery").toBe(true);
  expect((await scope.notifications.history()).find(row => row.eventId === event.id))
    .toMatchObject({ status: "sent", attempts: 2, externalId: "replacement" });
  await fixture.privilegedDb.delete(notificationDeliveries).where(eq(notificationDeliveries.eventId, event.id));
  await fixture.privilegedDb.delete(sourceEvents).where(eq(sourceEvents.id, event.id));
});

it("sends once for replayed manual reminders and rechecks moved, completed and cancelled work", async () => {
  const send = vi.fn().mockResolvedValue({ externalId: "one" });
  const jobs = createNotifications(fixture.db.forOrganization(userId, organizationId), "https://example.org", { telegram: { send } });
  const [eventId] = await jobs.reminders(now);
  expect(eventId).toBeTruthy();
  const boss = new PgBoss("postgres://localhost/unused");
  vi.spyOn(boss, "createQueue").mockResolvedValue(undefined);
  vi.spyOn(boss, "schedule").mockResolvedValue(undefined);
  const work = vi.spyOn(boss, "work").mockResolvedValue("worker");
  const enqueue = vi.spyOn(boss, "send").mockResolvedValue("job");
  await registerJobs(boss, { store: fixture.db.forOrganization(userId, organizationId).sourceJobs,
    now: () => now, source: null, notifications: jobs });
  const run = (queue: string, data: unknown) => {
    const handler = work.mock.calls.find(([name]) => name === queue)?.at(-1);
    if (typeof handler !== "function") throw new Error("Missing handler");
    return handler([{ data } as never]);
  };
  await run("source.stale-check", {});
  const payload = enqueue.mock.calls[0][1];
  expect(payload).toEqual({ organizationId, eventId });
  await run("notification.deliver", payload);
  await run("notification.deliver", payload);
  expect(send).toHaveBeenCalledTimes(1);
  const db = fixture.privilegedDb;
  expect(await db.select().from(notificationDeliveries)).toMatchObject([{ externalId: "one", recipientId: userId }]);
  await db.update(lotTasks).set({ plannedStartAt: new Date(+now - 1000) });
  const [next] = await jobs.reminders(now);
  expect(next).toBeTruthy();
  expect(next).not.toEqual(eventId);
  await db.update(lotTasks).set({ manualDeadlineAt: new Date(+now + 2 * 86400000) });
  await jobs.deliver(next, now);
  expect(await jobs.reminders(now)).toEqual([]);
  await db.update(lotTasks).set({ manualDeadlineAt: null });
  await db.update(lotTasks).set({ plannedStartAt: new Date(+now + 1000) });
  await jobs.deliver(next, now);
  await db.update(lotTasks).set({ plannedStartAt: new Date(+now - 1000), status: "done" });
  await jobs.deliver(next, now);
  await db.update(lotTasks).set({ status: "not_started" });
  await db.update(tenderLots).set({ status: "cancelled" });
  await jobs.deliver(next, now);
  expect(send).toHaveBeenCalledTimes(1);
});

it("acknowledges only after both channels succeed and logs terminal failure without details", async () => {
  const db = fixture.privilegedDb;
  const scope = fixture.db.forOrganization(userId, organizationId);
  const telegram = { send: vi.fn().mockResolvedValue({ externalId: "tg" }) };
  const max = { send: vi.fn().mockRejectedValueOnce(new DeliveryError("transient")).mockResolvedValue({ externalId: "mx" }) };
  const jobs = createNotifications(scope, "https://example.org", { telegram, max });
  const insert = async () => (await db.insert(sourceEvents).values({ organizationId, noticeId, kind: "source.changed",
    severity: "warning", detectedAt: now }).returning())[0].id;
  const id = await insert();
  await createNotifications(scope, "https://example.org", {}).deliver(id, now);
  expect((await db.select().from(sourceEvents))[0].deliveredAt).toBeNull();
  await expect(jobs.deliver(id, now)).rejects.toThrow("Retry");
  expect((await db.select().from(sourceEvents))[0].deliveredAt).toBeNull();
  await jobs.deliver(id, new Date(+now + 60000));
  await jobs.deliver(id, new Date(+now + 120000));
  expect(telegram.send).toHaveBeenCalledTimes(1);
  expect(max.send).toHaveBeenCalledTimes(2);
  expect((await db.select().from(sourceEvents))[0].deliveredAt).toBeTruthy();
  const bad = await insert();
  max.send.mockRejectedValue(new DeliveryError("rejected"));
  await jobs.deliver(bad, now);
  await jobs.deliver(bad, new Date(+now + 120000));
  expect(max.send).toHaveBeenCalledTimes(3);
  expect(await db.select().from(notificationDeliveries)).toContainEqual(expect.objectContaining({
    eventId: bad, error: "rejected", status: "failed",
  }));
  const closed = await insert();
  await db.update(sourceEvents).set({ closedAt: now });
  await jobs.deliver(closed, now);
  expect(max.send).toHaveBeenCalledTimes(3);
});

it("ends an expired fourth claim with uncertain delivery instead of sending a fifth time", async () => {
  const store = fixture.db.forOrganization(userId, organizationId).notifications;
  const claim = (ms: number) => store.queueNotification({ eventId: "crash", now: new Date(+now + ms), channel: "max" });
  for (let index = 0; index < 4; index++) {
    expect(await claim(index * 60000)).toMatchObject({ attempts: index + 1, status: "sending" });
  }
  expect(await claim(239999)).toMatchObject({ status: "retry" });
  expect(await claim(240000)).toMatchObject({ status: "failed", attempts: 4, error: "uncertain" });
  expect(await claim(300000)).toMatchObject({ status: "failed", attempts: 4, error: "uncertain" });
});

it("checks terminal delivery state only for the requested events", async () => {
  const store = fixture.db.forOrganization(userId, organizationId).notifications;
  const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  for (const eventId of ids) await store.queueNotification({ eventId, channel: "max", now });
  await store.finish({ eventId: ids[0], channel: "max", now }, 1, "receipt", null);
  await store.finish({ eventId: ids[1], channel: "max", now }, 1, null, "rejected");
  expect(await store.finished([ids[0], ids[2]])).toEqual([{ eventId: ids[0], channel: "max" }]);
  expect(await store.finished([])).toEqual([]);
  for (const eventId of ids) await fixture.privilegedDb.delete(notificationDeliveries).where(eq(notificationDeliveries.eventId, eventId));
});

it("uses bound specialist chats, plain messages and safe errors", async () => {
  const request = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, result: { message_id: 123 } }))
    .mockResolvedValueOnce(Response.json({ message: { body: { mid: "mid.123" } } }))
    .mockResolvedValueOnce(new Response("secret", { status: 429 })).mockRejectedValue(new Error("secret"));
  const tg = telegramProvider("token", "123", request);
  const mx = maxProvider("token", "456", request);
  const input = { text: "test" };
  expect(await tg.send(input)).toEqual({ externalId: "123" });
  expect(await mx.send(input)).toEqual({ externalId: "mid.123" });
  expect(request.mock.calls[0][0]).toBe("https://api.telegram.org/bottoken/sendMessage");
  expect(JSON.parse(request.mock.calls[0][1].body)).toMatchObject({ chat_id: "123", text: "test" });
  expect(request.mock.calls[1][0]).toBe("https://platform-api2.max.ru/messages?chat_id=456");
  expect(request.mock.calls[1][1].headers.Authorization).toBe("token");
  expect(request.mock.calls[1][1].signal).toBeInstanceOf(AbortSignal);
  await expect(tg.send(input)).rejects.toMatchObject({ code: "transient" });
  await expect(mx.send(input)).rejects.toMatchObject({ message: "uncertain" });
});

it("honors changed warning windows and disabled channels even for a queued event", async () => {
  const scope = fixture.db.forOrganization(userId, organizationId);
  const db = fixture.privilegedDb;
  const send = vi.fn().mockResolvedValue({externalId:"fake"});
  const worker = createNotifications(scope, "https://example.org", { telegram: {send} });
  await db.update(tenderLots).set({status:"awaiting_decision", manualSubmissionAt:new Date(+now + 9 * 86400000)});
  await db.update(lotTasks).set({status:"not_started", plannedStartAt:null, manualDeadlineAt:new Date(+now + 2 * 86400000)});
  expect(await worker.reminders(now)).toHaveLength(0);
  const settings = {timezone:"UTC", approachingHours:48, directorDays:9, telegram:true, max:false, monitoring:false};
  await scope.metrics.configure(settings);
  const ids = await worker.reminders(now);
  expect(ids).toHaveLength(2);
  await scope.metrics.configure({...settings, telegram:false});
  await worker.deliver(ids[0], now);
  expect(send).not.toHaveBeenCalled();
  expect(await worker.reminders(now)).toEqual([]);
  await expect(scope.metrics.configure({...settings, approachingHours:0})).rejects.toThrow();
  await expect(fixture.db.forOrganization(crypto.randomUUID(), organizationId).metrics.configure(settings)).rejects.toThrow();
  expect((await db.select().from(auditLog)).map(r => r.action)).toEqual(["settings.update","settings.update"]);
});
