import type { lotAssessments, tenderLots, tenderNotices } from "../../db/schema/tenders";

export const tenderLaws = ["44_fz", "223_fz"] as const;
export const tenderProcedures = [
  "electronic_auction", "electronic_request_for_quotations", "electronic_competition",
] as const;
export const tenderSources = ["eis", "manual"] as const;
export const tenderPlatforms = ["sberbank_ast", "rts_tender", "roseltorg"] as const;
export const lotStatuses = [
  "found", "assessment", "awaiting_decision", "participating", "preparation", "ready",
  "submitted", "procedure", "won", "lost", "rejected", "contract_signed",
  "declined", "cancelled", "archived",
] as const;
export const decisionKinds = ["participating", "declined", "needs_information"] as const;
export const lotPlanStatuses = ["not_generated", "generated"] as const;
export const lotDocumentStatuses = ["not_checked", "incomplete", "ready"] as const;
export const lotBidSecurityStatuses = [
  "not_started", "not_required", "bank_guarantee_in_progress", "guarantee_issued", "deposit_transferred",
] as const;
export const maxReasonLength = 1000;
export const technicalFeasibilities = ["feasible", "conditional", "not_feasible"] as const;
export const assessmentExecutorRoles = ["engineer", "specialist"] as const;
export const securityMethods = ["deposit", "guarantee", "not_required"] as const;
export const maxAssessmentAmountMinor = 100_000_000_000_000;
export const minMarginBasisPoints = -100_000;

export type LotStatus = (typeof lotStatuses)[number];
export type DecisionKind = (typeof decisionKinds)[number];
export type TenderNotice = typeof tenderNotices.$inferSelect;
export type TenderLot = typeof tenderLots.$inferSelect;
export type TenderAssessment = typeof lotAssessments.$inferSelect;
export type CreateNoticeInput = Omit<typeof tenderNotices.$inferInsert, "id" | "organizationId">;
export type CreateLotInput = Omit<typeof tenderLots.$inferInsert,
  "id" | "organizationId" | "status" | "sourceLotId" | "sourceListed" | keyof LotReadinessInput
>;
export type LotReadinessInput = Partial<Pick<TenderLot, "planStatus" | "documentReadiness" | "bidSecurityStatus">>;

export interface LotTransition {
  to: LotStatus;
  occurredAt: Date;
  reason?: string | null;
  incompletePackage?: boolean;
}
