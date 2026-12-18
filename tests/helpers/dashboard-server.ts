import { spawn } from "node:child_process";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { dashboardTestSecret } from "../e2e/dashboard-session";
import { seedDashboardTestDb } from "./dashboard-fixtures";

const host = "127.0.0.1";
const appUrl = `http://${host}:3000`;
const client = new PGlite();
const server = new PGLiteSocketServer({ db: client, host, port: 5433, maxConnections: 16 });
await seedDashboardTestDb(client);
await server.start();

const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--hostname", host, "--port", "3000"], {
  stdio: "inherit",
  env: {
    ...process.env,
    APP_URL: appUrl,
    AUTH_URL: appUrl,
    AUTH_SECRET: dashboardTestSecret,
    DATABASE_URL: `postgresql://postgres:postgres@${host}:5433/postgres`,
    ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
    ORGANIZATION_TIMEZONE: "Europe/Moscow",
    PILOT_ORGANIZATION_NAME: "Пилотная организация",
    YANDEX_CLIENT_ID: "playwright-yandex-client",
    YANDEX_CLIENT_SECRET: "playwright-yandex-secret",
    NEXT_TELEMETRY_DISABLED: "1",
  },
});
const stop = () => child.kill();
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
const status = await new Promise<number | null>((resolve, reject) => {
  child.once("error", reject);
  child.once("exit", resolve);
});
await server.stop();
await client.close();
process.exitCode = status ?? 0;
