import { and, asc, eq, inArray, notInArray } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { lotRequiredDocuments, dossierDocuments } from "../../db/schema/documents";
import { auditLog } from "../../db/schema/audit";
import { sourceChanges } from "../../db/schema/sources";
import { lotParticipationPlans, lotTasks } from "../../db/schema/tasks";
import { lotDecisions, lotStatusHistory, tenderLots, tenderNotices } from "../../db/schema/tenders";
import type { PlanConnection } from "./plan-repository";
import { TenderWorkflowError } from "./workflow";

export function createDashboardRepository<Driver extends PgQueryResultHKT>(
  organizationId: string, userId: string,
  withMembership: <Result>(operation: (tx: PlanConnection<Driver>) => Promise<Result>) => Promise<Result>,
) {
  function getDashboardData(selection: { lotId?: string; noticeId?: string; taskId?: string; documentId?: string;
    snapshotId?: string; activeOnly?: boolean } = {}) {
    return withMembership(async (tx) => {
      const lots = await tx.select({ lot: tenderLots, notice: tenderNotices }).from(tenderLots)
        .innerJoin(tenderNotices, and(eq(tenderLots.noticeId, tenderNotices.id),
          eq(tenderLots.organizationId, tenderNotices.organizationId)))
        .where(and(eq(tenderLots.organizationId, organizationId),
          selection.lotId ? eq(tenderLots.id, selection.lotId) : undefined,
          selection.noticeId ? eq(tenderLots.noticeId, selection.noticeId) : undefined,
          selection.taskId ? inArray(tenderLots.id, tx.select({ id: lotTasks.lotId }).from(lotTasks)
            .where(and(eq(lotTasks.organizationId, organizationId), eq(lotTasks.id, selection.taskId)))) : undefined,
          selection.documentId ? inArray(tenderLots.id, tx.select({ id: lotRequiredDocuments.lotId }).from(lotRequiredDocuments)
            .where(and(eq(lotRequiredDocuments.organizationId, organizationId), eq(lotRequiredDocuments.id, selection.documentId)))) : undefined,
          selection.activeOnly ? and(eq(tenderLots.sourceListed, true), notInArray(tenderLots.status,
            ["lost", "rejected", "contract_signed", "declined", "cancelled", "archived"])) : undefined))
        .orderBy(asc(tenderNotices.title), asc(tenderLots.lotNumber), asc(tenderLots.id));
      const lotIds = lots.map(r => r.lot.id), noticeIds = [...new Set(lots.map(r => r.notice.id))];
      const tasks = await tx.select().from(lotTasks).where(and(eq(lotTasks.organizationId, organizationId), inArray(lotTasks.lotId, lotIds)));
      const checklist = await tx.select().from(lotRequiredDocuments).where(and(eq(lotRequiredDocuments.organizationId, organizationId), inArray(lotRequiredDocuments.lotId, lotIds)));
      const dossier = await tx.select().from(dossierDocuments).where(eq(dossierDocuments.organizationId, organizationId));
      const plans = await tx.select({
        lotId: lotParticipationPlans.lotId, checklistConfirmedAt: lotParticipationPlans.checklistConfirmedAt,
      }).from(lotParticipationPlans).where(and(eq(lotParticipationPlans.organizationId, organizationId), inArray(lotParticipationPlans.lotId, lotIds)));
      const changes = await tx.select().from(sourceChanges).where(and(eq(sourceChanges.organizationId, organizationId),
        inArray(sourceChanges.noticeId, noticeIds), selection.snapshotId ? eq(sourceChanges.snapshotId, selection.snapshotId) :
          eq(sourceChanges.reviewState, "review_required")))
        .orderBy(sourceChanges.lotId, sourceChanges.field, sourceChanges.id);
      return { lots, tasks, checklist, dossier, changes, plans };
    });
  }

  function getLotHistory(lotId: string) {
    return withMembership(async (tx) => {
      const decisions = await tx.select().from(lotDecisions)
        .where(and(eq(lotDecisions.organizationId, organizationId), eq(lotDecisions.lotId, lotId)))
        .orderBy(asc(lotDecisions.enteredAt), asc(lotDecisions.id));
      const events = await tx.select().from(lotStatusHistory)
        .where(and(eq(lotStatusHistory.organizationId, organizationId), eq(lotStatusHistory.lotId, lotId)))
        .orderBy(asc(lotStatusHistory.enteredAt), asc(lotStatusHistory.id));
      const tasks = await tx.select().from(lotTasks)
        .where(and(eq(lotTasks.organizationId, organizationId), eq(lotTasks.lotId, lotId)))
        .orderBy(asc(lotTasks.key));
      const siblings = await tx.select({ id: tenderLots.id, title: tenderLots.title, lotNumber: tenderLots.lotNumber })
        .from(tenderLots)
        .where(and(eq(tenderLots.organizationId, organizationId), eq(tenderLots.noticeId,
          tx.select({ noticeId: tenderLots.noticeId }).from(tenderLots)
            .where(and(eq(tenderLots.organizationId, organizationId), eq(tenderLots.id, lotId))))))
        .orderBy(asc(tenderLots.lotNumber), asc(tenderLots.id));
      return { decisions, events, tasks, siblings };
    });
  }

  function reviewSourceChange(changeId: string) {
    return withMembership(async (tx) => {
      const [change] = await tx.update(sourceChanges).set({ reviewState: "reviewed", reviewedAt: new Date() })
        .where(and(eq(sourceChanges.organizationId, organizationId), eq(sourceChanges.id, changeId), eq(sourceChanges.reviewState, "review_required")))
        .returning({ id: sourceChanges.id });
      if (!change) throw new TenderWorkflowError("not_found");
      await tx.insert(auditLog).values({ organizationId, userId, action: "source.review", objectType: "source_change", objectId: change.id });
    });
  }

  return { getDashboardData, getLotHistory, reviewSourceChange };
}
