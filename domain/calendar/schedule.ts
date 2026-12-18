import { Temporal } from "@js-temporal/polyfill";
import type { BusinessCalendar } from "./business-calendar";
import type { DurationRule, ScheduleResult } from "./types";

interface LeadTimeDefaults {
  start: DurationRule;
  check?: DurationRule;
}

export const maximumDuration: Record<DurationRule["unit"], number> = {
  business_days: 366,
  calendar_days: 366,
  hours: 366 * 24,
};

export const defaultLeadTimes = {
  taxCertificate: { start: { unit: "business_days", amount: 10 } },
  bidSecurity: { start: { unit: "business_days", amount: 5 } },
  directorSignature: { start: { unit: "business_days", amount: 5 } },
  technicalProposal: {
    start: { unit: "business_days", amount: 7 },
    check: { unit: "calendar_days", amount: 3 },
  },
  priceProposal: {
    start: { unit: "calendar_days", amount: 2 },
    check: { unit: "hours", amount: 24 },
  },
} as const satisfies Record<string, LeadTimeDefaults>;

export interface ScheduleInput {
  anchor: Date;
  duration: DurationRule;
  buffer?: DurationRule;
  calendar: BusinessCalendar;
  now: Date;
}

export function subtractDuration(
  anchor: Date,
  { unit, amount }: DurationRule,
  calendar: BusinessCalendar,
): Date {
  if (!Object.hasOwn(maximumDuration, unit) || !Number.isSafeInteger(amount) ||
      amount < 0 || amount > maximumDuration[unit]) {
    throw new RangeError("Duration is outside the supported range");
  }
  const instant = Temporal.Instant.fromEpochMilliseconds(anchor.getTime());
  if (amount === 0) return new Date(instant.epochMilliseconds);
  if (unit === "hours") return new Date(instant.subtract({ hours: amount }).epochMilliseconds);

  const local = instant.toZonedDateTimeISO(calendar.timezone).toPlainDateTime();
  let date = local.toPlainDate();
  switch (unit) {
    case "calendar_days":
      date = date.subtract({ days: amount });
      break;
    case "business_days": {
      let remaining = amount;
      while (remaining > 0) {
        date = date.subtract({ days: 1 });
        if (calendar.isBusinessDay(date.toString())) remaining -= 1;
      }
      break;
    }
    default:
      throw new RangeError("Unknown duration unit");
  }

  // In a repeated hour, choose the earlier instant. In a gap, shift forward
  // by the gap length. Resolve only the final date so intervening changes
  // in offsets cannot shift the wall time of the result.
  const start = date.toPlainDateTime(local.toPlainTime())
    .toZonedDateTime(calendar.timezone, { disambiguation: "compatible" });
  return new Date(start.epochMilliseconds);
}

export function calculateLatestStart(input: ScheduleInput): ScheduleResult {
  const { anchor, duration, buffer, calendar, now } = input;
  const nowMs = now.getTime();
  if (!Number.isFinite(nowMs)) throw new RangeError("Invalid current time");

  // The buffer is reserved immediately before the official deadline.
  const preparationDeadline = buffer ? subtractDuration(anchor, buffer, calendar) : anchor;
  const latestStart = subtractDuration(preparationDeadline, duration, calendar);
  const startMs = latestStart.getTime();
  if (startMs < nowMs) return { latestStart, state: "critical_insufficient_time" };
  if (startMs === nowMs) return { latestStart, state: "due" };
  return { latestStart, state: "normal" };
}
