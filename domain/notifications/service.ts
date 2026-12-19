import { and, eq, isNull } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { sourceEvents } from "../../db/schema/jobs";
import { notificationDeliveries as deliveries } from "../../db/schema/notifications";
import type { SpecialistSession } from "../../lib/auth-config";
import type { PlanConnection } from "../tenders/plan-repository";
import { activeLot, sourceFieldLabels } from "../tenders/dashboard";
import type { createDashboardRepository } from "../tenders/dashboard-repository";
import { checklistDocumentReadiness, submissionDeadline } from "../tenders/plan";
import type { NotificationMessage } from "./provider";

type Data = Awaited<ReturnType<ReturnType<typeof createDashboardRepository>["getDashboardData"]>>;
type Context = {
  tender: string; lot: string; action: string; role: string; risk: string;
  official: Date | null; internal: Date | null; href: string;
};
const roles = { specialist: "Тендерный специалист", director: "Директор", engineer: "Инженер", accountant: "Бухгалтер" };

export function formatMessage(c: Context, timeZone: string, appUrl: string): NotificationMessage {
  const formatter = new Intl.DateTimeFormat("ru-RU", { timeZone, dateStyle: "short", timeStyle: "short" });
  const date = (value: Date | null) => value ? formatter.format(value) : "не задан";
  const clean = (s: string) => s.replace(/\s+/g, " ").replace(/https?:\/\/\S+/gi, "");
  return { text: [
    "Закупка: " + clean(c.tender), "Лот: " + clean(c.lot), "Действие: " + clean(c.action),
    "Официальный срок: " + date(c.official), "Внутренний срок: " + date(c.internal) + " (" + timeZone + ")",
    "Ответственный: " + c.role, "Риск: " + c.risk, new URL(c.href, new URL(appUrl).origin).href,
  ].join("\n") };
}

function context({ notice, lot }: Data["lots"][number]) {
  return { tender: notice.title, lot: [lot.lotNumber, lot.title].filter(Boolean).join(" "),
    href: "/tenders/" + lot.id, role: roles.specialist, official: lot.sourceSubmissionAt,
    internal: lot.manualSubmissionAt };
}

export function sourceContext(data: Data, event: typeof sourceEvents.$inferSelect): Context | undefined {
  const change = data.changes.find(c => c.snapshotId === event.snapshotId);
  const lots = data.lots.filter(row => row.notice.id === event.noticeId);
  const row = lots.find(r => r.lot.id === change?.lotId) ?? lots.find(r => activeLot(r.lot)) ?? lots[0];
  if (!row) return;
  const base = context(row);
  return { ...base, href: base.href + (change ? "#change-" + change.id : ""),
    action: "Проверить сведения ЕИС",
    risk: event.kind === "source.stale" ? "Источник давно не обновлялся" :
      change ? sourceFieldLabels[change.field] : "Изменение ЕИС" };
}

