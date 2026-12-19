import { and, asc, eq } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { z } from "zod";
import { pilotSettings } from "../../db/schema/organizations";
import { eisSourceChecks, sourceChanges, sourceSnapshots } from "../../db/schema/sources";
import { lotTasks } from "../../db/schema/tasks";
import { tenderLots, tenderNotices } from "../../db/schema/tenders";
import type { SpecialistSession } from "../../lib/auth-config";
import type { PlanConnection } from "../tenders/plan-repository";
import type { TenderLot } from "../tenders/types";
import { canTransitionLot, resolveLotTransition, TenderWorkflowError } from "../tenders/workflow";
import { recordLotTransition } from "../tenders/workflow-store";
import { cleanSnapshotLinks, diffSnapshots, normalizeSnapshot, snapshotHash } from "./diff";
import { isPending, rescheduleTasks } from "./reschedule";
import { lotDateFields, sourceErrorCodes } from "./types";
import type { SourceChange, SourceErrorCode, SourceLot } from "./types";

export interface ApplySourceChangesInput {
  noticeId: string;
  snapshot: unknown;
  detectedAt: Date;
}
export interface ApplySourceChangesResult {
  disposition: "applied" | "replayed" | "stale";
  snapshotId: string;
  changes: (typeof sourceChanges.$inferSelect)[];
}

const identifier = z.uuid();
const checkedAtSchema = z.date();
const errorCodeSchema = z.enum(sourceErrorCodes);
const dateFields = {
  submissionAt: "sourceSubmissionAt", procedureAt: "sourceProcedureAt", bidSecurityAt: "sourceBidSecurityAt",
  contractSecurityAt: "sourceContractSecurityAt", contractSigningAt: "sourceContractSigningAt",
} as const satisfies Record<(typeof lotDateFields)[number], keyof TenderLot>;

function parse<Shape extends z.ZodType>(schema: Shape, value: unknown): z.output<Shape> {
  const result = schema.safeParse(value);
  if (!result.success) throw new TenderWorkflowError("invalid_input");
  return result.data;
}

function officialDates(lot: SourceLot) {
  return {
    sourceSubmissionAt: new Date(lot.submissionAt),
    sourceProcedureAt: lot.procedureAt ? new Date(lot.procedureAt) : null,
    sourceBidSecurityAt: lot.bidSecurityAt ? new Date(lot.bidSecurityAt) : null,
    sourceContractSecurityAt: lot.contractSecurityAt ? new Date(lot.contractSecurityAt) : null,
    sourceContractSigningAt: lot.contractSigningAt ? new Date(lot.contractSigningAt) : null,
  };
}

