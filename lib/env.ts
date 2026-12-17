import { Buffer } from "node:buffer";
import { z } from "zod";

const optionalCredential = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.string().min(1).optional(),
);

const encryptionKey = z.string().refine((value) => {
  const key = Buffer.from(value, "base64");
  return key.length === 32 && key.toString("base64") === value;
}, "Expected a base64-encoded 32-byte key");

const organizationTimezone = z.string().refine((value) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}, "Expected a valid time zone");

const envSchema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(?:ql)?$/ }),
  AUTH_SECRET: z.string().min(1),
  APP_URL: z.url({ protocol: /^https?$/ }),
  ENCRYPTION_KEY: encryptionKey,
  ORGANIZATION_TIMEZONE: organizationTimezone,
  YANDEX_CLIENT_ID: optionalCredential,
  YANDEX_CLIENT_SECRET: optionalCredential,
  YANDEX_DISK_TOKEN: optionalCredential,
  TELEGRAM_BOT_TOKEN: optionalCredential,
  TELEGRAM_CHAT_ID: optionalCredential,
  MAX_BOT_TOKEN: optionalCredential,
  MAX_CHAT_ID: optionalCredential,
});

export type AppEnv = z.infer<typeof envSchema>;

export function parseEnv(input: NodeJS.ProcessEnv): AppEnv {
  return envSchema.parse(input);
}

export function getEnv(): AppEnv {
  return parseEnv(process.env);
}
