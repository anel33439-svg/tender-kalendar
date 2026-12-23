import { expect, it, vi } from "vitest";

const { load } = vi.hoisted(() => ({ load: vi.fn(async () => ({
  lastSeenAt: new Date(), sourceFreshness: "not_monitored" as const,
})) }));
vi.mock("../../lib/application-health", () => ({
  loadApplicationHealth: load,
}));
import { GET } from "../../app/api/health/route";

it("limits database work across concurrent public HTTP requests while keeping no-store responses", async () => {
  const responses = await Promise.all(Array.from({ length: 100 }, () => GET()));
  expect(load).toHaveBeenCalledTimes(1);
  expect(responses.every(response => response.status === 200 && response.headers.get("cache-control") === "no-store")).toBe(true);
});
