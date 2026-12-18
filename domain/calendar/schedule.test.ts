import { describe, expect, it } from "vitest";
import { BusinessCalendar } from "./business-calendar";
import { calculateLatestStart, defaultLeadTimes, subtractDuration } from "./schedule";
import type { DurationRule } from "./types";

const moscow = new BusinessCalendar("Europe/Moscow");

describe("default tender lead times", () => {
  const submission = new Date("2026-12-18T09:00:00Z");
  const cases: [string, DurationRule, string][] = [
    ["tax certificate", defaultLeadTimes.taxCertificate.start, "2026-12-04T09:00:00Z"],
    ["bid security", defaultLeadTimes.bidSecurity.start, "2026-12-11T09:00:00Z"],
    ["director signature", defaultLeadTimes.directorSignature.start, "2026-12-11T09:00:00Z"],
    ["technical proposal", defaultLeadTimes.technicalProposal.start, "2026-12-09T09:00:00Z"],
    ["technical proposal check", defaultLeadTimes.technicalProposal.check, "2026-12-15T09:00:00Z"],
    ["price proposal", defaultLeadTimes.priceProposal.start, "2026-12-16T09:00:00Z"],
    ["price confirmation", defaultLeadTimes.priceProposal.check, "2026-12-17T09:00:00Z"],
  ];

  it.each(cases)("computes the latest action time for %s", (_name, duration, expected) => {
    expect(subtractDuration(submission, duration, moscow)).toEqual(new Date(expected));
  });

  it("flags a tax certificate immediately when the submission window is four business days", () => {
    const now = new Date("2026-12-14T09:00:00Z");
    const result = calculateLatestStart({
      anchor: submission,
      duration: defaultLeadTimes.taxCertificate.start,
      calendar: moscow,
      now,
    });

    expect(result).toEqual({
      latestStart: new Date("2026-12-04T09:00:00Z"),
      state: "critical_insufficient_time",
    });
    expect(result.latestStart.getTime()).toBeLessThan(now.getTime());
  });

  it.each([
    ["2026-12-13T08:59:59.999Z", "normal"],
    ["2026-12-13T09:00:00.000Z", "due"],
    ["2026-12-13T09:00:00.001Z", "critical_insufficient_time"],
  ])("classifies the latest start at %s with editable lead time and buffer", (now, state) => {
    expect(calculateLatestStart({
      anchor: submission,
      duration: { unit: "calendar_days", amount: 4 },
      buffer: { unit: "hours", amount: 24 },
      calendar: moscow,
      now: new Date(now),
    })).toEqual({ latestStart: new Date("2026-12-13T09:00:00Z"), state });
  });

  it("reserves the buffer before subtracting preparation time", () => {
    const result = calculateLatestStart({
      anchor: new Date("2026-12-14T09:00:00Z"),
      duration: { unit: "business_days", amount: 1 },
      buffer: { unit: "calendar_days", amount: 1 },
      calendar: moscow,
      now: new Date("2026-12-11T08:00:00Z"),
    });
    expect(result.latestStart).toEqual(new Date("2026-12-11T09:00:00Z"));
  });
});

describe("organization calendar arithmetic", () => {
  it("respects consecutive exceptions and a transferred working weekend across New Year", () => {
    const calendar = new BusinessCalendar("Europe/Moscow", [
      { date: "2026-12-26", isBusinessDay: true },
      { date: "2026-12-31", isBusinessDay: false },
      { date: "2027-01-01", isBusinessDay: false },
      { date: "2027-01-04", isBusinessDay: false },
    ]);

    // Jan 4, Jan 1 and Dec 31 are exceptions. Dec 30/29/28 and Sat Dec 26 count.
    const start = subtractDuration(
      new Date("2027-01-05T09:00:00Z"),
      { unit: "business_days", amount: 4 },
      calendar,
    );
    expect(start).toEqual(new Date("2026-12-26T09:00:00Z"));
  });

  it("uses a Monday–Friday baseline until explicit holiday data is imported", () => {
    expect(moscow.isBusinessDay("2027-01-01")).toBe(true);
    expect(moscow.isBusinessDay("2027-01-02")).toBe(false);
  });

  it("counts the local date even when the anchor is on another UTC date", () => {
    const tokyo = new BusinessCalendar("Asia/Tokyo");
    expect(subtractDuration(
      new Date("2026-12-13T16:00:00Z"), // 01:00 Monday in Tokyo
      { unit: "business_days", amount: 1 },
      tokyo,
    )).toEqual(new Date("2026-12-10T16:00:00Z")); // 01:00 Friday
  });

  it.each([
    ["calendar_days", "2026-03-07T17:00:00Z"],
    ["business_days", "2026-03-06T17:00:00Z"],
    ["hours", "2026-03-07T16:00:00Z"],
  ] as const)("handles %s across spring DST with the appropriate clock", (unit, expected) => {
    const newYork = new BusinessCalendar("America/New_York");
    expect(subtractDuration(new Date("2026-03-08T16:00:00Z"), {
      unit,
      amount: unit === "hours" ? 24 : 1,
    }, newYork)).toEqual(new Date(expected));
  });

  it("shifts a nonexistent local time forward by the spring DST gap", () => {
    const newYork = new BusinessCalendar("America/New_York");
    expect(subtractDuration(new Date("2026-03-09T06:30:00Z"), {
      unit: "calendar_days",
      amount: 1,
    }, newYork)).toEqual(new Date("2026-03-08T07:30:00Z"));
  });

  it("uses the earlier instant when a local start occurs twice in the autumn", () => {
    const newYork = new BusinessCalendar("America/New_York");
    expect(subtractDuration(new Date("2026-11-02T06:30:00Z"), {
      unit: "calendar_days",
      amount: 1,
    }, newYork)).toEqual(new Date("2026-11-01T05:30:00Z"));
  });

  it("keeps the original instant for a zero duration in the repeated autumn hour", () => {
    const newYork = new BusinessCalendar("America/New_York");
    const anchor = new Date("2026-11-01T06:30:00Z");
    expect(subtractDuration(anchor, { unit: "business_days", amount: 0 }, newYork)).toEqual(anchor);
  });

  it.each(["2026-02-29", "2026-3-01", "0000-01-01"])("rejects an invalid date %s", (date) => {
    expect(() => moscow.isBusinessDay(date)).toThrow(RangeError);
  });

  it.each([-1, 1.5, Infinity])("rejects invalid durations (%s)", (amount) => {
    expect(() => subtractDuration(new Date(), { unit: "business_days", amount }, moscow)).toThrow(
      RangeError,
    );
  });

  it("rejects a UTC offset in place of an IANA timezone", () => {
    expect(() => new BusinessCalendar("+03:00")).toThrow(RangeError);
  });
});
