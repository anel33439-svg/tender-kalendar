import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pilot } from "../../db/pilot";
import { seedPilot } from "../../db/seed";
import { auditLog, yandexDiskConnections } from "../../db/schema";
import { YandexDiskClient } from "../../integrations/yandex-disk/client";
import { createDiskConsent, openDiskConsent } from "../../integrations/yandex-disk/oauth";
import { encryptSecret, decryptSecret } from "../../lib/encryption";
import { createTestDb } from "../helpers/db";

const server = setupServer();
const diskUrl = "https://cloud-api.yandex.net/v1/disk/resources";
const settings = {
  clientId: "disk-client", clientSecret: "disk-secret", key: Buffer.alloc(32, 42).toString("base64"),
  appUrl: "https://tenders.example.test",
};
const actor = { organizationId: pilot.organizationId, userId: pilot.specialistId };
const tokens = { access_token: "old-access-secret", refresh_token: "old-refresh-secret", expires_in: 3600, token_type: "bearer",
  scope: "cloud_api:disk.read cloud_api:disk.write" };
const now = new Date("2026-12-18T09:00:00.000Z");

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe("Disk provider and consent", () => {
  it("uses a random authenticated envelope scoped to recipient and secret kind", () => {
    const ciphertext = encryptSecret(settings.key, "token", "org:id:access");
    expect(ciphertext).not.toEqual(encryptSecret(settings.key, "token", "org:id:access"));
    expect(decryptSecret(settings.key, ciphertext, "org:id:access")).toBe("token");
    expect(() => decryptSecret(settings.key, ciphertext, "org:id:refresh")).toThrow("Invalid secret envelope");
    expect(() => decryptSecret(settings.key, ciphertext + "!", "org:id:access")).toThrow("Invalid secret envelope");
  });

  it("requires matching consent state, user, organization and expiry before opening PKCE data", () => {
    const consent = createDiskConsent(settings, actor, now);
    const url = new URL(consent.authorizationUrl);
    expect(url.searchParams.get("scope")).toBe("cloud_api:disk.read,cloud_api:disk.write");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("redirect_uri")).toBe("https://tenders.example.test/api/integrations/yandex/callback");
    expect(openDiskConsent(settings, actor, consent.cookie, url.searchParams.get("state"), now)).toMatchObject({
      deviceId: url.searchParams.get("device_id"), verifier: expect.any(String),
    });
    expect(() => openDiskConsent(settings, actor, consent.cookie, "unrelated", now)).toThrow();
    expect(() => openDiskConsent(settings, { ...actor, userId: randomUUID() }, consent.cookie, url.searchParams.get("state"), now)).toThrow();
    expect(() => openDiskConsent(settings, actor, consent.cookie, url.searchParams.get("state"), new Date("2026-12-18T09:11:00Z"))).toThrow();
  });

  it("verifies existing folders, bounds paths, and returns metadata and a safe browser link", async () => {
    const requests: string[] = [];
    server.use(http.put(diskUrl, ({ request }) => {
      requests.push(new URL(request.url).searchParams.get("path")!);
      return new HttpResponse(null, { status: 409 });
    }), http.get(diskUrl, ({ request }) => {
      if (request.headers.get("authorization") !== "OAuth old-access-secret") return new HttpResponse(null, { status: 401 });
      const name = new URL(request.url).searchParams.get("path")!;
      const dir = name !== "disk:/file.pdf";
      return HttpResponse.json({ path: name, type: dir ? "dir" : "file", name: dir ? "Папка" : "file.pdf",
        _embedded: { total: 1, items: [{ path: "disk:/Работа/file.pdf", type: "file", name: "file.pdf", resource_id: "opaque-id",
          modified: "2026-12-18T09:00:00Z", file: "https://untrusted.test/?token=secret" }] } });
    }));
    const disk = new YandexDiskClient(tokens.access_token);
    await disk.createFolder("disk:/Работа");
    await expect(disk.createFolder("disk:/file.pdf")).rejects.toMatchObject({ code: "path_conflict" });
    await expect(disk.metadata("disk:/Работа/../outside")).rejects.toMatchObject({ code: "invalid_input" });
    const result = await disk.list("disk:/Работа");
    expect(result.items).toEqual([{
      path: "disk:/Работа/file.pdf", type: "file", name: "file.pdf", resourceId: "opaque-id", modified: "2026-12-18T09:00:00Z",
    }]);
    expect(disk.getOpenUrl("disk:/Работа")).toBe("https://disk.yandex.ru/client/disk/%D0%A0%D0%B0%D0%B1%D0%BE%D1%82%D0%B0");
    expect(requests).toEqual(["disk:/Работа", "disk:/file.pdf"]);
  });

  it("creates the per-lot hierarchy idempotently without publishing, moving, or downloading a resource", async () => {
    const folders = new Set(["disk:/Работа"]);
    const requestPath = (request: Request) => new URL(request.url).searchParams.get("path")!;
    server.use(http.put(diskUrl, ({ request }) => {
      const path = requestPath(request);
      if (folders.has(path)) return new HttpResponse(null, { status: 409 });
      if (!folders.has(path.slice(0, path.lastIndexOf("/")))) return new HttpResponse(null, { status: 404 });
      folders.add(path);
      return new HttpResponse(null, { status: 201 });
    }), http.get(diskUrl, ({ request }) => {
      const path = requestPath(request);
      return folders.has(path) ? HttpResponse.json({ path, type: "dir", name: path.split("/").at(-1) })
        : new HttpResponse(null, { status: 404 });
    }));
    const disk = new YandexDiskClient(tokens.access_token);
    const first = await disk.createTenderFolderStructure("registry", "2", "disk:/Работа");
    await expect(disk.createTenderFolderStructure("registry", "2", "disk:/Работа")).resolves.toEqual(first);
    expect(folders.size).toBe(10);
    expect(folders).toContain("disk:/Работа/Тендеры/registry/2/Готово к подаче");
  });
});

