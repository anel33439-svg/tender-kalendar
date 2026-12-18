import { and, eq } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { z } from "zod";
import type * as schema from "../../db/schema";
import { auditLog } from "../../db/schema/audit";
import { lotReadinessOverrides } from "../../db/schema/documents";
import { lotParticipationPlans } from "../../db/schema/tasks";
import { tenderLots, tenderNotices } from "../../db/schema/tenders";
import type { SpecialistSession } from "../../lib/auth-config";
import { createSourceOperations } from "../sources/apply-change";
import { createDashboardRepository } from "./dashboard-repository";
import { createPlanRepository } from "./plan-repository";
import {
  lotBidSecurityStatuses, lotDocumentStatuses, lotPlanStatuses,
  tenderLaws, tenderPlatforms, tenderProcedures, tenderSources,
} from "./types";
import type { CreateLotInput, CreateNoticeInput, LotReadinessInput, LotTransition, TenderLot, TenderNotice } from "./types";
import { resolveLotTransition, TenderWorkflowError } from "./workflow";
import { recordLotTransition } from "./workflow-store";

const id = z.uuid();
const boundedText = (max: number) => z.string().trim().min(1).max(max).refine((value) => !value.includes("\0"));
const webUrl = boundedText(2048).refine((value) => {
  const url = URL.parse(value);
  return url !== null && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
});
const createNoticeInput = z.object({
  source: z.enum(tenderSources),
  sourceReference: boundedText(128).nullish(),
  sourceUrl: webUrl.nullish(),
  title: boundedText(500),
  customerName: boundedText(500).nullish(),
  law: z.enum(tenderLaws),
  procedure: z.enum(tenderProcedures),
  platform: z.enum(tenderPlatforms).nullish(),
  platformUrl: webUrl.nullish(),
}).refine((input) => input.source !== "eis" || input.sourceReference != null);

const sourceDateFields = {
  sourceSubmissionAt: z.date().nullish(),
  sourceProcedureAt: z.date().nullish(),
  sourceBidSecurityAt: z.date().nullish(),
  sourceContractSecurityAt: z.date().nullish(),
  sourceContractSigningAt: z.date().nullish(),
};
const sourceDateKeys = Object.keys(sourceDateFields) as (keyof typeof sourceDateFields)[];
const createLotInput = z.object({
  noticeId: id,
  title: boundedText(500),
  lotNumber: boundedText(128).nullish(),
  ...sourceDateFields,
  manualSubmissionAt: z.date().nullish(),
  manualProcedureAt: z.date().nullish(),
  manualBidSecurityAt: z.date().nullish(),
  manualContractSecurityAt: z.date().nullish(),
  manualContractSigningAt: z.date().nullish(),
});
const lotReadinessInput = z.object({
  planStatus: z.enum(lotPlanStatuses).optional(),
  documentReadiness: z.enum(lotDocumentStatuses).optional(),
  bidSecurityStatus: z.enum(lotBidSecurityStatuses).optional(),
}).refine((input) => Object.values(input).some((value) => value !== undefined));

function parseInput<Shape extends z.ZodType>(shape: Shape, input: unknown): z.output<Shape> {
  const parsed = shape.safeParse(input);
  if (!parsed.success) throw new TenderWorkflowError("invalid_input");
  return parsed.data;
}

type TenderConnection<Driver extends PgQueryResultHKT> =
  Pick<PgDatabase<Driver, typeof schema>, "select" | "insert" | "update">;

