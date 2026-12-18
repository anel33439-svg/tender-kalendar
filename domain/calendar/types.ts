export type PlainDate = string;

export interface CalendarDay {
  date: PlainDate;
  isBusinessDay: boolean;
}

export interface CalendarDayInput extends CalendarDay {
  source: string;
  verifiedAt: Date | null;
}

export interface DurationRule {
  unit: "business_days" | "calendar_days" | "hours";
  amount: number;
}

export interface ScheduleResult {
  latestStart: Date;
  state: "normal" | "due" | "critical_insufficient_time";
}
