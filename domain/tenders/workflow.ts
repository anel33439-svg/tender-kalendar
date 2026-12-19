import { z } from "zod";
import { lotStatuses, maxReasonLength } from "./types";
import type { DecisionKind, LotStatus, LotTransition } from "./types";

const allowedTransitions: Record<LotStatus, readonly LotStatus[]> = {
  found: ["assessment", "cancelled"],
  assessment: ["awaiting_decision", "cancelled"],
  awaiting_decision: ["participating", "declined", "assessment", "cancelled"],
  participating: ["preparation", "cancelled"],
  preparation: ["ready", "cancelled"],
  ready: ["submitted", "cancelled"],
  submitted: ["procedure", "cancelled"],
  procedure: ["won", "lost", "rejected", "cancelled"],
  won: ["contract_signed", "cancelled"],
  lost: ["archived"],
  rejected: ["archived"],
  contract_signed: ["archived"],
  declined: ["archived"],
  cancelled: ["archived"],
  archived: [],
};

const transitionsWithDecision: Partial<Record<LotStatus, DecisionKind>> = {
  participating: "participating",
  declined: "declined",
  assessment: "needs_information",
};
const transitionInput = z.object({
  to: z.enum(lotStatuses),
  occurredAt: z.date(),
  incompletePackage: z.boolean().optional(),
  reason: z.string().trim().max(maxReasonLength).refine((reason) => !reason.includes("\0")).nullish(),
});

const errorMessages = {
  invalid_input: "Invalid tender input",
  invalid_transition: "This lot transition is not available",
  reason_required: "A reason is required for this outcome",
  package_incomplete: "The required submission package is incomplete",
  not_found: "Tender record not found",
  conflict: "A tender record with this reference already exists",
  storage_failure: "Unable to complete the tender operation",
};

export class TenderWorkflowError extends Error {
  constructor(readonly code: keyof typeof errorMessages) {
    super(errorMessages[code]);
    this.name = "TenderWorkflowError";
  }
}

export const canTransitionLot = (from: LotStatus, to: LotStatus) => allowedTransitions[from].includes(to);

export function resolveLotTransition(from: LotStatus, transition: LotTransition) {
  const parsed = transitionInput.safeParse(transition);
  if (!parsed.success) throw new TenderWorkflowError("invalid_input");
  const { to, occurredAt } = parsed.data;
  const reason = parsed.data.reason || null;
  if (!canTransitionLot(from, to)) throw new TenderWorkflowError("invalid_transition");
  if ((to === "declined" || to === "rejected") && reason === null) {
    throw new TenderWorkflowError("reason_required");
  }
  const decision = from === "awaiting_decision" ? transitionsWithDecision[to] ?? null : null;
  return { to, occurredAt, reason, decision, incompletePackage: to === "rejected" ? parsed.data.incompletePackage : undefined };
}
