import { eq } from "drizzle-orm";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import NextAuth from "next-auth";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { OrganizationScopeError } from "../../db/client";
import { organizationMembers, users } from "../../db/schema";
import { seedPilot } from "../../db/seed";
import { createSpecialistAuthConfig, safeReturnPath } from "../../lib/auth-config";
import { createTestDb } from "../helpers/db";

const origin = "https://calendar.example";
const pilotUserId = "c890483e-3c62-4609-a812-2a5d447360b5";
const pilotOrganizationId = "748b8b4b-4e7b-4ae2-a232-cd5623fcea66";
const invitation = { PILOT_SPECIALIST_YANDEX_ID: "55331177", PILOT_SPECIALIST_EMAIL: "tenders@company.example" };
const providerFixture = {
  id: "55331177",
  login: "test-specialist",
  client_id: "test-yandex-client",
  psuid: "test-app-subject",
  default_email: "  TENDERS@COMPANY.EXAMPLE ",
  emails: ["tenders@company.example"],
  display_name: "Тендерный специалист",
};
let provider = providerFixture;

const oauth = setupServer(
  http.post("https://oauth.yandex.ru/token", () => HttpResponse.json({
    access_token: "provider-access-token",
    token_type: "bearer",
    expires_in: 3600,
    refresh_token: "provider-refresh-token",
  })),
  http.get("https://login.yandex.ru/info", ({ request }) => {
    if (request.headers.get("authorization") !== "OAuth provider-access-token") {
      return new HttpResponse(null, { status: 401 });
    }
    return HttpResponse.json(provider);
  }),
);

const createHandlers = (db: Awaited<ReturnType<typeof createTestDb>>["db"]) =>
  NextAuth(createSpecialistAuthConfig({
    APP_URL: origin,
    AUTH_SECRET: "test-only-auth-secret-at-least-32-bytes-long",
    YANDEX_CLIENT_ID: "test-yandex-client",
    YANDEX_CLIENT_SECRET: "test-yandex-secret",
  }, db)).handlers;

const cookieValues = (response: Response) => response.headers.getSetCookie().map((value) => value.split(";", 1)[0]);
function cookieHeader(...responses: Response[]) {
  const latest = new Map<string, string>();
  for (const cookie of responses.flatMap(cookieValues)) {
    latest.set(cookie.slice(0, cookie.indexOf("=")), cookie);
  }
  return [...latest.values()].join("; ");
}
const request = (route: string, init?: ConstructorParameters<typeof NextRequest>[1]) =>
  new NextRequest(new URL(route, origin), init);

async function beginLogin(handlers: ReturnType<typeof createHandlers>, callbackUrl = "/dashboard?filter=active") {
  const csrf = await handlers.GET(request("/api/auth/csrf"));
  const { csrfToken } = await csrf.json();
  const response = await handlers.POST(request("/api/auth/signin/yandex", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      cookie: cookieValues(csrf).join("; "),
    },
    body: new URLSearchParams({ callbackUrl, csrfToken }),
  }));
  const authorize = new URL(response.headers.get("location")!);
  expect(authorize.href).toMatch(/^https:\/\/oauth\.yandex\.ru\/authorize\?/);
  return { authorize, cookies: cookieHeader(csrf, response) };
}

async function completeLogin(handlers: ReturnType<typeof createHandlers>, callbackUrl?: string) {
  const { authorize, cookies } = await beginLogin(handlers, callbackUrl);
  const params = new URLSearchParams({ code: "synthetic-yandex-code", state: authorize.searchParams.get("state")! });
  return handlers.GET(request(`/api/auth/callback/yandex?${params}`, { headers: { cookie: cookies } }));
}

function getSessionCookie(response: Response) {
  return response.headers.getSetCookie().find((value) => value.startsWith("__Secure-authjs.session-token="));
}

