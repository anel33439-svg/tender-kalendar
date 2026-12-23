import { afterEach, expect, it, vi } from "vitest";
import { createHealthProbe } from "../../lib/health";
afterEach(() => vi.useRealTimers());

it("evaluates heartbeat freshness after loading, including an update made during the request", async () => {
  let clock = Date.parse("2026-12-21T12:00:00Z");
  const probe = createHealthProbe(async () => {
    clock += 20;
    return { lastSeenAt: new Date(clock), sourceFreshness: "fresh" };
  }, () => clock);
  expect((await probe()).status).toBe(200);
  clock += 1000;
  expect((await probe()).status).toBe(200);
});

it("aborts a stalled load within the total budget, caches failure and recovers on retry", async () => {
  vi.useFakeTimers();
  let calls = 0, cancelled = false;
  const probe = createHealthProbe(async signal => {
    calls++;
    if (calls === 1) return await new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => { cancelled = true; reject(new Error("private timeout detail")); }, {once:true});
    });
    return {lastSeenAt:new Date(),sourceFreshness:"fresh"};
  });
  const burst = Promise.all(Array.from({length:100}, () => probe()));
  await vi.advanceTimersByTimeAsync(4000);
  const responses = await burst;
  expect(cancelled).toBe(true);
  expect(calls).toBe(1);
  expect(responses.every(response => response.status === 503)).toBe(true);
  expect(JSON.stringify(responses)).not.toContain("private");
  await probe();
  expect(calls).toBe(1);
  await vi.advanceTimersByTimeAsync(5000);
  expect((await probe()).status).toBe(200);
  expect(calls).toBe(2);
});

it("returns bounded failures without accumulating loads when cancellation is ignored", async () => {
  vi.useFakeTimers();
  let release!: (value:{lastSeenAt:Date;sourceFreshness:"fresh"}) => void;
  const load = vi.fn(() => new Promise<{lastSeenAt:Date;sourceFreshness:"fresh"}>(done => {release=done;}));
  const probe = createHealthProbe(load);
  const first = probe();
  await vi.advanceTimersByTimeAsync(4000);
  expect((await first).status).toBe(503);
  await vi.advanceTimersByTimeAsync(6000);
  expect((await probe()).status).toBe(503);
  expect(load).toHaveBeenCalledTimes(1);
  release({lastSeenAt:new Date(),sourceFreshness:"fresh"});
  await vi.advanceTimersByTimeAsync(0);
  const retry = probe();
  expect(load).toHaveBeenCalledTimes(2);
  release({lastSeenAt:new Date(),sourceFreshness:"fresh"});
  expect((await retry).status).toBe(200);
});

it("coalesces a burst and caches its result for five seconds without extending the TTL on reads", async () => {
  let clock = Date.parse("2026-12-21T12:00:00Z");
  let resolve!: (value: { lastSeenAt: Date; sourceFreshness: "fresh" }) => void;
  const load = vi.fn(() => new Promise<{ lastSeenAt: Date; sourceFreshness: "fresh" }>(done => { resolve = done; }));
  const probe = createHealthProbe(load, () => clock);
  const requests = Array.from({ length: 100 }, () => probe());
  expect(load).toHaveBeenCalledTimes(1);
  resolve({ lastSeenAt: new Date(clock), sourceFreshness: "fresh" });
  expect((await Promise.all(requests)).every(result => result.status === 200)).toBe(true);
  clock += 4999;
  await probe();
  expect(load).toHaveBeenCalledTimes(1);
  clock++;
  const renewed = probe();
  expect(load).toHaveBeenCalledTimes(2);
  resolve({ lastSeenAt: new Date(clock), sourceFreshness: "fresh" });
  await renewed;
});

it("also caches sanitized failures, then retries and recovers", async () => {
  let clock = Date.parse("2026-12-21T12:00:00Z");
  const load = vi.fn().mockRejectedValueOnce(new Error("private database detail"))
    .mockImplementation(async () => ({ lastSeenAt: new Date(clock), sourceFreshness: "not_monitored" as const }));
  const probe = createHealthProbe(load, () => clock);
  const results = await Promise.all(Array.from({ length: 100 }, () => probe()));
  expect(load).toHaveBeenCalledTimes(1);
  expect(results.every(result => result.status === 503)).toBe(true);
  expect(JSON.stringify(results)).not.toContain("private");
  clock += 5000;
  expect((await probe()).status).toBe(200);
  expect(load).toHaveBeenCalledTimes(2);
});
