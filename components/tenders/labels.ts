import type { LotStatus } from "@/domain/tenders/types";

export const lotStatusLabels: Record<LotStatus, string> = {
  found: "Найден", assessment: "На первичной оценке", awaiting_decision: "Ожидает решения",
  participating: "Участвуем", preparation: "Подготовка", ready: "Готово к подаче", submitted: "Подано",
  procedure: "Процедура", won: "Победа", lost: "Проигрыш", rejected: "Отклонение",
  contract_signed: "Контракт подписан", declined: "Отказались", cancelled: "Отменён", archived: "Архив",
};
export const lawLabels = { "44_fz": "44-ФЗ", "223_fz": "223-ФЗ" };
export const procedureLabels = {
  electronic_auction: "Электронный аукцион", electronic_request_for_quotations: "Электронный запрос котировок",
  electronic_competition: "Электронный конкурс",
};
export const platformLabels = {
  sberbank_ast: "Сбербанк-АСТ", rts_tender: "РТС-тендер", roseltorg: "Росэлторг",
};
export const documentLabels = {
  not_started: "Не начат", in_progress: "Готовится", in_review: "На проверке", ready: "Готов",
  needs_correction: "Требует исправления", not_applicable: "Не применим",
};
export const securityLabels = {
  not_started: "Не начато", not_required: "Не требуется", bank_guarantee_in_progress: "Оформляется банковская гарантия",
  guarantee_issued: "Гарантия оформлена", deposit_transferred: "Депозит переведён",
};
export const executorLabels = {
  specialist: "Тендерный специалист", director: "Директор", engineer: "Инженер", accountant: "Бухгалтер",
  bank: "Банк", other: "Другой исполнитель",
};
export const taskLabels = {
  not_started: "Не начата", in_progress: "В работе", in_review: "На проверке", done: "Выполнена",
  needs_correction: "Требует исправления", not_participating: "Не участвуем",
};
export const readinessLabels = {
  ready: "Действителен", expires_before_submission: "Истечёт до подачи", absent: "Отсутствует",
  unknown_expiry: "Проверьте срок действия", not_applicable: "Не применим",
};
export const eventLabels = { official: "Официальный", manual: "Введён вручную", internal: "Внутренний" };
export const lotMilestones = [
  { label: "Окончание подачи", fieldLabel: "Ручной срок подачи заявки", official: "sourceSubmissionAt", manual: "manualSubmissionAt" },
  { label: "Дата процедуры", fieldLabel: "Ручная дата процедуры", official: "sourceProcedureAt", manual: "manualProcedureAt" },
  { label: "Обеспечение заявки", fieldLabel: "Ручной срок обеспечения заявки", official: "sourceBidSecurityAt", manual: "manualBidSecurityAt" },
  { label: "Обеспечение контракта", fieldLabel: "Ручной срок обеспечения контракта", official: "sourceContractSecurityAt", manual: "manualContractSecurityAt" },
  { label: "Срок подписания", fieldLabel: "Ручной срок подписания контракта", official: "sourceContractSigningAt", manual: "manualContractSigningAt" },
] as const;
export function timeLabel(date: Date | string, zone: string) {
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: zone, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  }).format(new Date(date));
}

export function safeLink(value: string | null) {
  if (!value) return undefined;
  const url = URL.parse(value);
  if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password) return undefined;
  return url.href;
}
