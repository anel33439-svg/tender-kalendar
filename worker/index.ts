import { createDb } from "../db/client";
import { pilot } from "../db/pilot";
import { createBoss } from "../jobs/boss";
import { registerJobs } from "../jobs/registry";
import { getEnv } from "../lib/env";

async function start() {
  const { DATABASE_URL } = getEnv();
  const db = createDb(DATABASE_URL);
  const boss = createBoss(DATABASE_URL);
  const shutdown = async () => {
    try {
      await boss.stop();
    } finally {
      await db.close();
    }
  };
  try {
    await boss.start();
    const store = db.forOrganization(pilot.specialistId, pilot.organizationId).sourceJobs;
    // No live EIS adapter until the approved source gate opens.
    await registerJobs(boss, { store, source: null });
  } catch {
    await shutdown();
    throw new Error("Worker startup failed");
  }
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => shutdown().catch(() => {
      console.error("Worker shutdown failed");
      process.exitCode = 1;
    }));
  }
}

start().catch(() => {
  console.error("Worker startup failed");
  process.exitCode = 1;
});