export function createSourceOperations<Driver extends PgQueryResultHKT>(
  actor: SpecialistSession,
  withMembership: <Result>(operation: (tx: PlanConnection<Driver>) => Promise<Result>) => Promise<Result>,
) {
  const { organizationId } = actor;
  type Connection = PlanConnection<Driver>;
  type Check = typeof eisSourceChecks.$inferSelect;
  const noticeFilter = (id: string) => and(eq(tenderNotices.organizationId, organizationId),
    eq(tenderNotices.id, parse(identifier, id)), eq(tenderNotices.source, "eis"));
  const lotsFilter = (noticeId: string) => and(eq(tenderLots.organizationId, organizationId), eq(tenderLots.noticeId, noticeId));
  const lotFilter = (id: string) => and(eq(tenderLots.organizationId, organizationId), eq(tenderLots.id, id));
  const checksFilter = (noticeId: string) => and(
    eq(eisSourceChecks.organizationId, organizationId), eq(eisSourceChecks.noticeId, noticeId));
  const snapshotsFilter = (noticeId: string) => and(
    eq(sourceSnapshots.organizationId, organizationId), eq(sourceSnapshots.noticeId, noticeId));

  async function requireNotice(tx: Connection, id: string, write: boolean) {
    const query = tx.select().from(tenderNotices).where(noticeFilter(id));
    const [notice] = await (write ? query.for("update") : query.for("share"));
    if (!notice) throw new TenderWorkflowError("not_found");
    return notice;
  }

  async function checkState(tx: Connection, noticeId: string) {
    const [stored] = await tx.select().from(eisSourceChecks).where(checksFilter(noticeId));
    const [current] = stored?.currentSnapshotId
      ? await tx.select().from(sourceSnapshots).where(and(snapshotsFilter(noticeId),
        eq(sourceSnapshots.id, stored.currentSnapshotId)))
      : [];
    return { stored, current };
  }

  async function writeCheck(tx: Connection, noticeId: string, stored: Check | undefined, attemptedAt: Date,
    result: { snapshotId: string } | { error: SourceErrorCode }) {
    const failed = "error" in result;
    const isLatest = !stored || attemptedAt >= stored.lastAttemptedAt;
    if (failed && stored && attemptedAt <= stored.lastAttemptedAt) return;
    const changes = {
      currentSnapshotId: failed ? stored?.currentSnapshotId ?? null : result.snapshotId,
      lastAttemptedAt: isLatest ? attemptedAt : stored.lastAttemptedAt,
      lastSuccessfulAt: failed || (stored?.lastSuccessfulAt && stored.lastSuccessfulAt > attemptedAt)
        ? stored?.lastSuccessfulAt ?? null : attemptedAt,
      consecutiveFailures: !isLatest ? stored.consecutiveFailures : failed ? (stored?.consecutiveFailures ?? 0) + 1 : 0,
      lastErrorCode: !isLatest ? stored.lastErrorCode : failed ? result.error : null,
    };
    await tx.insert(eisSourceChecks).values({ organizationId, noticeId, ...changes }).onConflictDoUpdate({
      target: [eisSourceChecks.organizationId, eisSourceChecks.noticeId], set: changes,
    });
  }

  function getSourceState(noticeId: string) {
    return withMembership(async (tx) => {
      await requireNotice(tx, noticeId, false);
      const { stored, current } = await checkState(tx, noticeId);
      const lots = await tx.select().from(tenderLots).where(lotsFilter(noticeId)).orderBy(tenderLots.lotNumber);
      const [settings] = await tx.select().from(pilotSettings).where(eq(pilotSettings.organizationId, organizationId));
      return {
        snapshot: current ?? null, lots,
        monitoringActive: settings?.monitoring !== false && !current?.payload.notice.cancelled && (lots.length === 0 || lots.some(
          (lot) => lot.sourceListed && canTransitionLot(lot.status, "cancelled"))),
        lastAttemptedAt: stored?.lastAttemptedAt ?? null, lastSuccessfulAt: stored?.lastSuccessfulAt ?? null,
        consecutiveFailures: stored?.consecutiveFailures ?? 0, lastErrorCode: stored?.lastErrorCode ?? null,
      };
    });
  }

  function listSourceChanges(noticeId: string) {
    return withMembership(async (tx) => {
      await requireNotice(tx, noticeId, false);
      return tx.select().from(sourceChanges).where(and(
        eq(sourceChanges.organizationId, organizationId), eq(sourceChanges.noticeId, noticeId),
      )).orderBy(asc(sourceChanges.detectedAt), asc(sourceChanges.fingerprint));
    });
  }

  function recordSourceCheckFailure(noticeId: string, attemptedAt: Date, error: SourceErrorCode) {
    return withMembership(async (tx) => {
      await requireNotice(tx, noticeId, true);
      const { stored } = await checkState(tx, noticeId);
      await writeCheck(tx, noticeId, stored, parse(checkedAtSchema, attemptedAt), { error: parse(errorCodeSchema, error) });
    });
  }

  async function cancelLot(tx: Connection, lot: TenderLot, occurredAt: Date): Promise<string[]> {
    if (!canTransitionLot(lot.status, "cancelled")) return [];
    const transition = resolveLotTransition(lot.status, { to: "cancelled", occurredAt });
    await tx.update(tenderLots).set({ status: transition.to }).where(lotFilter(lot.id));
    await recordLotTransition(tx, actor, lot.id, lot.status, transition);
    return (await tx.select({ id: lotTasks.id, status: lotTasks.status }).from(lotTasks)
      .where(and(eq(lotTasks.organizationId, organizationId), eq(lotTasks.lotId, lot.id))))
      .filter(isPending).map(({ id }) => id).sort();
  }

  function applySourceChanges(input: ApplySourceChangesInput): Promise<ApplySourceChangesResult> {
    return withMembership(async (tx) => {
      const { noticeId } = input;
      const detectedAt = parse(checkedAtSchema, input.detectedAt);
      const notice = await requireNotice(tx, noticeId, true);
      let snapshot;
      try {
        snapshot = normalizeSnapshot(input.snapshot);
      } catch {
        throw new TenderWorkflowError("invalid_input");
      }
      const next = snapshot.notice;
      const { stored, current } = await checkState(tx, noticeId);
      if (next.registryNumber !== notice.sourceReference ||
        (current && current.payload.notice.sourceId !== next.sourceId)) throw new TenderWorkflowError("invalid_input");
      const contentHash = snapshotHash(snapshot);
      const [replay] = await tx.select().from(sourceSnapshots).where(and(snapshotsFilter(noticeId),
        eq(sourceSnapshots.providerSnapshotId, snapshot.id)));
      const normalizedHash = (stored: typeof sourceSnapshots.$inferSelect) =>
        stored.contentHash ?? snapshotHash(cleanSnapshotLinks(stored.payload));
      if (replay && normalizedHash(replay) !== contentHash) throw new TenderWorkflowError("conflict");
      const [saved] = replay ? [replay] : await tx.insert(sourceSnapshots).values({
        organizationId, noticeId, providerSnapshotId: snapshot.id, contentHash, payload: snapshot, detectedAt,
      }).returning();
      const currentHash = current ? normalizedHash(current) : undefined;
      if (current && contentHash !== currentHash &&
        (next.updatedAt <= current.payload.notice.updatedAt || replay)) {
        await writeCheck(tx, noticeId, stored, detectedAt, { error: "invalid_payload" });
        return { disposition: "stale", snapshotId: saved.id, changes: [] };
      }
      if (replay || currentHash === contentHash) {
        await writeCheck(tx, noticeId, stored, detectedAt, { snapshotId: current?.id ?? saved.id });
        return { disposition: replay ? "replayed" : "applied", snapshotId: saved.id, changes: [] };
      }
      const differences = current ? diffSnapshots(current.payload, snapshot) : [];
      await tx.update(tenderNotices).set({
        title: next.title, customerName: next.customerName, sourceUrl: next.sourceUrl,
        law: next.law, procedure: next.procedure, platform: next.platform, platformUrl: next.platformUrl,
      }).where(noticeFilter(noticeId));

      const trackedLots = await tx.select().from(tenderLots).where(lotsFilter(noticeId))
        .orderBy(tenderLots.id).for("update");
      const bySourceId = new Map(trackedLots.filter((lot) => lot.sourceLotId).map((lot) => [lot.sourceLotId!, lot]));
      const legacyByNumber = new Map(trackedLots.filter((lot) => lot.sourceListed && !lot.sourceLotId && lot.lotNumber)
        .map((lot) => [lot.lotNumber!, lot]));
      const affected = new Map<string, string[]>();
      const paused = new Map<string, string[]>();
      const incomingIds = new Set(next.lots.map((lot) => lot.sourceLotId));
      for (const lot of trackedLots) {
        if (lot.sourceListed && lot.sourceLotId && !incomingIds.has(lot.sourceLotId)) {
          await tx.update(tenderLots).set({ sourceListed: false }).where(lotFilter(lot.id));
        }
      }
      for (const lot of next.lots) {
        const prior = bySourceId.get(lot.sourceLotId) ?? legacyByNumber.get(lot.lotNumber);
        // Temporarily release the active number when two lots swap labels.
        if (prior?.sourceListed && prior.lotNumber !== lot.lotNumber) {
          await tx.update(tenderLots).set({ sourceListed: false }).where(lotFilter(prior.id));
        }
      }
      for (const lot of next.lots) {
        const previous = bySourceId.get(lot.sourceLotId) ?? legacyByNumber.get(lot.lotNumber);
        const dates = officialDates(lot);
        const fields = { ...dates, sourceLotId: lot.sourceLotId, sourceListed: true, lotNumber: lot.lotNumber, title: lot.title };
        const [savedLot] = previous
          ? await tx.update(tenderLots).set(fields).where(lotFilter(previous.id)).returning()
          : await tx.insert(tenderLots).values({ organizationId, noticeId, ...fields }).returning();
        bySourceId.set(lot.sourceLotId, savedLot);
        if (next.cancelled || lot.cancelled) {
          paused.set(savedLot.id, await cancelLot(tx, savedLot, new Date(next.updatedAt)));
        } else if (previous && canTransitionLot(savedLot.status, "cancelled") &&
          Object.values(dateFields).some((key) => previous[key]?.getTime() !== dates[key]?.getTime())) {
          affected.set(savedLot.id, await rescheduleTasks(tx, savedLot, detectedAt, {
            procedure: next.procedure, submissionChanged: previous.sourceSubmissionAt?.getTime() !==
              savedLot.sourceSubmissionAt?.getTime(),
          }));
        }
      }
      if (next.cancelled) {
        for (const lot of trackedLots.filter((item) => !item.sourceLotId || !incomingIds.has(item.sourceLotId))) {
          if (!paused.has(lot.id)) paused.set(lot.id, await cancelLot(tx, lot, new Date(next.updatedAt)));
        }
      }

      function affectedTaskIds(change: SourceChange, lotId: string | null) {
        if (change.field === "cancelled" && change.newValue === true) {
          return lotId ? paused.get(lotId) ?? [] : [...new Set([...paused.values()].flat())].sort();
        }
        return lotId && lotDateFields.some((date) => date === change.field) ? affected.get(lotId) ?? [] : [];
      }
      const changes = differences.length === 0 ? [] : await tx.insert(sourceChanges).values(differences.map((change) => {
        const lotId = change.sourceLotId ? bySourceId.get(change.sourceLotId)?.id ?? null : null;
        return {
          ...change, organizationId, noticeId, snapshotId: saved.id, lotId, detectedAt,
          affectedTaskIds: affectedTaskIds(change, lotId),
        };
      })).returning();
      await writeCheck(tx, noticeId, stored, detectedAt, { snapshotId: saved.id });
      return { disposition: "applied", snapshotId: saved.id, changes };
    });
  }

  return { applySourceChanges, getSourceState, listSourceChanges, recordSourceCheckFailure };
}
