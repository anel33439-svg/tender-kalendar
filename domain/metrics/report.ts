import { Temporal } from "@js-temporal/polyfill";

export const labels = {
  official: "Пропущено официальных сроков", internal: "Пропущено внутренних сроков",
  lateEntries: "Вовремя выполнено, поздно внесено", incomplete: "Возвраты и отклонения из-за неполного пакета",
  returned: "Возвратов",
  detection: "Обнаружение, медиана в минутах", reaction: "Реакция, медиана в минутах",
  ready: "Пакет готов заранее", total: "Лотов со сроком подачи", critical: "Сразу критичных задач",
  declined: "Отказов от участия", rejected: "Отклонений",
};
export type Key = keyof typeof labels;
export const keys = Object.keys(labels) as Key[];
export type Baseline = Partial<Record<Key, number>>;
export interface PilotReportInput {
  timezone: string;
  firstMonth: string;
  now: Date;
  baseline?: Baseline | null;
  deadlines: { entryId?: string; kind: "official" | "internal"; due: Date; occurredAt: Date | null; enteredAt: Date | null }[];
  changes: { publishedAt: Date; detectedAt: Date; reviewedAt: Date | null }[];
  reasons: { kind: "declined" | "rejected" | "returned"; reason: string; enteredAt: Date; incompletePackage?: boolean | null }[];
  tasks: { createdAt: Date | null; initiallyCritical: boolean | null }[];
  packages: { due: Date; readyAt: Date | null }[];
}
export function monthOf(date: Date, zone: string) {
  return Temporal.Instant.fromEpochMilliseconds(+date).toZonedDateTimeISO(zone).toPlainDate().toPlainYearMonth().toString();
}
function median(deltas: number[]) {
  const values = deltas.filter(d => d >= 0).sort((a,b) => a-b);
  const n = values.length;
  return n ? Math.round((values[Math.floor((n-1)/2)] + values[Math.floor(n/2)]) / 1200) / 100 : null;
}

export async function buildPilotReport(input: PilotReportInput): Promise<PilotReport> {
  const months: Month[] = [];
  const current = monthOf(input.now, input.timezone);
  const delayed = new Map<string | number, Date>();
  input.deadlines.forEach((d, index) => {
    if (!d.occurredAt || d.occurredAt > d.due || !d.enteredAt || d.enteredAt <= d.due || d.enteredAt > input.now) return;
    const id = d.entryId ?? index;
    if (!delayed.has(id) || d.due < delayed.get(id)!) delayed.set(id, d.due);
  });
  for (let cursor = Temporal.PlainYearMonth.from(input.firstMonth); cursor.toString() <= current;
    cursor = cursor.add({ months: 1 })) {
    const month = cursor.toString();
    const within = (date: Date) => date <= input.now && monthOf(date, input.timezone) === month;
    const missed = input.deadlines.filter(d => within(d.due) &&
      (!d.occurredAt || d.occurredAt > d.due));
    const changes = input.changes.filter(c => within(c.detectedAt));
    const packages = input.packages.filter(p => within(p.due));
    const reasons = input.reasons.filter(r => within(r.enteredAt));
    const rejected = reasons.filter(r => r.kind === "rejected");
    months.push({ month, reasons,
      official: missed.filter(d => d.kind === "official").length,
      internal: missed.filter(d => d.kind === "internal").length,
      lateEntries: [...delayed.values()].filter(within).length,
      detection: median(changes.map(c => +c.detectedAt - +c.publishedAt)),
      reaction: median(changes.flatMap(c => c.reviewedAt && c.reviewedAt <= input.now ? [+c.reviewedAt - +c.detectedAt] : [])),
      ready: packages.filter(p => p.readyAt && p.readyAt < p.due).length, total: packages.length,
      critical: input.tasks.filter(t => t.createdAt && within(t.createdAt) && t.initiallyCritical).length,
      declined: reasons.filter(r => r.kind === "declined").length, rejected: rejected.length,
      returned: reasons.filter(r => r.kind === "returned").length,
      incomplete: reasons.filter(r => r.kind !== "declined" && r.incompletePackage === true).length,
    });
  }
  if (!months.length) throw new RangeError("Invalid pilot period");
  return { months, baseline: input.baseline ?? months[0], imported: Boolean(input.baseline),
    comparison: months[input.baseline ? 0 : 1] };
}
type Month = Record<Exclude<Key, "detection" | "reaction">, number> & Record<"detection" | "reaction", number | null> & { month: string; reasons: PilotReportInput["reasons"] };
export interface PilotReport {
  months: Month[];
  baseline: Baseline | Month;
  comparison?: Month;
  imported: boolean;
}

export function rows(report: PilotReport) {
  const columns = report.imported ? [report.baseline, ...report.months] : report.months;
  return [
    ["Показатель", ...(report.imported ? ["История"] : []), ...report.months.map(m => m.month)],
    ...keys.map(key => [labels[key], ...columns.map(c => String(c[key] ?? "—"))]),
    ["Готовность заранее", ...columns.map(c => c.total && c.ready != null ?
      c.ready + " / " + c.total + " (" + Math.round(c.ready / c.total * 100) + "%)" : "—")],
  ];
}
export function outcomeLabel(r: PilotReportInput["reasons"][number]) {
  if (r.kind === "declined") return "Отказ";
  return (r.kind === "returned" ? "Возврат" : "Отклонение") + " · " +
    (r.incompletePackage == null ? "категория неизвестна" : r.incompletePackage ? "неполный пакет" : "иная причина");
}

export function reportCsv(report: PilotReport) {
  const data = [...rows(report), [], ["Месяц", "Решение", "Причина"],
    ...report.months.flatMap(m => m.reasons.map(r => [m.month, outcomeLabel(r), r.reason]))];
  return "\uFEFF" + data.map(row => row.map(value => {
    const safe = /^[\s\p{Cf}]*[=+@\-＝＋－＠]|^[\t\r\n]/u.test(value) ? "'" + value : value;
    return '"' + safe.replaceAll('"', '""') + '"';
  }).join(";")).join("\r\n");
}
