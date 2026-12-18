import { Temporal } from "@js-temporal/polyfill";
import type { createDashboardRepository } from "./dashboard-repository";
import { checklistDocumentReadiness, evaluatePackageReadiness, submissionDeadline } from "./plan";
import type { LotStatus, TenderLot } from "./types";

type DashboardData = Awaited<ReturnType<ReturnType<typeof createDashboardRepository>["getDashboardData"]>>;
export const activeLot = (lot: TenderLot) => lot.sourceListed &&
  !(["lost", "rejected", "contract_signed", "declined", "cancelled", "archived"] as LotStatus[]).includes(lot.status);
const openTask = (status: string, scheduleState: string) =>
  !["done", "not_participating"].includes(status) && scheduleState !== "satisfied_by_dossier";

const preSubmissionStatuses: ReadonlySet<LotStatus> = new Set([
  "found", "assessment", "awaiting_decision", "participating", "preparation", "ready",
]);

export function dashboardReadiness(data: DashboardData, zone: string) {
  const plans = new Map(data.plans.map((plan) => [plan.lotId, plan]));
  const checklist = Map.groupBy(data.checklist, ({ lotId }) => lotId);
  return new Map(data.lots.map(({ lot }) => {
    const plan = plans.get(lot.id);
    if (!plan || !lot.sourceListed || !preSubmissionStatuses.has(lot.status)) return [lot.id, lot.documentReadiness];
    const { ready } = evaluatePackageReadiness(
      checklist.get(lot.id) ?? [], data.dossier, submissionDeadline(lot), zone, plan.checklistConfirmedAt,
    );
    return [lot.id, ready ? "ready" : "incomplete"];
  }));
}

const milestones = [
  ["Подача заявки", "sourceSubmissionAt", "manualSubmissionAt"],
  ["Обеспечение заявки", "sourceBidSecurityAt", "manualBidSecurityAt"],
  ["Процедура", "sourceProcedureAt", "manualProcedureAt"],
  ["Обеспечение контракта", "sourceContractSecurityAt", "manualContractSecurityAt"],
  ["Подписание контракта", "sourceContractSigningAt", "manualContractSigningAt"],
] as const;
export type DashboardEvent = {
  id: string;
  lotId: string;
  lotTitle: string;
  title: string;
  at: string;
  kind: "official" | "manual" | "internal";
};

export function calendarEvents(data: DashboardData): DashboardEvent[] {
  const listed = new Map(data.lots.filter(({ lot }) => activeLot(lot)).map(({ lot }) => [lot.id, lot]));
  const events: DashboardEvent[] = [];
  for (const lot of listed.values()) {
    for (const [title, source, manual] of milestones) {
      for (const [date, kind] of [[lot[source], "official"], [lot[manual], "manual"]] as const) {
        if (!date) continue;
        events.push({ id: lot.id + source + kind, lotId: lot.id, lotTitle: lot.title, title, at: date.toISOString(), kind });
      }
    }
  }
  for (const task of data.tasks) {
    const lot = listed.get(task.lotId);
    const at = task.manualDeadlineAt ?? task.internalDeadlineAt;
    if (!lot || !at || !openTask(task.status, task.scheduleState)) continue;
    events.push({
      id: task.id, lotId: lot.id, lotTitle: lot.title, title: task.title, at: at.toISOString(),
      kind: task.manualDeadlineAt ? "manual" : "internal",
    });
  }
  return events.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}

export const riskLabels = {
  critical: "Не хватает времени", source: "Изменение ЕИС", due: "Пора начать",
  expiring: "Истекает документ", owner: "Нужно решение", upcoming: "Ближайший срок",
};
type Risk = keyof typeof riskLabels;
const riskOrder = Object.keys(riskLabels) as Risk[];
export type AttentionItem = { id: string; href: string; title: string; lotTitle: string; date: Date | null; risk: Risk };

