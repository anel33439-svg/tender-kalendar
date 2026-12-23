import { and, eq, inArray } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { tenderLots, tenderNotices } from "../../db/schema/tenders";
import type { PlanConnection } from "../tenders/plan-repository";
import { rescheduleTasks } from "../sources/reschedule";

/** Called in the configuration transaction; use the same ordered lot locks as dossier edits. */
export async function recalculateOrganization<Driver extends PgQueryResultHKT>(
  tx: PlanConnection<Driver>, organizationId: string, now: Date,
) {
  const lots = await tx.select().from(tenderLots).where(and(eq(tenderLots.organizationId, organizationId),
    eq(tenderLots.sourceListed, true), inArray(tenderLots.status,
      ["found", "assessment", "awaiting_decision", "participating", "preparation", "ready", "submitted", "procedure", "won"])))
    .orderBy(tenderLots.id).for("update");
  for (const lot of lots) {
    const [notice] = await tx.select({ procedure: tenderNotices.procedure }).from(tenderNotices)
      .where(and(eq(tenderNotices.organizationId, organizationId), eq(tenderNotices.id, lot.noticeId)));
    await rescheduleTasks(tx, lot, now, { procedure: notice.procedure, submissionChanged: true });
  }
}
