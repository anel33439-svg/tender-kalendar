import type { lotRequiredDocuments, dossierDocuments } from "../../db/schema/documents";
import type { lotParticipationPlans, lotTaskDependencies, lotTasks } from "../../db/schema/tasks";
import type { BusinessCalendar } from "../calendar/business-calendar";
import { calculateLatestStart } from "../calendar/schedule";
import { evaluateDocumentReadiness } from "../documents/readiness";
import type { ReadinessResult } from "../documents/readiness";
import type { TaskRule } from "../documents/templates";
import type { TenderLot } from "./types";

export type LotTask = typeof lotTasks.$inferSelect;
export type LotRequiredDocument = typeof lotRequiredDocuments.$inferSelect;
export type DossierDocument = typeof dossierDocuments.$inferSelect;
export type ParticipationPlan = typeof lotParticipationPlans.$inferSelect & {
  tasks: LotTask[];
  dependencies: (typeof lotTaskDependencies.$inferSelect)[];
  documents: LotRequiredDocument[];
};
export interface FeasibilityResult {
  warnings: LotTask[];
  awaitingSubmissionDate: boolean;
}

export const submissionDeadline = (lot: TenderLot) => lot.sourceSubmissionAt ?? lot.manualSubmissionAt;

export function taskDates(lot: TenderLot, anchor: TaskRule["anchor"]): [official: Date | null, manual: Date | null] {
  switch (anchor) {
    case "submission": return [lot.sourceSubmissionAt, lot.manualSubmissionAt];
    case "bid_security": {
      if (lot.sourceBidSecurityAt || lot.manualBidSecurityAt) {
        return [lot.sourceBidSecurityAt, lot.manualBidSecurityAt];
      }
      return [lot.sourceSubmissionAt, lot.manualSubmissionAt];
    }
    case "procedure": return [lot.sourceProcedureAt, lot.manualProcedureAt];
    case "contract_security": return [lot.sourceContractSecurityAt, lot.manualContractSecurityAt];
    case "contract_signing": return [lot.sourceContractSigningAt, lot.manualContractSigningAt];
  }
}

export function scheduleTasks(rules: TaskRule[], lot: TenderLot, calendar: BusinessCalendar, now: Date,
  overrides: ReadonlyMap<string, Date | null> = new Map()) {
  type Schedule = Pick<LotTask, "officialDeadlineAt" | "internalDeadlineAt" | "plannedStartAt" | "scheduleState">;
  const successors = new Map<string, TaskRule[]>();
  for (const rule of rules) {
    for (const key of rule.prerequisites) {
      const next = successors.get(key) ?? [];
      next.push(rule);
      successors.set(key, next);
    }
  }
  const schedules = new Map<string, Schedule>();
  function schedule(rule: TaskRule): Schedule {
    const previous = schedules.get(rule.key);
    if (previous) return previous;
    const [officialDeadlineAt, manual] = taskDates(lot, rule.anchor);
    // A manual date can shorten the work window. An official deadline always caps it.
    let internalDeadlineAt = manual ?? officialDeadlineAt;
    if (officialDeadlineAt && internalDeadlineAt && officialDeadlineAt < internalDeadlineAt) {
      internalDeadlineAt = officialDeadlineAt;
    }
    const eventDeadlineAt = internalDeadlineAt;
    for (const successor of successors.get(rule.key) ?? []) {
      const next = schedule(successor);
      const override = overrides.get(successor.key);
      const limit = override && next.officialDeadlineAt && next.officialDeadlineAt < override ? next.officialDeadlineAt : override;
      const handoff = next.plannedStartAt ?? limit ?? next.internalDeadlineAt;
      if (internalDeadlineAt && handoff && handoff < internalDeadlineAt) internalDeadlineAt = handoff;
    }
    let plannedStartAt: Date | null = null;
    let scheduleState: Schedule["scheduleState"] = internalDeadlineAt ? "unconfigured" : "awaiting_date";
    const override = overrides.get(rule.key);
    let effectiveDeadline = override ?? internalDeadlineAt;
    if (officialDeadlineAt && effectiveDeadline && officialDeadlineAt < effectiveDeadline) effectiveDeadline = officialDeadlineAt;
    if (effectiveDeadline && rule.duration) {
      // Work must fit before the handoff. An event-anchored reminder can be
      // pulled forward by a handoff, but does not reserve extra days of work.
      const anchor = override ? effectiveDeadline : rule.durationBasis === "anchor_offset" ? eventDeadlineAt ?? effectiveDeadline : effectiveDeadline;
      const result = calculateLatestStart({ anchor, duration: rule.duration, calendar, now });
      plannedStartAt = result.latestStart > effectiveDeadline ? effectiveDeadline : result.latestStart;
      scheduleState = plannedStartAt < now ? "critical_insufficient_time"
        : plannedStartAt.getTime() === now.getTime() ? "due" : "normal";
    }
    const result = { officialDeadlineAt, internalDeadlineAt, plannedStartAt, scheduleState };
    schedules.set(rule.key, result);
    return result;
  }

  return rules.map((rule) => ({
    key: rule.key, title: rule.title, anchor: rule.anchor, executorRole: rule.executorRole,
    durationAmount: rule.duration?.amount ?? null, durationUnit: rule.duration?.unit ?? null,
    durationBasis: rule.durationBasis ?? "work", ...schedule(rule),
  }));
}

export function dossierReadiness(
  entries: DossierDocument[], submissionAt: Date | null, timezone: string, ruleMaxAge?: number | null,
): ReadinessResult {
  const results = entries.map((entry) => evaluateDocumentReadiness({
    ...entry, submissionAt, timezone,
    present: Boolean(entry.externalUrl),
    maxAgeDays: ruleMaxAge == null ? entry.maxAgeDays
      : Math.min(ruleMaxAge, entry.maxAgeDays ?? ruleMaxAge),
  }));
  if (results.includes("ready")) return "ready";
  if (results.includes("unknown_expiry")) return "unknown_expiry";
  return results.includes("expires_before_submission") ? "expires_before_submission" : "absent";
}

export function checklistDocumentReadiness(
  required: LotRequiredDocument, dossier: DossierDocument[], submissionAt: Date | null, timezone: string,
): ReadinessResult {
  if (required.status === "not_applicable") return evaluateDocumentReadiness({
    submissionAt, timezone, present: false, notApplicable: required.comment ?? "",
  });
  if (required.kind !== "dossier") {
    if (required.status !== "ready") return "absent";
    return required.maxAgeDays === null ? "ready" : "unknown_expiry";
  }
  if (required.status === "needs_correction" || required.status === "in_review" || required.status === "in_progress") {
    return "absent";
  }
  const entries = dossier.filter((entry) =>
    entry.type === required.dossierType && (!required.dossierDocumentId || entry.id === required.dossierDocumentId));
  return dossierReadiness(entries, submissionAt, timezone, required.maxAgeDays);
}

export function evaluatePackageReadiness(
  checklist: LotRequiredDocument[], dossier: DossierDocument[], submissionAt: Date | null,
  timezone: string, checklistConfirmedAt: Date | null,
) {
  const documents = checklist.map((entry) => ({
    ...entry, readiness: checklistDocumentReadiness(entry, dossier, submissionAt, timezone),
  }));
  const ready = Boolean(checklistConfirmedAt) && Boolean(submissionAt) && documents
    .filter((entry) => entry.required && entry.stage === "submission")
    .every((entry) => entry.readiness === "ready" || entry.readiness === "not_applicable");
  return { ready, checklistConfirmedAt, documents };
}
