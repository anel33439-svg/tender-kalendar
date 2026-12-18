import { Temporal } from "@js-temporal/polyfill";
import type { CalendarDay, PlainDate } from "./types";

export function parsePlainDate(date: PlainDate): Temporal.PlainDate {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith("0000-")) {
    throw new RangeError("Expected an ISO date between 0001-01-01 and 9999-12-31");
  }
  return Temporal.PlainDate.from(date);
}

export class BusinessCalendar {
  private readonly overrides = new Map<PlainDate, boolean>();

  constructor(readonly timezone: string, days: readonly CalendarDay[] = []) {
    if (!timezone || /^[+-]/.test(timezone)) throw new RangeError("Expected an IANA time zone");
    new Intl.DateTimeFormat("en", { timeZone: timezone });

    for (const day of days) {
      const date = parsePlainDate(day.date).toString();
      if (this.overrides.has(date)) throw new RangeError("Duplicate calendar date");
      this.overrides.set(date, day.isBusinessDay);
    }
  }

  isBusinessDay(date: PlainDate): boolean {
    const parsed = parsePlainDate(date);
    // Without an explicit row, use the ordinary Monday–Friday workweek.
    // Any weekday holiday or transferred working weekend requires an import.
    return this.overrides.get(date) ?? (parsed.dayOfWeek <= 5);
  }
}
