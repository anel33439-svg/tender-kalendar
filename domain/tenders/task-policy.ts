import type { LotTask } from "./plan";
import type { LotStatus, TenderLot } from "./types";

export const preSubmissionStatuses: ReadonlySet<LotStatus> = new Set([
  "found", "assessment", "awaiting_decision", "participating", "preparation", "ready",
]);
export const activeLot = (lot: TenderLot) => lot.sourceListed &&
  !(["lost", "rejected", "contract_signed", "declined", "cancelled", "archived"] as LotStatus[]).includes(lot.status);
export const openTask = (status: string, state: string) =>
  !["done", "not_participating"].includes(status) && state !== "satisfied_by_dossier";

export function taskActive(lot: TenderLot, task: LotTask) {
  if (!activeLot(lot) || !openTask(task.status, task.scheduleState)) return false;
  if (task.anchor?.startsWith("contract")) return lot.status === "won";
  if (task.anchor === "procedure") return ["submitted", "procedure"].includes(lot.status);
  if (task.key === "bid_security" && ["not_required", "guarantee_issued", "deposit_transferred"].includes(lot.bidSecurityStatus)) return false;
  return preSubmissionStatuses.has(lot.status);
}

export function taskTiming(task: LotTask) {
  const internal = task.manualDeadlineAt ?? task.internalDeadlineAt;
  const official = task.officialDeadlineAt;
  const capped = official && (!internal || official <= internal);
  const effective = capped ? official : internal;
  const postponed = !capped && task.manualDeadlineAt &&
    (!task.internalDeadlineAt || task.manualDeadlineAt > task.internalDeadlineAt);
  return { internal, effective, start: postponed ? null : task.plannedStartAt,
    critical: task.scheduleState === "critical_insufficient_time" && !postponed,
    missingDate: !effective && task.scheduleState === "awaiting_date" };
}
