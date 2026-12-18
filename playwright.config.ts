import { defineConfig, devices } from "@playwright/test";

const baseURL = "http://127.0.0.1:3000";

export default defineConfig({
  testDir: "tests/e2e",
  use: {
    baseURL,
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH },
      },
    },
  ],
  webServer: {
    command: "node node_modules/next/dist/bin/next dev --hostname 127.0.0.1 --port 3000",
    url: `${baseURL}/login`,
    env: {
      APP_URL: baseURL,
      AUTH_URL: baseURL,
      AUTH_SECRET: "playwright-only-secret-generated-for-local-testing",
      DATABASE_URL: "postgresql://unused:unused@127.0.0.1:5433/unused",
      ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
      ORGANIZATION_TIMEZONE: "Europe/Moscow",
      PILOT_ORGANIZATION_NAME: "Пилотная организация",
      YANDEX_CLIENT_ID: "playwright-yandex-client",
      YANDEX_CLIENT_SECRET: "playwright-yandex-secret",
    },
    reuseExistingServer: process.env.PLAYWRIGHT_REUSE_SERVER === "1",
    timeout: 120_000,
  },
});
