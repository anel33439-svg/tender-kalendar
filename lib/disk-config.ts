import "server-only";
import { getEnv } from "./env";
import type { DiskSettings } from "../integrations/yandex-disk/types";

export function diskSettings(): DiskSettings | null {
  const env = getEnv();
  if (!env.YANDEX_DISK_CLIENT_ID || !env.YANDEX_DISK_CLIENT_SECRET || env.YANDEX_DISK_CLIENT_ID === env.YANDEX_CLIENT_ID) return null;
  return { clientId: env.YANDEX_DISK_CLIENT_ID, clientSecret: env.YANDEX_DISK_CLIENT_SECRET, appUrl: env.APP_URL, key: env.ENCRYPTION_KEY };
}
