import { encode } from "next-auth/jwt";
import type { BrowserContext } from "@playwright/test";
import { pilot } from "../../db/pilot";

export const dashboardTestSecret = "local-playwright-only-dashboard-session-secret";

export async function signInSpecialist(context: BrowserContext, baseURL: string) {
  const name = "authjs.session-token";
  await context.addCookies([{
    name,
    url: baseURL,
    value: await encode({
      salt: name,
      secret: dashboardTestSecret,
      token: { userId: pilot.specialistId, organizationId: pilot.organizationId },
    }),
    httpOnly: true,
    sameSite: "Lax",
  }]);
}
