import { PgBoss } from "pg-boss";

export function createBoss(databaseUrl: string) {
  const boss = new PgBoss(databaseUrl);
  boss.on("error", () => console.error("Worker queue unavailable"));
  return boss;
}