describe("single-specialist OAuth", () => {
  let testDb: Awaited<ReturnType<typeof createTestDb>>;
  let handlers: ReturnType<typeof createHandlers>;

  beforeAll(async () => {
    vi.stubEnv("NODE_ENV", "production");
    oauth.listen();
    testDb = await createTestDb();
    await seedPilot(testDb.privilegedDb, { ORGANIZATION_TIMEZONE: "Europe/Moscow", ...invitation });
    handlers = createHandlers(testDb.db);
  });
  beforeEach(async () => {
    provider = providerFixture;
    await testDb.privilegedDb.update(users).set({ active: true }).where(eq(users.id, pilotUserId));
    await testDb.privilegedDb.insert(organizationMembers).values({
      userId: pilotUserId, organizationId: pilotOrganizationId, role: "specialist",
    }).onConflictDoNothing();
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    oauth.close();
    await testDb?.close();
  });

  it("keeps only the minimal identity columns in PostgreSQL", async () => {
    const columns = await testDb.privilegedDb.select().from(users);
    expect(columns).toEqual([{
      id: pilotUserId,
      active: true,
      workingEmail: invitation.PILOT_SPECIALIST_EMAIL,
      displayName: null,
      yandexSubject: invitation.PILOT_SPECIALIST_YANDEX_ID,
    }]);
  });

  it("requests the minimal Yandex permissions with state and PKCE", async () => {
    const { authorize } = await beginLogin(handlers);
    expect(authorize.searchParams.get("scope")?.split(" ").sort()).toEqual(["login:email", "login:info"]);
    expect(authorize.searchParams.get("state")).toBeTruthy();
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorize.searchParams.get("redirect_uri")).toBe(`${origin}/api/auth/callback/yandex`);
  });

  it("signs the existing specialist in with a secure cookie and a minimal session", async () => {
    const response = await completeLogin(handlers);
    expect(response.headers.get("location")).toBe(`${origin}/dashboard?filter=active`);
    const cookie = getSessionCookie(response);
    expect(cookie).toMatch(/; Secure/i);
    expect(cookie).toMatch(/; HttpOnly/i);
    expect(cookie).toMatch(/; SameSite=Lax/i);
    const session = await handlers.GET(request("/api/auth/session", {
      headers: { cookie: cookie!.split(";", 1)[0] },
    }));
    expect(await session.json()).toEqual({ userId: pilotUserId, organizationId: pilotOrganizationId });
    const [specialist] = await testDb.privilegedDb.select().from(users);
    expect(specialist.displayName).toBe("Тендерный специалист");
  });

  it.each(["//outside.example", `${origin}//outside.example`])("substitutes the dashboard for %s", async (target) => {
    const response = await completeLogin(handlers, target);
    expect(response.headers.get("location")).toBe(`${origin}/dashboard`);
  });

  it("keeps a same-origin path with doubled slashes from becoming a cross-origin target", () => {
    expect(safeReturnPath(`${origin}//outside.example`, origin)).toBe("/dashboard");
  });

  it("denies an unknown subject even when it shares the invitation email", async () => {
    provider = { ...providerFixture, id: "55331178" };
    const response = await completeLogin(handlers);
    expect(new URL(response.headers.get("location")!).searchParams.get("error")).toBe("AccessDenied");
    expect(getSessionCookie(response)).toBeUndefined();
    const [specialist] = await testDb.privilegedDb.select().from(users);
    expect(specialist.yandexSubject).toBe(invitation.PILOT_SPECIALIST_YANDEX_ID);
  });

  it("cannot be re-invited as a different Yandex account through a seed rerun", async () => {
    await seedPilot(testDb.privilegedDb, {
      ORGANIZATION_TIMEZONE: "Europe/Moscow", ...invitation, PILOT_SPECIALIST_YANDEX_ID: "55331178",
    });
    const [specialist] = await testDb.privilegedDb.select().from(users);
    expect(specialist.yandexSubject).toBe(invitation.PILOT_SPECIALIST_YANDEX_ID);
  });

  it("rejects a subject with a different email", async () => {
    provider = { ...providerFixture, default_email: "other@company.example" };
    const response = await completeLogin(handlers);
    expect(getSessionCookie(response)).toBeUndefined();
    expect(new URL(response.headers.get("location")!).searchParams.get("error")).toBe("AccessDenied");
  });

  it("invalidates a session after the account is disabled", async () => {
    const cookie = getSessionCookie(await completeLogin(handlers))!.split(";", 1)[0];
    await testDb.privilegedDb.update(users).set({ active: false }).where(eq(users.id, pilotUserId));
    await expect(testDb.db.requireOrganizationScope(pilotUserId, pilotOrganizationId)).rejects.toBeInstanceOf(
      OrganizationScopeError,
    );
    const session = await handlers.GET(request("/api/auth/session", { headers: { cookie } }));
    expect(await session.json()).toBeNull();
    expect(getSessionCookie(await completeLogin(handlers))).toBeUndefined();
  });

  it("invalidates a session after membership is removed", async () => {
    const cookie = getSessionCookie(await completeLogin(handlers))!.split(";", 1)[0];
    await testDb.privilegedDb.delete(organizationMembers).where(eq(organizationMembers.userId, pilotUserId));
    const session = await handlers.GET(request("/api/auth/session", { headers: { cookie } }));
    expect(await session.json()).toBeNull();
  });

  it.each(["membership", "account"] as const)(
    "keeps issued sessions and new sign-ins denied after seeding a revoked pilot (%s removal)",
    async (removal) => {
      const isolated = await createTestDb();
      const pilotEnv = { ORGANIZATION_TIMEZONE: "Europe/Moscow", ...invitation };
      try {
        await seedPilot(isolated.privilegedDb, pilotEnv);
        const isolatedHandlers = createHandlers(isolated.db);
        const cookie = getSessionCookie(await completeLogin(isolatedHandlers))!.split(";", 1)[0];
        if (removal === "membership") {
          await isolated.privilegedDb.delete(organizationMembers).where(eq(organizationMembers.userId, pilotUserId));
        } else {
          await isolated.privilegedDb.delete(users).where(eq(users.id, pilotUserId));
        }
        await seedPilot(isolated.privilegedDb, pilotEnv);

        const session = await isolatedHandlers.GET(request("/api/auth/session", { headers: { cookie } }));
        expect.soft(await session.json()).toBeNull();

        const freshLogin = await completeLogin(isolatedHandlers);
        expect.soft(Boolean(getSessionCookie(freshLogin))).toBe(false);
        expect(new URL(freshLogin.headers.get("location")!).searchParams.get("error")).toBe("AccessDenied");
      } finally {
        await isolated.close();
      }
    },
  );
});
