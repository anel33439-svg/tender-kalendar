"use server";

import { Temporal } from "@js-temporal/polyfill";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { dashboardAccess } from "@/lib/dashboard-access";
import {
  assessmentExecutorRoles, lotBidSecurityStatuses, lotStatuses, securityMethods,
  technicalFeasibilities, tenderLaws, tenderPlatforms, tenderProcedures,
} from "@/domain/tenders/types";
import { lotMilestones } from "@/components/tenders/labels";
import { documentStatuses, executorRoles, taskStatuses } from "@/domain/documents/templates";
import { TenderWorkflowError } from "@/domain/tenders/workflow";

type State = { error?: string };
const messages = {
  invalid_input: "Проверьте заполненные поля, даты и ссылки.",
  invalid_transition: "Состояние лота уже изменилось. Обновите страницу.",
  reason_required: "Укажите причину и повторите действие.",
  package_incomplete: "Проверьте обязательные документы и подтвердите комплектность.",
  not_found: "Запись недоступна. Вернитесь к списку тендеров.",
  conflict: "Проверьте номер закупки и лотов: такая запись уже есть.",
  storage_failure: "Данные не сохранились. Попробуйте ещё раз.",
};
const value = (form: FormData, key: string) => {
  const field = form.get(key);
  return typeof field === "string" ? field.trim() : "";
};
const optional = (form: FormData, key: string) => value(form, key) || null;
const datetimeSchema = z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?$/);
function localInstant(value: string, zone: string) {
  if (!value) return null;
  return new Date(Temporal.PlainDateTime.from(datetimeSchema.parse(value))
    .toZonedDateTime(zone, { disambiguation: "reject" }).epochMilliseconds);
}
function scaledDecimal(text: string) {
  if (!text) return null;
  const value = z.string().regex(/^-?\d{1,13}(?:[.,]\d{1,2})?$/).parse(text);
  return Math.round(Number(value.replace(",", ".")) * 100);
}
function describe(error: unknown): State {
  if (error instanceof TenderWorkflowError) return { error: messages[error.code] };
  if (error instanceof z.ZodError || error instanceof RangeError) return { error: messages.invalid_input };
  return { error: messages.storage_failure };
}
function refresh(lotId?: string) {
  revalidatePath("/attention");
  revalidatePath("/tenders");
  revalidatePath("/calendar");
  if (lotId) revalidatePath("/tenders/" + lotId);
}

export async function addTender(_previous: State, form: FormData): Promise<State> {
  const { scope, organization } = await dashboardAccess();
  const lotCount = Number(value(form, "lotCount"));
  let lotIds: string[];
  try {
    if (!Number.isInteger(lotCount) || lotCount < 1 || lotCount > 20) throw new TenderWorkflowError("invalid_input");
    const rows = Array.from({ length: lotCount }, (_, index) => {
      const field = (key: string) => value(form, `lot-${index}-${key}`);
      const date = (key: string) => localInstant(field(key), organization.timezone);
      return {
        lotNumber: field("number"), title: field("title"),
        manualSubmissionAt: date("submission"), manualBidSecurityAt: date("bid-security"),
        manualProcedureAt: date("procedure"), manualContractSecurityAt: date("contract-security"),
        manualContractSigningAt: date("contract-signing"),
      };
    });
    const platform = optional(form, "platform");
    const { lots } = await scope.createManualTender({
      source: "manual", title: value(form, "title"), customerName: optional(form, "customer"),
      sourceReference: optional(form, "reference"), law: z.enum(tenderLaws).parse(value(form, "law")),
      procedure: z.enum(tenderProcedures).parse(value(form, "procedure")),
      platform: platform ? z.enum(tenderPlatforms).parse(platform) : null,
      platformUrl: optional(form, "platformUrl"),
    }, rows);
    lotIds = lots.map(({ id }) => id);
  } catch (error) {
    return describe(error);
  }
  // Creation has committed. A transient calculation failure must not encourage duplicate entry.
  const results = await Promise.allSettled(lotIds.map((id) => scope.generateFeasibilityCheck(id, new Date())));
  refresh();
  redirect(results.some(({ status }) => status === "rejected") ? "/tenders?check=1" : "/tenders");
}