/** Bound by the application DB boundary to a current membership and its transaction. */
export function createTenderRepository<Driver extends PgQueryResultHKT>(
  { userId, organizationId }: SpecialistSession,
  withMembership: <Result>(operation: (tx: TenderConnection<Driver>) => Promise<Result>) => Promise<Result>,
) {
  const plans = createPlanRepository<Driver>(organizationId, withMembership);
  const sources = createSourceOperations<Driver>({ userId, organizationId }, withMembership);
  const dashboard = createDashboardRepository<Driver>(organizationId, withMembership);
  function noticeFilter(noticeId: string) {
    return and(eq(tenderNotices.organizationId, organizationId), eq(tenderNotices.id, parseInput(id, noticeId)));
  }

  function lotFilter(lotId: string) {
    return and(eq(tenderLots.organizationId, organizationId), eq(tenderLots.id, parseInput(id, lotId)));
  }

  async function writeLotAudit(tx: TenderConnection<Driver>, lotId: string) {
    await tx.insert(auditLog).values({
      organizationId, userId, action: "lot.update", objectType: "lot", objectId: lotId,
    });
  }

  function createNotice(input: CreateNoticeInput): Promise<TenderNotice> {
    return withMembership(async (tx) => {
      const data = parseInput(createNoticeInput, input);
      const [notice] = await tx.insert(tenderNotices).values({ ...data, organizationId }).onConflictDoNothing({
        target: [tenderNotices.organizationId, tenderNotices.source, tenderNotices.sourceReference],
      }).returning();
      if (!notice) throw new TenderWorkflowError("conflict");
      return notice;
    });
  }

  function createLot(input: CreateLotInput): Promise<TenderLot> {
    return withMembership(async (tx) => {
      const data = parseInput(createLotInput, input);
      const [notice] = await tx.select({ source: tenderNotices.source })
        .from(tenderNotices).where(noticeFilter(data.noticeId)).for("key share");
      if (!notice) throw new TenderWorkflowError("not_found");
      if (notice.source === "manual" && sourceDateKeys.some((key) => data[key] != null)) {
        throw new TenderWorkflowError("invalid_input");
      }
      const [lot] = await tx.insert(tenderLots).values({ ...data, organizationId }).onConflictDoNothing().returning();
      if (!lot) throw new TenderWorkflowError("conflict");
      return lot;
    });
  }

  function createManualTender(input: CreateNoticeInput, rows: Omit<CreateLotInput, "noticeId">[]) {
    return withMembership(async (tx) => {
      const data = parseInput(createNoticeInput, { ...input, source: "manual" });
      if (rows.length < 1 || rows.length > 20) throw new TenderWorkflowError("invalid_input");
      const [notice] = await tx.insert(tenderNotices).values({ ...data, organizationId }).onConflictDoNothing().returning();
      if (!notice) throw new TenderWorkflowError("conflict");
      const lots = rows.map((row) => {
        const lot = parseInput(createLotInput, { ...row, noticeId: notice.id });
        if (sourceDateKeys.some((key) => lot[key] != null)) throw new TenderWorkflowError("invalid_input");
        return { ...lot, organizationId };
      });
      const savedLots = await tx.insert(tenderLots).values(lots).onConflictDoNothing().returning();
      if (savedLots.length !== lots.length) throw new TenderWorkflowError("conflict");
      return { notice, lots: savedLots };
    });
  }

  function getNotice(noticeId: string): Promise<TenderNotice | null> {
    return withMembership(async (tx) => {
      const [notice] = await tx.select().from(tenderNotices).where(noticeFilter(noticeId));
      return notice ?? null;
    });
  }

  function getLot(lotId: string): Promise<TenderLot | null> {
    return withMembership(async (tx) => {
      const [lot] = await tx.select().from(tenderLots).where(lotFilter(lotId));
      return lot ?? null;
    });
  }

  function runTransition(lotId: string, transition: LotTransition, overrideReason?: string): Promise<TenderLot> {
    return withMembership(async (tx) => {
      const filter = lotFilter(lotId);
      const [lot] = await tx.select().from(tenderLots).where(filter).for("update");
      if (!lot) throw new TenderWorkflowError("not_found");
      // An explicit submission exception may advance directly from preparation.
      const permittingException = overrideReason !== undefined && lot.status === "preparation" && transition.to === "submitted";
      const resolved = resolveLotTransition(permittingException ? "ready" : lot.status, transition);
      const { to, occurredAt } = resolved;
      let documentReadiness: TenderLot["documentReadiness"] | undefined;
      if (to === "ready" || to === "submitted") {
        const { ready } = await plans.packageReadiness(tx, lot);
        documentReadiness = ready ? "ready" : "incomplete";
        if (!ready && overrideReason === undefined) throw new TenderWorkflowError("package_incomplete");
        if (!ready) {
          const [override] = await tx.insert(lotReadinessOverrides).values({
            organizationId, lotId, recordedByUserId: userId, occurredAt, reason: overrideReason!,
          }).returning({ id: lotReadinessOverrides.id });
          await tx.insert(auditLog).values({
            organizationId, userId, action: "readiness.override", objectType: "readiness_override", objectId: override.id,
          });
        }
        if (ready && permittingException) throw new TenderWorkflowError("invalid_transition");
      }
      const [updated] = await tx.update(tenderLots).set({ status: to, documentReadiness }).where(filter).returning();
      await recordLotTransition(tx, { organizationId, userId }, lotId, lot.status, resolved);
      if (to === "declined") await plans.closePreliminary(tx, lotId);
      return updated;
    });
  }

  function transitionLot(lotId: string, transition: LotTransition): Promise<TenderLot> {
    return runTransition(lotId, transition);
  }

  async function submitLot(lotId: string, input: { occurredAt: Date; overrideReason?: string }): Promise<TenderLot> {
    const parsed = parseInput(z.object({ occurredAt: z.date(), overrideReason: z.string().optional() }), input);
    const reason = parsed.overrideReason === undefined ? undefined : boundedText(1000).safeParse(parsed.overrideReason);
    if (reason && !reason.success) throw new TenderWorkflowError("reason_required");
    return runTransition(lotId, { to: "submitted", occurredAt: parsed.occurredAt }, reason?.data);
  }

  function updateLotReadiness(lotId: string, input: LotReadinessInput): Promise<TenderLot> {
    return withMembership(async (tx) => {
      const readiness = parseInput(lotReadinessInput, input);
      const filter = lotFilter(lotId);
      const [lot] = await tx.select({ id: tenderLots.id }).from(tenderLots).where(filter).for("update");
      if (!lot) throw new TenderWorkflowError("not_found");
      if (readiness.documentReadiness !== undefined || readiness.planStatus !== undefined) {
        const [plan] = await tx.select({ id: lotParticipationPlans.id }).from(lotParticipationPlans)
          .where(and(eq(lotParticipationPlans.organizationId, organizationId), eq(lotParticipationPlans.lotId, lotId)));
        // The Task 5 summary is a fallback for lots created without a plan.
        if (plan) throw new TenderWorkflowError("invalid_input");
      }
      const [updated] = await tx.update(tenderLots).set(readiness).where(filter).returning();
      await writeLotAudit(tx, lotId);
      return updated;
    });
  }

  return { createNotice, createLot, getNotice, getLot, transitionLot, updateLotReadiness, submitLot,
    ...plans.operations, ...sources, ...dashboard, createManualTender };
}
