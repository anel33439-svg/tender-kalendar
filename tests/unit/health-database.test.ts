import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  connect:vi.fn(), release:vi.fn(), health:vi.fn(), end:vi.fn(), options:vi.fn(),
}));
vi.mock("pg", () => ({Pool:class {
  constructor(options:unknown) {mocks.options(options);}
  connect = mocks.connect;
  end = mocks.end;
  on() {}
}}));
vi.mock("drizzle-orm/node-postgres", () => ({drizzle:vi.fn(() => ({}))}));
vi.mock("../../db/client", () => ({createTenantBoundary:() => ({
  forOrganization:() => ({sourceJobs:{health:mocks.health}}),
})}));
import { createHealthDatabase } from "../../db/health";
const actor = {userId:crypto.randomUUID(),organizationId:crypto.randomUUID()};
beforeEach(() => {
  vi.resetAllMocks();
  mocks.connect.mockResolvedValue({release:mocks.release});
  mocks.health.mockResolvedValue({lastSeenAt:new Date(),sourceFreshness:"fresh"});
});

it("bounds the dedicated pool and SQL from connection startup, then releases a successful read", async () => {
  const db = createHealthDatabase("postgresql://qa@localhost/synthetic",actor);
  expect(mocks.options).toHaveBeenCalledWith(expect.objectContaining({
    max:1,connectionTimeoutMillis:1000,statement_timeout:2000,
  }));
  await db.load(new AbortController().signal);
  expect(mocks.release).toHaveBeenCalledExactlyOnceWith();
  await db.close();
  expect(mocks.end).toHaveBeenCalledOnce();
});

it("destroys a busy connection on cancellation and never releases it twice", async () => {
  let entered!: () => void;
  const started = new Promise<void>(resolve => {entered=resolve;});
  mocks.health.mockImplementationOnce(() => new Promise((_, reject) => {
    mocks.release.mockImplementationOnce(() => reject(new Error("connection closed")));
    entered();
  }));
  const db = createHealthDatabase("postgresql://qa@localhost/synthetic",actor);
  const controller = new AbortController();
  const pending = db.load(controller.signal);
  await started;
  controller.abort();
  await expect(pending).rejects.toThrow("connection closed");
  expect(mocks.release).toHaveBeenCalledExactlyOnceWith(true);
});

it("discards a connection acquired after cancellation without starting membership or health reads", async () => {
  let acquired!: (value:{release:typeof mocks.release}) => void;
  mocks.connect.mockImplementationOnce(() => new Promise(resolve => {acquired=resolve;}));
  const db = createHealthDatabase("postgresql://qa@localhost/synthetic",actor);
  const controller = new AbortController();
  const pending = db.load(controller.signal);
  controller.abort();
  acquired({release:mocks.release});
  await expect(pending).rejects.toThrow();
  expect(mocks.health).not.toHaveBeenCalled();
  expect(mocks.release).toHaveBeenCalledExactlyOnceWith(true);
});

it("does not acquire a connection for a pre-cancelled probe", async () => {
  const db = createHealthDatabase("postgresql://qa@localhost/synthetic",actor);
  const controller = new AbortController();
  controller.abort();
  await expect(db.load(controller.signal)).rejects.toThrow();
  expect(mocks.connect).not.toHaveBeenCalled();
});
