import { expect, it } from "vitest";
import { healthResponse } from "../../lib/health";
const now = new Date("2026-12-19T12:00:00Z");
it("distinguishes fresh, missing, stale and future worker heartbeats", async () => {
  for (const [lastSeenAt, status] of [[now, "ok"], [null, "missing"], [new Date(+now - 600001), "stale"], [new Date(+now + 1), "stale"]] as const) {
    const response = await healthResponse(async () => ({lastSeenAt, sourceFreshness: "stale"}), now);
    expect(response.body.worker).toBe(status);
    expect(response.status).toBe(status === "ok" ? 200 : 503);
    expect(response.body.source).toEqual({ decision: "NO-GO", mode: "manual", freshness: "stale" });
  }
});
it("returns fixed failure statuses without leaking database errors", async () => {
  const response = await healthResponse(async () => { throw new Error("postgres://secret"); }, now);
  expect(response.status).toBe(503);
  expect(response.body.database).toBe("unavailable");
  expect(JSON.stringify(response)).not.toContain("secret");
});
it("still rejects a heartbeat genuinely ahead of the completion clock", async () => {
  const response = await healthResponse(async () => ({
    lastSeenAt:new Date(+now+1),sourceFreshness:"fresh",
  }), () => now);
  expect(response.status).toBe(503);
  expect(response.body.worker).toBe("stale");
});