export async function changeLot(lotId: string, operation: string, _previous: State, form: FormData): Promise<State> {
  const { scope, organization } = await dashboardAccess();
  try {
    switch (operation) {
      case "generate": {
        const lot = await scope.getLot(lotId);
        if (!lot) throw new TenderWorkflowError("not_found");
        const notice = await scope.getNotice(lot.noticeId);
        const templates = await scope.listProcedureTemplates();
        const template = templates.find(({ procedure }) => procedure === notice?.procedure);
        if (!template) throw new TenderWorkflowError("not_found");
        await scope.generateParticipationPlan(lotId, template.id);
        await scope.transitionLot(lotId, { to: "preparation", occurredAt: new Date() });
        break;
      }
      case "feasibility":
        await scope.generateFeasibilityCheck(lotId, new Date());
        break;
      case "submit_override": {
        const reason = value(form, "reason");
        if (!reason) throw new TenderWorkflowError("reason_required");
        await scope.submitLot(lotId, {
          occurredAt: localInstant(value(form, "occurred"), organization.timezone) ?? new Date(),
          overrideReason: reason,
        });
        break;
      }
      case "returned":
        await scope.recordReturn(lotId, {
          occurredAt: localInstant(value(form, "occurred"), organization.timezone) ?? new Date(),
          incompletePackage: z.enum(["incomplete", "other"]).parse(value(form, "category")) === "incomplete",
          reason: value(form, "reason"),
        });
        break;
      case "security":
        await scope.updateLotReadiness(lotId, {
          occurredAt: localInstant(value(form, "occurred"), organization.timezone) ?? new Date(),
          bidSecurityStatus: z.enum(lotBidSecurityStatuses).parse(value(form, "status")),
        });
        break;
      case "checklist":
        await scope.confirmLotChecklist(lotId);
        break;
      case "requirement":
        await scope.addLotRequirement(lotId, value(form, "title"));
        break;
      default:
        await scope.transitionLot(lotId, {
          to: z.enum(lotStatuses).parse(operation),
          incompletePackage: operation === "rejected" ?
            z.enum(["incomplete", "other"]).parse(value(form, "category")) === "incomplete" : undefined,
          occurredAt: localInstant(value(form, "occurred"), organization.timezone) ?? new Date(),
          reason: optional(form, "reason"),
        });
    }
  } catch (error) {
    return describe(error);
  }
  refresh(lotId);
  return {};
}

export async function saveDocument(lotId: string, documentId: string, _previous: State, form: FormData): Promise<State> {
  const { scope } = await dashboardAccess();
  try {
    await scope.updateLotDocument(lotId, documentId, {
      status: z.enum(documentStatuses).parse(value(form, "status")), comment: optional(form, "comment"),
      externalUrl: optional(form, "externalUrl"), dossierDocumentId: form.has("dossierDocumentId") ? optional(form, "dossierDocumentId") : undefined,
    });
  } catch (error) {
    return describe(error);
  }
  refresh(lotId);
  return {};
}

export async function saveTask(lotId: string, taskId: string, _previous: State, form: FormData): Promise<State> {
  const { scope, organization } = await dashboardAccess();
  try {
    const role = optional(form, "role");
    await scope.updatePlanTask(lotId, taskId, {
      occurredAt: localInstant(value(form, "occurred"), organization.timezone) ?? undefined,
      status: z.enum(taskStatuses).exclude(["not_participating"]).parse(value(form, "status")),
      executorRole: role ? z.enum(executorRoles).parse(role) : null,
      executorLabel: optional(form, "executor"), comment: optional(form, "comment"),
      manualDeadlineAt: localInstant(value(form, "deadline"), organization.timezone),
    });
  } catch (error) {
    return describe(error);
  }
  refresh(lotId);
  return {};
}

export async function acknowledgeChange(lotId: string, changeId: string): Promise<State> {
  const { scope } = await dashboardAccess();
  try {
    await scope.reviewSourceChange(z.uuid().parse(changeId));
  } catch (error) {
    return describe(error);
  }
  refresh(lotId);
  return {};
}

export async function saveLotMilestone(
  lotId: string, field: (typeof lotMilestones)[number]["manual"], _previous: State, form: FormData,
): Promise<State> {
  const { scope, organization } = await dashboardAccess();
  try {
    const date = form.get("date");
    if (!lotMilestones.some(({ manual }) => manual === field) || typeof date !== "string") {
      throw new TenderWorkflowError("invalid_input");
    }
    await scope.updateLotMilestones(lotId, { [field]: localInstant(date.trim(), organization.timezone) });
  } catch (error) {
    return describe(error);
  }
  refresh(lotId);
  return {};
}

export async function saveLotAssessment(lotId: string, _previous: State, form: FormData): Promise<State> {
  const { scope } = await dashboardAccess();
  try {
    await scope.saveLotAssessment(lotId, {
      technicalFeasibility: z.enum(technicalFeasibilities).nullable().parse(optional(form, "feasibility")),
      executorRole: z.enum(assessmentExecutorRoles).parse(value(form, "executorRole")),
      documentationReviewed: form.get("documentationReviewed") === "on",
      initialPriceMinor: scaledDecimal(value(form, "initialPrice")),
      estimatedCostMinor: scaledDecimal(value(form, "estimatedCost")),
      estimatedMarginBps: scaledDecimal(value(form, "estimatedMargin")),
      bidSecurityAmountMinor: scaledDecimal(value(form, "securityAmount")),
      bidSecurityMethod: z.enum(securityMethods).nullable().parse(optional(form, "securityMethod")),
      keyRisks: optional(form, "keyRisks"),
    });
  } catch (error) {
    return describe(error);
  }
  refresh(lotId);
  return {};
}