export function reminderContexts(data: Data, zone: string, now: Date) {
  const result = new Map<string, Context>();
  const near = +now + 86400000;
  for (const row of data.lots) {
    const { lot } = row;
    if (!activeLot(lot)) continue;
    const base = context(row);
    const deadline = submissionDeadline(lot);
    const beforeSubmission = !["submitted", "procedure", "won"].includes(lot.status);
    if (lot.status === "awaiting_decision" && deadline && +deadline <= +now + 7 * 86400000) {
      result.set("decision:" + lot.id + ":" + +deadline, { ...base, action: "Уточнить решение директора",
        role: roles.director, risk: "Без решения сокращается время на подготовку" });
    }
    const secured = ["not_required", "guarantee_issued", "deposit_transferred"].includes(lot.bidSecurityStatus);
    for (const task of data.tasks) {
      if (task.lotId !== lot.id || ["done", "not_participating"].includes(task.status) ||
        task.scheduleState === "satisfied_by_dossier" || (task.key === "bid_security" && secured) ||
        (!beforeSubmission && ["submission", "bid_security"].includes(task.anchor))) continue;
      const internal = task.manualDeadlineAt ?? task.internalDeadlineAt;
      // A later manual deadline supersedes the old computed start until replanning.
      const postponed = task.manualDeadlineAt && (!task.internalDeadlineAt || task.manualDeadlineAt > task.internalDeadlineAt);
      const start = postponed ? null : task.plannedStartAt;
      const due = internal && +internal <= near;
      const begin = task.status === "not_started" && start && start <= now;
      const critical = task.scheduleState === "critical_insufficient_time" && !postponed;
      if (!due && !begin && !critical) continue;
      const reason = task.key === "director_signature" ? "Подпись не подтверждена" :
        task.key.endsWith("_security") ? "Обеспечение не подтверждено" :
        critical ? "Не хватает времени" : due ? (internal <= now ? "Срок наступил" : "До срока не более суток") : "Пора начать";
      const id = ["task", task.id, due ? "deadline" : "start", start?.getTime(), internal?.getTime(),
        task.officialDeadlineAt?.getTime()].join(":");
      result.set(id, { ...base, action: task.title, risk: reason, role: roles[task.executorRole ?? "specialist"],
        href: base.href + "#task-" + task.id, official: task.officialDeadlineAt, internal });
    }
    for (const doc of data.checklist) {
      if (!doc.required || doc.lotId !== lot.id || (doc.key === "bid_security" && secured)) continue;
      const contract = doc.stage === "contract";
      if (contract ? lot.status !== "won" : !beforeSubmission) continue;
      const at = contract ? lot.sourceContractSigningAt ?? lot.manualContractSigningAt : deadline;
      const state = checklistDocumentReadiness(doc, data.dossier, at, zone);
      if (state === "ready" || state === "not_applicable") continue;
      result.set(["doc", doc.id, state, at?.getTime()].join(":"), { ...base, action: "Проверить: " + doc.title,
        official: contract ? lot.sourceContractSigningAt : base.official,
        internal: contract ? lot.manualContractSigningAt : base.internal,
        risk: state === "expires_before_submission" ? "Документ истечёт до срока" : "Обязательный документ не готов",
        href: base.href + "#doc-" + doc.id });
    }
  }
  return result;
}

export type NotificationDelivery = typeof deliveries.$inferSelect;
export type NotificationEvent = Pick<NotificationDelivery, "channel" | "eventId"> & { now: Date };

export function createNotificationStore<Driver extends PgQueryResultHKT>(
  { organizationId, userId: recipientId }: SpecialistSession,
  scoped: <T>(operation: (tx: PlanConnection<Driver>) => Promise<T>) => Promise<T>,
) {
  const owner = and(eq(deliveries.organizationId, organizationId), eq(deliveries.recipientId, recipientId));
  const key = (e: NotificationEvent) => and(owner, eq(deliveries.eventId, e.eventId), eq(deliveries.channel, e.channel));
  async function queueNotification(event: NotificationEvent): Promise<NotificationDelivery> {
    const { channel, eventId, now } = event;
    return scoped(async tx => {
      await tx.insert(deliveries).values({ organizationId, recipientId, channel, eventId,
        status: "retry", attempts: 0, attemptedAt: now }).onConflictDoNothing();
      const [row] = await tx.select().from(deliveries).where(key(event)).for("update");
      if (row.status === "sent" || row.status === "failed") return row;
      if (row.attempts && +now - +row.attemptedAt < 60000) return { ...row, status: "retry" as const };
      const [claimed] = await tx.update(deliveries).set({ status: "sending", attempts: row.attempts + 1,
        attemptedAt: now }).where(key(event)).returning();
      return claimed;
    });
  }
  function finish(event: NotificationEvent, attempts: number, externalId: string | null, error: NotificationDelivery["error"]) {
    return scoped(async tx => {
      const [row] = await tx.update(deliveries).set({ externalId, error,
        status: !error ? "sent" : error === "rejected" || attempts >= 4 ? "failed" : "retry" })
        .where(and(key(event), eq(deliveries.attempts, attempts), eq(deliveries.status, "sending"))).returning();
      return row;
    });
  }
  function sourceEvent(id: string) {
    return scoped(async tx => (await tx.select().from(sourceEvents).where(and(eq(sourceEvents.organizationId, organizationId),
      eq(sourceEvents.id, id), isNull(sourceEvents.closedAt), isNull(sourceEvents.deliveredAt))))[0]);
  }
  function history() {
    return scoped(tx => tx.select().from(deliveries).where(owner));
  }
  return { queueNotification, finish, sourceEvent, history };
}
