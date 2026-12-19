import { and, eq, isNull, lte, or, sql } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { sourceEvents, sourceMonitoring, workerHealth } from "../db/schema/jobs";
import { tenderNotices } from "../db/schema/tenders";
import { createSourceOperations } from "../domain/sources/apply-change";
import { EisSourceError, type SourceErrorCode, type SourceSnapshot } from "../domain/sources/types";
import type { PlanConnection } from "../domain/tenders/plan-repository";
import { TenderWorkflowError } from "../domain/tenders/workflow";
import type { EisSource } from "../integrations/eis/source";
import type { SpecialistSession } from "../lib/auth-config";
import { checkStale } from "./stale-sources";

export function createSourceJobs<Driver extends PgQueryResultHKT>(
  actor: SpecialistSession,
  withMembership: <Result>(operation: (tx: PlanConnection<Driver>) => Promise<Result>) => Promise<Result>,
) {
  const { organizationId } = actor;
  const source = createSourceOperations(actor, withMembership);
  const notices = and(eq(tenderNotices.organizationId, organizationId), eq(tenderNotices.source, "eis"));
  const events = eq(sourceEvents.organizationId, organizationId);

  function list() {
    return withMembership(tx => tx.select({ noticeId: tenderNotices.id }).from(tenderNotices).where(notices));
  }

  async function active() {
    const result: string[] = [];
    for (const { noticeId } of await list()) {
      if ((await source.getSourceState(noticeId)).monitoringActive) result.push(noticeId);
    }
    return result;
  }

  // The notice lock is shared with Task 7 writes. Keep provider I/O outside it.
  function reconcile(noticeId: string, now: Date, attempt?: {
    window: Date; result: { snapshot: SourceSnapshot } | { error: SourceErrorCode };
  }) {
    return withMembership(async tx => {
      const [notice] = await tx.select({ id: tenderNotices.id }).from(tenderNotices)
        .where(and(notices, eq(tenderNotices.id, noticeId))).for("update");
      if (!notice) return;
      const operations = createSourceOperations<Driver>(actor, operation => operation(tx));
      const state = await operations.getSourceState(noticeId);
      const filter = and(eq(sourceMonitoring.organizationId, organizationId), eq(sourceMonitoring.noticeId, noticeId));
      const [monitor] = await tx.select().from(sourceMonitoring).where(filter);
      const since = monitor?.since ?? state.lastAttemptedAt ?? now;
      if (!monitor && state.monitoringActive) {
        await tx.insert(sourceMonitoring).values({ organizationId, noticeId, since });
      }
      if (attempt && state.monitoringActive && (!monitor?.lastWindow || monitor.lastWindow < attempt.window)
        && (!state.lastAttemptedAt || state.lastAttemptedAt < attempt.window)) {
        const { result } = attempt;
        if ("error" in result) {
          await operations.recordSourceCheckFailure(noticeId, now, result.error);
        } else {
          const applied = await operations.applySourceChanges({ noticeId, snapshot: result.snapshot, detectedAt: now });
          if (applied.changes.length) {
            await tx.insert(sourceEvents).values({ organizationId, noticeId, snapshotId: applied.snapshotId,
              detectedAt: now, kind: "source.changed", severity: "warning" });
          }
        }
        await tx.update(sourceMonitoring).set({ lastWindow: attempt.window }).where(filter);
      }
      await checkStale(tx, organizationId, noticeId, attempt ? await operations.getSourceState(noticeId) : state, since, now);
    });
  }

  async function sync(noticeId: string, window: Date, provider: EisSource, clock: () => Date) {
    const state = await source.getSourceState(noticeId);
    if (!state.monitoringActive || (state.lastAttemptedAt && state.lastAttemptedAt >= window)) return;
    let result: { snapshot: SourceSnapshot } | { error: SourceErrorCode };
    const [notice] = await withMembership(tx => tx.select({ reference: tenderNotices.sourceReference })
      .from(tenderNotices).where(and(notices, eq(tenderNotices.id, noticeId))));
    if (!notice?.reference) return;
    try {
      const sourceId = state.snapshot?.payload.notice.sourceId ?? (await provider.fetchNotice(notice.reference)).sourceId;
      result = { snapshot: await provider.fetchChanges(sourceId, state.lastSuccessfulAt ?? new Date(0)) };
    } catch (error) {
      result = { error: error instanceof EisSourceError ? error.code : "unavailable" };
    }
    const now = clock();
    try {
      await reconcile(noticeId, now, { window, result });
    } catch (error) {
      if (!(error instanceof TenderWorkflowError && ["invalid_input", "conflict"].includes(error.code))) throw error;
      // Record an invalid response only after the application transaction rolled back.
      await reconcile(noticeId, now, { window, result: { error: "invalid_payload" } });
    }
  }

  async function sweep(now: Date) {
    for (const { noticeId } of await list()) await reconcile(noticeId, now);
  }

  function heartbeat(lastSeenAt: Date) {
    return withMembership(async tx => {
      await tx.insert(workerHealth).values({ organizationId, lastSeenAt })
        .onConflictDoUpdate({ target: workerHealth.organizationId, set: { lastSeenAt } });
    });
  }

  function pending(now: Date) {
    const retryBefore = new Date(now.getTime() - 10 * 60000);
    return withMembership(tx => tx.select({ eventId: sourceEvents.id }).from(sourceEvents)
      .where(and(events, isNull(sourceEvents.deliveredAt), isNull(sourceEvents.closedAt),
        or(isNull(sourceEvents.queuedAt), lte(sourceEvents.queuedAt, retryBefore))))
      .orderBy(sql`${sourceEvents.queuedAt} asc nulls first`, sourceEvents.detectedAt, sourceEvents.id).limit(100));
  }

  function markQueued(id: string, queuedAt: Date) {
    return withMembership(async tx => {
      await tx.update(sourceEvents).set({ queuedAt }).where(and(events, eq(sourceEvents.id, id)));
    });
  }

  // The delivery consumer acknowledges only after all required channels have succeeded.
  function acknowledgeDelivery(id: string, deliveredAt: Date) {
    return withMembership(async tx => {
      await tx.update(sourceEvents).set({ deliveredAt })
        .where(and(events, eq(sourceEvents.id, id), isNull(sourceEvents.deliveredAt)));
    });
  }

  async function health(now: Date) {
    const [heartbeat] = await withMembership(tx => tx.select({lastSeenAt: workerHealth.lastSeenAt})
      .from(workerHealth).where(eq(workerHealth.organizationId, organizationId)));
    let monitored = 0;
    let stale = false;
    for (const {noticeId} of await list()) {
      const state = await source.getSourceState(noticeId);
      if (!state.monitoringActive) continue;
      monitored++;
      const age = state.lastSuccessfulAt ? +now - +state.lastSuccessfulAt : Infinity;
      if (age < 0 || age > 6 * 3600000 || state.consecutiveFailures >= 2) stale = true;
    }
    return {lastSeenAt: heartbeat?.lastSeenAt ?? null,
      sourceFreshness: !monitored ? 'not_monitored' as const : stale ? 'stale' as const : 'fresh' as const};
  }

  return { organizationId, health, active, sync, sweep, heartbeat, pending, markQueued, acknowledgeDelivery };
}
