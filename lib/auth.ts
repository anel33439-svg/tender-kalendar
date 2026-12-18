import NextAuth from "next-auth";
import { redirect } from "next/navigation";
import { createDb } from "../db/client";
import type { Db } from "../db/client";
import { createSpecialistAuthConfig, readSpecialistSession } from "./auth-config";
import type { SpecialistSession } from "./auth-config";
import { getEnv } from "./env";

let db: Db | undefined;

export function getApplicationDb() {
  return db ??= createDb(getEnv().DATABASE_URL);
}

const nextAuth = NextAuth(() => {
  const env = getEnv();
  return createSpecialistAuthConfig(env, getApplicationDb());
});

export const { handlers, signIn } = nextAuth;
export const protectRequest = nextAuth.auth;
export type { SpecialistSession } from "./auth-config";

export async function auth(): Promise<SpecialistSession | null> {
  return readSpecialistSession(await nextAuth.auth());
}

export async function requireSpecialistSession(): Promise<SpecialistSession> {
  // The Auth.js JWT callback rechecks active organization membership on every session read.
  const session = await auth();
  if (!session) redirect("/login");
  return session;
}