describe("organization Disk connection", () => {
  let testDb: Awaited<ReturnType<typeof createTestDb>>;
  let scope: ReturnType<Awaited<ReturnType<typeof createTestDb>>["db"]["forOrganization"]>;
  beforeEach(async () => {
    testDb = await createTestDb();
    await seedPilot(testDb.privilegedDb, { ORGANIZATION_TIMEZONE: "Europe/Moscow" });
    scope = testDb.db.forOrganization(actor.userId, actor.organizationId);
  });
  afterEach(async () => { await testDb.close(); });

  function mockToken(grant: typeof tokens = tokens) {
    server.use(http.post("https://oauth.yandex.com/token", async ({ request }) => {
      const params = await request.formData();
      if (params.get("grant_type") === "authorization_code" && params.get("code") === "provider-code" &&
          params.get("code_verifier") === "test-verifier" && params.get("device_id") === "test-device-id") {
        return HttpResponse.json(grant);
      }
      if (params.get("grant_type") === "refresh_token" && params.get("refresh_token") === tokens.refresh_token) {
        return HttpResponse.json({ ...tokens, access_token: "new-access-secret", refresh_token: "new-refresh-secret" });
      }
      return HttpResponse.json({ error: "invalid_grant" }, { status: 400 });
    }));
  }

  it("stores the tokens only as ciphertext and rotates both on refresh before listing", async () => {
    mockToken();
    const disk = scope.yandexDisk(settings);
    await disk.connect("provider-code", { deviceId: "test-device-id", verifier: "test-verifier" }, now);
    const [before] = await testDb.privilegedDb.select().from(yandexDiskConnections);
    expect(JSON.stringify(before)).not.toContain("old-access-secret");
    expect(JSON.stringify(before)).not.toContain("old-refresh-secret");
    expect(JSON.stringify(await disk.status())).not.toContain(before.accessCiphertext);
    server.use(http.get(diskUrl, ({ request }) => request.headers.get("authorization") === "OAuth new-access-secret"
      ? HttpResponse.json({ path: "disk:/", type: "dir", name: "Диск", _embedded: { total: 0, items: [] } })
      : new HttpResponse(null, { status: 401 })));
    await expect(disk.list("disk:/", 0, new Date("2026-12-18T10:05:00Z"))).resolves.toMatchObject({ items: [] });
    const [after] = await testDb.privilegedDb.select().from(yandexDiskConnections);
    expect(after.accessCiphertext).not.toBe(before.accessCiphertext);
    expect(after.refreshCiphertext).not.toBe(before.refreshCiphertext);
    expect(JSON.stringify(after)).not.toContain("new-refresh-secret");
  });

  it("rejects an overprivileged consent and checks membership before requests", async () => {
    mockToken({ ...tokens, scope: `${tokens.scope} login:email` });
    server.use(http.post("https://oauth.yandex.com/revoke_token", () => HttpResponse.json({ status: "ok" })));
    const deny = testDb.db.forOrganization(actor.userId, randomUUID()).yandexDisk(settings);
    await expect(deny.connect("provider-code", { deviceId: "test-device-id", verifier: "test-verifier" }, now)).rejects.toThrow("Organization access denied");
    await expect(scope.yandexDisk(settings).connect("provider-code", { deviceId: "test-device-id", verifier: "test-verifier" }, now))
      .rejects.toMatchObject({ code: "permission_mismatch" });
    await expect(testDb.privilegedDb.select().from(yandexDiskConnections)).resolves.toEqual([]);
  });

  it.each(["connect", "refresh"])("blocks an unexpected %s grant until revocation succeeds", async (phase) => {
    const disk = scope.yandexDisk(settings);
    const connect = () => disk.connect("provider-code", { deviceId: "test-device-id", verifier: "test-verifier" }, now);
    if (phase === "refresh") {
      mockToken();
      await connect();
    }
    const grant = { ...tokens, scope: tokens.scope + " login:email", access_token: "unexpected-access", refresh_token: "unexpected-refresh" };
    server.use(http.post("https://oauth.yandex.com/token", () => HttpResponse.json(grant)),
      http.post("https://oauth.yandex.com/revoke_token", () => HttpResponse.error()),
      http.get(diskUrl, () => new HttpResponse(null, { status: 403 })));
    await expect(phase === "connect" ? connect() : disk.list("disk:/", 0, new Date(now.getTime() + 3600000)))
      .rejects.toMatchObject({ code: "revoke_pending" });
    await expect(disk.status()).resolves.toMatchObject({ disconnectPending: true });
    const [row] = await testDb.privilegedDb.select().from(yandexDiskConnections);
    expect(JSON.stringify(row)).not.toContain("unexpected-");
    expect(decryptSecret(settings.key, row.refreshCiphertext, `yandex-disk:${actor.organizationId}:${row.id}:refresh`)).toBe(grant.refresh_token);
    await expect(disk.list("disk:/", 0, now)).rejects.toMatchObject({ code: "revoke_pending" });
    server.use(http.post("https://oauth.yandex.com/revoke_token", async ({ request }) =>
      (await request.formData()).get("access_token") === grant.access_token
        ? HttpResponse.json({ status: "ok" }) : HttpResponse.error()));
    await disk.disconnect();
    expect(await disk.status()).toBeNull();
  });

  it("allows navigation into directories but rejects directory document references", async () => {
    mockToken();
    const disk = scope.yandexDisk(settings);
    await disk.connect("provider-code", { deviceId: "test-device-id", verifier: "test-verifier" }, now);
    server.use(http.get(diskUrl, () => HttpResponse.json({
      path: "disk:/folder", type: "dir", name: "folder", _embedded: { total: 0, items: [] },
    })));
    await expect(disk.list("disk:/folder", 0, now)).resolves.toMatchObject({ items: [] });
    await expect(disk.reference("disk:/folder", now)).rejects.toMatchObject({ code: "invalid_input" });
  });

  it.each(["success", "already-invalid"])("removes ciphertext after confirmed revocation (%s)", async (result) => {
    mockToken();
    const disk = scope.yandexDisk(settings);
    await disk.connect("provider-code", { deviceId: "test-device-id", verifier: "test-verifier" }, now);
    server.use(http.post("https://oauth.yandex.com/revoke_token", async ({ request }) => {
      const params = await request.formData();
      if (!request.headers.get("authorization")?.startsWith("Basic ") || params.get("access_token") !== "old-access-secret") {
        return new HttpResponse(null, { status: 400 });
      }
      return HttpResponse.json({ status: "ok" });
    }));
    if (result === "already-invalid") {
      // The documented already-invalid response has the same representation.
      await testDb.privilegedDb.update(yandexDiskConnections).set({ expiresAt: new Date(now.getTime() - 1000) });
    }
    await disk.disconnect();
    expect(await disk.status()).toBeNull();
    expect(await testDb.privilegedDb.select().from(yandexDiskConnections)).toEqual([]);
    expect(await testDb.privilegedDb.select().from(auditLog).where(eq(auditLog.action, "disk.disconnect"))).toHaveLength(1);
  });

  it("preserves a retry state and blocks browsing when revocation cannot be confirmed", async () => {
    mockToken();
    const disk = scope.yandexDisk(settings);
    await disk.connect("provider-code", { deviceId: "test-device-id", verifier: "test-verifier" }, now);
    server.use(http.post("https://oauth.yandex.com/revoke_token", () => HttpResponse.error()));
    await expect(disk.disconnect()).rejects.toMatchObject({ code: "revoke_pending" });
    await expect(disk.status()).resolves.toMatchObject({ disconnectPending: true });
    await expect(disk.list("disk:/", 0, now)).rejects.toMatchObject({ code: "revoke_pending" });
  });
});
