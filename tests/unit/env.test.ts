import { afterEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import { parseEnv } from "@/lib/env";

const runtimeEnvironment = { NODE_ENV: "test" } as const;

const manualEnvironment = {
  DATABASE_URL: "postgresql://tender_calendar:dev@localhost:5432/tender_calendar",
  AUTH_SECRET: "local-test-auth-secret-not-for-production",
  APP_URL: "http://localhost:3000",
  ENCRYPTION_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
  ORGANIZATION_TIMEZONE: "Europe/Moscow",
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("parseEnv", () => {
  it("reports structured issues for missing required variables", () => {
    expect(() => parseEnv(runtimeEnvironment)).toThrow(ZodError);
    expect(() => parseEnv(runtimeEnvironment)).toThrow(
      expect.objectContaining({
        issues: expect.arrayContaining([
          expect.objectContaining({ path: ["DATABASE_URL"] }),
          expect.objectContaining({ path: ["AUTH_SECRET"] }),
          expect.objectContaining({ path: ["APP_URL"] }),
          expect.objectContaining({ path: ["ENCRYPTION_KEY"] }),
          expect.objectContaining({ path: ["ORGANIZATION_TIMEZONE"] }),
        ]),
      }),
    );
  });

  it("accepts manual mode with integration credentials absent or blank", () => {
    const env = parseEnv({ ...runtimeEnvironment, ...manualEnvironment, YANDEX_CLIENT_ID: "" });

    expect(env).toEqual(manualEnvironment);
    expect(env.YANDEX_CLIENT_ID).toBeUndefined();
  });

  it.each([
    "invalid-key",
    "A".repeat(43) + "!",
    "A".repeat(42) + "B=",
  ])("rejects malformed ENCRYPTION_KEY %s", (ENCRYPTION_KEY) => {
    expect(() => parseEnv({ ...runtimeEnvironment, ...manualEnvironment, ENCRYPTION_KEY })).toThrow(
      expect.objectContaining({
        issues: expect.arrayContaining([
          expect.objectContaining({ path: ["ENCRYPTION_KEY"] }),
        ]),
      }),
    );
  });
});

describe("getEnv", () => {
  it("reads the process environment when called, after the module is imported", async () => {
    vi.stubEnv("ENCRYPTION_KEY", undefined);
    vi.resetModules();

    const { getEnv } = await import("@/lib/env");

    for (const [key, value] of Object.entries(manualEnvironment)) {
      vi.stubEnv(key, value);
    }

    expect(getEnv()).toMatchObject(manualEnvironment);
  });
});
