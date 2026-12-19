import { and, eq, isNull } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { dossierDocuments, lotObservations, lotParticipationPlans, lotRequiredDocuments } from "../../db/schema";
import type { PlanConnection } from "./plan-repository";
import { evaluatePackageReadiness, submissionDeadline } from "./plan";
import type { TenderLot } from "./types";

// The plan holds the open interval. Keep closed intervals to reconstruct readiness at any internal cutoff.
export async function observeReadiness<Driver extends PgQueryResultHKT>(
  tx: PlanConnection<Driver>, lot: TenderLot, zone: string, at: Date,
) {
  const { id: lotId, organizationId } = lot;
  const filter = and(eq(lotParticipationPlans.organizationId, organizationId), eq(lotParticipationPlans.lotId, lotId));
  const [plan] = await tx.select().from(lotParticipationPlans).where(filter);
  if (!plan) return false;
  const docs = await tx.select().from(lotRequiredDocuments).where(and(eq(lotRequiredDocuments.organizationId, organizationId),
    eq(lotRequiredDocuments.lotId, lotId)));
  const dossier = await tx.select().from(dossierDocuments).where(eq(dossierDocuments.organizationId, organizationId)).for("share");
  const { ready } = evaluatePackageReadiness(docs, dossier, submissionDeadline(lot), zone, plan.checklistConfirmedAt);
  if (Boolean(plan.packageReadyAt) !== ready) {
    if (plan.packageReadyAt) await tx.insert(lotObservations).values({
      organizationId, lotId, kind: "ready_interval", occurredAt: plan.packageReadyAt, endedAt: at,
    });
    await tx.update(lotParticipationPlans).set({ packageReadyAt: ready ? at : null }).where(filter);
  }
  return ready;
}

export async function observeSecurity<Driver extends PgQueryResultHKT>(
  tx: PlanConnection<Driver>, lot: TenderLot, kind: "bid_security" | "contract_security",
  confirmed: boolean, occurredAt: Date,
) {
  const { id: lotId, organizationId } = lot;
  const filter = and(eq(lotObservations.organizationId, organizationId), eq(lotObservations.lotId, lotId),
    eq(lotObservations.kind, kind), isNull(lotObservations.endedAt));
  if (!confirmed) {
    await tx.update(lotObservations).set({ endedAt: new Date() }).where(filter);
  } else if (!(await tx.select().from(lotObservations).where(filter)).length) {
    await tx.insert(lotObservations).values({ organizationId, lotId, kind, occurredAt });
  }
}