export function attentionQueue(data: DashboardData, zone: string, now: Date): AttentionItem[] {
  const rows: AttentionItem[] = [];
  const listed = new Map(data.lots.filter(({ lot }) => activeLot(lot)).map(({ lot }) => [lot.id, lot]));
  const today = localDate(now, zone);
  const near = today.add({ days: 7 });
  const fromLot = (lot: TenderLot, risk: Risk, id: string, title: string, date: Date | null, fragment = "") => {
    rows.push({ id, risk, title, date, href: "/tenders/" + lot.id + fragment, lotTitle: lot.title });
  };

  for (const task of data.tasks) {
    const lot = listed.get(task.lotId);
    if (!lot || !openTask(task.status, task.scheduleState)) continue;
    if (task.scheduleState === "critical_insufficient_time") {
      fromLot(lot, "critical", task.id, task.title, task.plannedStartAt, "#task-" + task.id);
    } else if (task.status === "not_started" && task.plannedStartAt && task.plannedStartAt <= now) {
      fromLot(lot, "due", task.id, task.title, task.plannedStartAt, "#task-" + task.id);
    } else if (!task.executorRole && !task.executorLabel) {
      fromLot(lot, "owner", task.id, "Назначить ответственного: " + task.title, task.internalDeadlineAt, "#task-" + task.id);
    }
  }
  for (const change of data.changes) {
    const lot = data.lots.find(({ lot }) => lot.id === change.lotId)?.lot ??
      data.lots.find(({ lot }) => lot.noticeId === change.noticeId && lot.sourceListed)?.lot ??
      data.lots.find(({ lot }) => lot.noticeId === change.noticeId)?.lot;
    if (lot) fromLot(lot, "source", change.id, sourceFieldLabels[change.field], change.detectedAt, "#change-" + change.id);
  }
  for (const document of data.checklist) {
    const lot = listed.get(document.lotId);
    if (!lot || document.stage !== "submission" || !document.required || !preSubmissionStatuses.has(lot.status)) continue;
    const deadline = submissionDeadline(lot);
    if (checklistDocumentReadiness(document, data.dossier, deadline, zone) === "expires_before_submission") {
      fromLot(lot, "expiring", document.id, document.title, deadline, "#doc-" + document.id);
    }
  }
  for (const lot of listed.values()) {
    const next = {
      found: "Начать первичную оценку", assessment: "Передать на решение директору",
      awaiting_decision: "Уточнить решение директора",
    }[lot.status as "found" | "assessment" | "awaiting_decision"];
    if (next) fromLot(lot, "owner", lot.id, next, submissionDeadline(lot));
  }
  for (const event of calendarEvents(data)) {
    const at = new Date(event.at);
    if (at >= now && Temporal.PlainDate.compare(localDate(at, zone), near) <= 0) {
      fromLot(listed.get(event.lotId)!, "upcoming", event.id + "-upcoming", event.title, at);
    }
  }
  return rows.sort((a, b) => riskOrder.indexOf(a.risk) - riskOrder.indexOf(b.risk) ||
    (a.date?.getTime() ?? Infinity) - (b.date?.getTime() ?? Infinity) ||
    a.title.localeCompare(b.title, "ru") || a.id.localeCompare(b.id));
}

export const sourceFieldLabels = {
  title: "Изменилось название", customerName: "Изменился заказчик", sourceUrl: "Изменилась ссылка ЕИС",
  law: "Изменился закон", procedure: "Изменился способ закупки", platform: "Изменилась площадка",
  platformUrl: "Изменилась ссылка на площадку", documentLinks: "Изменились ссылки на документацию",
  changeMarker: "Опубликована новая редакция", cancelled: "Изменился статус отмены",
  lotNumber: "Изменился номер лота", submissionAt: "Перенесено окончание подачи",
  procedureAt: "Изменилась дата процедуры", bidSecurityAt: "Изменился срок обеспечения заявки",
  contractSecurityAt: "Изменился срок обеспечения контракта", contractSigningAt: "Изменился срок подписания",
  bidSecurity: "Изменились требования обеспечения заявки",
  contractSecurity: "Изменились требования обеспечения контракта", lotPresent: "Изменился состав лотов",
};
export function localDate(date: Date, zone: string) {
  return Temporal.Instant.fromEpochMilliseconds(date.getTime()).toZonedDateTimeISO(zone).toPlainDate();
}
