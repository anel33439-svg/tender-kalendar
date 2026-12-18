import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { decryptSecret, encryptSecret } from "../../lib/encryption";
import { readDiskJson } from "./client";
import { DiskError, diskScopes, type DiskSettings } from "./types";

const oauthUrl = "https://oauth.yandex.com";
export const diskCallbackPath = "/api/integrations/yandex/callback";
export const diskConsentCookie = "tender-disk-consent";
export const diskConsentSeconds = 600;
const deviceName = "Tender Calendar Disk";

interface ConsentActor { userId: string; organizationId: string }
const stateFormat = z.string().regex(/^[a-zA-Z0-9_-]{43}$/);
const consentDetails = z.object({
  state: stateFormat, verifier: stateFormat, deviceId: z.uuid(), expires: z.number().int(),
});

const consentContext = ({ userId, organizationId }: ConsentActor) => `disk-consent:${organizationId}:${userId}`;

export function createDiskConsent(settings: DiskSettings, actor: ConsentActor, now = new Date()) {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const deviceId = randomUUID();
  const expires = now.getTime() + diskConsentSeconds * 1000;
  const url = new URL("/authorize", oauthUrl);
  url.search = new URLSearchParams({
    response_type: "code", client_id: settings.clientId, redirect_uri: new URL(diskCallbackPath, settings.appUrl).href,
    scope: diskScopes.join(","), state, code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256", device_id: deviceId, device_name: deviceName, force_confirm: "yes",
  }).toString();
  return {
    authorizationUrl: url.href,
    cookie: encryptSecret(settings.key, JSON.stringify({ state, verifier, deviceId, expires }), consentContext(actor)),
  };
}

export function openDiskConsent(settings: DiskSettings, actor: ConsentActor, cookie: string | undefined, state: string | null, now = new Date()) {
  try {
    if (!cookie || !stateFormat.safeParse(state).success) throw new Error();
    const consent = consentDetails.parse(JSON.parse(decryptSecret(settings.key, cookie, consentContext(actor))));
    if (!timingSafeEqual(Buffer.from(state!), Buffer.from(consent.state)) || consent.expires <= now.getTime()) throw new Error();
    return { deviceId: consent.deviceId, verifier: consent.verifier };
  } catch {
    throw new DiskError("consent_invalid");
  }
}

const providerToken = z.string().min(1).max(4096).regex(/^[\x21-\x7e]+$/);
const tokenResponse = z.object({
  access_token: providerToken, refresh_token: providerToken,
  scope: z.string().max(500).optional(), token_type: z.literal("bearer"),
  expires_in: z.number().int().positive().max(315_576_000),
});

async function oauthPost(settings: DiskSettings, route: "/token" | "/revoke_token", params: Record<string, string>) {
  try {
    return await fetch(new URL(route, oauthUrl), {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000),
      headers: { Authorization: `Basic ${Buffer.from(`${settings.clientId}:${settings.clientSecret}`).toString("base64")}` },
      body: new URLSearchParams(params),
    });
  } catch {
    throw new DiskError("provider_unavailable");
  }
}

async function requestTokens(settings: DiskSettings, params: Record<string, string>) {
  const response = await oauthPost(settings, "/token", params);
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new DiskError(response.status === 400 || response.status === 401 ? "unauthorized" : "provider_unavailable");
  }
  const data = await readDiskJson(response, tokenResponse, 16_000);
  // Yandex omits scope when it grants the entire requested scope. Refreshes inherit it.
  if (data.scope !== undefined && data.scope.trim().split(/[\s,]+/).sort().join(" ") !== [...diskScopes].sort().join(" ")) {
    // This device-linked token was issued, but must not remain connected with unexpected rights.
    await revokeDiskToken(settings, data.access_token);
    throw new DiskError("permission_mismatch");
  }
  return { accessToken: data.access_token, refreshToken: data.refresh_token, expiresIn: data.expires_in };
}

export function exchangeDiskCode(settings: DiskSettings, code: string, consent: { verifier: string; deviceId: string }) {
  if (!/^[A-Za-z0-9_-]{1,512}$/.test(code)) throw new DiskError("consent_invalid");
  return requestTokens(settings, {
    grant_type: "authorization_code", code, code_verifier: consent.verifier, device_id: consent.deviceId, device_name: deviceName,
  });
}

export function refreshDiskToken(settings: DiskSettings, refreshToken: string) {
  return requestTokens(settings, { grant_type: "refresh_token", refresh_token: refreshToken });
}

export async function revokeDiskToken(settings: DiskSettings, accessToken: string): Promise<void> {
  const result = await oauthPost(settings, "/revoke_token", { access_token: accessToken });
  if (result.status !== 200) {
    void result.body?.cancel().catch(() => {});
    throw new DiskError("provider_unavailable");
  }
  // For a device token, the same success response also covers the already-invalid case.
  await readDiskJson(result, z.object({ status: z.literal("ok") }), 4096);
}
