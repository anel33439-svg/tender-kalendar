import type { NextAuthConfig, Session } from "next-auth";
import Yandex from "next-auth/providers/yandex";
import { NextResponse } from "next/server";
import { z } from "zod";
import { OrganizationScopeError } from "../db/client";
import type { Db } from "../db/client";
import { pilot } from "../db/pilot";
import type { AppEnv } from "./env";

const defaultReturnPath = "/dashboard";
const yandexUserInfoUrl = "https://login.yandex.ru/info?format=json";
const specialistSession = z.object({
  userId: z.literal(pilot.specialistId),
  organizationId: z.literal(pilot.organizationId),
});
const yandexProfile = z.object({
  id: z.string().regex(/^\d{1,32}$/),
  default_email: z.string(),
  display_name: z.string().trim().min(1).max(160).nullish().catch(null),
});

export type SpecialistSession = { userId: string; organizationId: string };

export function readSpecialistSession(value: unknown): SpecialistSession | null {
  const result = specialistSession.safeParse(value);
  return result.success ? result.data : null;
}

export function safeReturnPath(value: string | undefined, origin: string): string {
  if (!value) return defaultReturnPath;
  try {
    const url = new URL(value, origin);
    if (url.origin !== origin || (!value.startsWith("/") && !/^https?:\/\//i.test(value))) {
      return defaultReturnPath;
    }
    if (url.pathname.startsWith("//") || url.pathname === "/login" || url.pathname.startsWith("/api/auth/")) {
      return defaultReturnPath;
    }
    return url.pathname + url.search + url.hash;
  } catch {
    return defaultReturnPath;
  }
}

export function createSpecialistAuthConfig(
  env: Pick<AppEnv, "APP_URL" | "AUTH_SECRET" | "YANDEX_CLIENT_ID" | "YANDEX_CLIENT_SECRET">,
  db: Pick<Db, "requireOrganizationScope" | "resolvePilotIdentity">,
): NextAuthConfig {
  const origin = new URL(env.APP_URL).origin;
  const configured = Boolean(env.YANDEX_CLIENT_ID && env.YANDEX_CLIENT_SECRET);
  const providers = configured ? [Yandex({
    clientId: env.YANDEX_CLIENT_ID,
    clientSecret: env.YANDEX_CLIENT_SECRET,
    checks: ["state", "pkce"],
    authorization: { url: "https://oauth.yandex.ru/authorize", params: { scope: "login:info login:email" } },
    userinfo: {
      url: yandexUserInfoUrl,
      async request({ tokens }: { tokens: { access_token?: string } }) {
        if (!tokens.access_token) throw new Error("Yandex access token is missing");
        const response = await fetch(yandexUserInfoUrl, {
          headers: { Authorization: `OAuth ${tokens.access_token}` },
          redirect: "error",
        });
        if (!response.ok) throw new Error("Yandex user info request failed");
        return response.json();
      },
    },
    // Keep the raw profile available for authorization but out of Auth.js's default token.
    profile: ({ id }) => ({ id }),
  })] : [];

  async function resolveIdentity(profile: unknown, saveDisplayName: boolean) {
    const result = yandexProfile.safeParse(profile);
    if (!result.success) return null;
    return db.resolvePilotIdentity({
      subject: result.data.id,
      email: result.data.default_email,
      displayName: result.data.display_name ?? null,
    }, saveDisplayName);
  }

  return {
    providers,
    secret: env.AUTH_SECRET,
    trustHost: true,
    useSecureCookies: process.env.NODE_ENV === "production" || origin.startsWith("https:"),
    session: { strategy: "jwt", maxAge: 8 * 60 * 60 },
    pages: { signIn: "/login", error: "/login" },
    debug: false,
    logger: {
      error() {
        console.error("Authentication request failed");
      },
      warn(code) {
        console.warn("Authentication warning", code);
      },
    },
    callbacks: {
      async signIn({ account, profile }) {
        return account?.provider === "yandex" && Boolean(await resolveIdentity(profile, false));
      },
      async jwt({ token, account, profile }) {
        if (account) {
          if (account.provider !== "yandex") return null;
          const membership = await resolveIdentity(profile, true);
          return readSpecialistSession(membership);
        }
        const session = readSpecialistSession(token);
        if (!session) return null;
        try {
          await db.requireOrganizationScope(session.userId, session.organizationId);
        } catch (error) {
          if (error instanceof OrganizationScopeError) return null;
          throw error;
        }
        return session;
      },
      session({ token }) {
        // Auth.js's Session type requires an expires value, which the public application contract omits.
        return readSpecialistSession(token) as unknown as Session;
      },
      redirect({ url }) {
        return new URL(safeReturnPath(url, origin), origin).toString();
      },
      authorized({ auth, request }) {
        if (readSpecialistSession(auth)) return true;
        const pathname = request.nextUrl.pathname;
        if (pathname.startsWith("/api/")) {
          return NextResponse.json({ error: "Authentication required" }, { status: 401 });
        }
        const login = new URL("/login", origin);
        login.searchParams.set("callbackUrl", pathname + request.nextUrl.search);
        return NextResponse.redirect(login);
      },
    },
  };
}
