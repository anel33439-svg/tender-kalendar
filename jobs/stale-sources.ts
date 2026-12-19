import { and, eq, isNull } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { sourceEvents } from "../db/schema/jobs";
import type { PlanConnection } from "../domain/tenders/plan-repository";

interface SourceHealth {
  monitoringActive: boolean;
  consecutiveFailures: number;
  lastSuccessfulAt: Date | null;
}

export async function checkStale<Driver extends PgQueryResultHKT>(
  tx: PlanConnection<Driver>, organizationId: string, noticeId: string,
  state: SourceHealth, since: Date, now: Date,
) {
  const age = now.getTime() - (state.lastSuccessfulAt ?? since).getTime();
  if (state.monitoringActive && (state.consecutiveFailures >= 2 || age > 6 * 3600000)) {
    await tx.insert(sourceEvents).values({
      organizationId, noticeId, detectedAt: now, kind: "source.stale", severity: "critical",
    }).onConflictDoNothing();
  } else {
    await tx.update(sourceEvents).set({ closedAt: now }).where(and(
      eq(sourceEvents.organizationId, organizationId), eq(sourceEvents.noticeId, noticeId),
      eq(sourceEvents.kind, "source.stale"), isNull(sourceEvents.closedAt),
    ));
  }
}
