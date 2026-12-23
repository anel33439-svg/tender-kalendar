import { createHealthDatabase } from "../db/health";
import { pilot } from "../db/pilot";
import { getEnv } from "./env";

let database: ReturnType<typeof createHealthDatabase> | undefined;
export function loadApplicationHealth(signal: AbortSignal) {
  database ??= createHealthDatabase(getEnv().DATABASE_URL, {
    userId: pilot.specialistId, organizationId: pilot.organizationId,
  });
  return database.load(signal);
}
