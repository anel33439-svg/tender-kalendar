import { NextRequest, NextResponse } from "next/server";
import { auth, getApplicationDb } from "@/lib/auth";
import { diskSettings } from "@/lib/disk-config";
import { getEnv } from "@/lib/env";
import { diskCallbackPath, diskConsentCookie, openDiskConsent } from "@/integrations/yandex-disk/oauth";

import { DiskError } from "@/integrations/yandex-disk/types";

export async function GET(request: NextRequest) {
  const actor = await auth();
  const settings = diskSettings();
  let outcome = "denied";
  try {
    if (settings && actor && !request.nextUrl.searchParams.has("error")) {
      const params = request.nextUrl.searchParams;
      const cookie = request.cookies.get(diskConsentCookie)?.value;
      if (params.getAll("state").length === 1 && params.getAll("code").length === 1) {
        const consent = openDiskConsent(settings, actor, cookie, params.get("state"));
        await getApplicationDb().forOrganization(actor.userId, actor.organizationId).yandexDisk(settings).connect(params.get("code")!, consent);
        outcome = "connected";
      }
    }
  } catch (error) {
    if (error instanceof DiskError && error.code === "revoke_pending") outcome = "retry";
    // Provider error bodies, OAuth parameters and token material never reach the redirect or logs.
  }
  const target = new URL(actor ? "/documents" : "/login", getEnv().APP_URL);
  if (actor) target.searchParams.set("disk", outcome);
  const response = NextResponse.redirect(target, { status: 303, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
  response.cookies.set(diskConsentCookie, "", { maxAge: 0, path: diskCallbackPath, httpOnly: true, sameSite: "lax",
    secure: process.env.NODE_ENV === "production" });
  return response;
}
