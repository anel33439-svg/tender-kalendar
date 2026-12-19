import { expect, it } from "vitest";
import { buildPilotReport, reportCsv } from "./report";

const at = (day: number) => new Date(Date.UTC(2026, 0, day));
const input = { timezone: "UTC", firstMonth: "2026-01", now: at(40),
  deadlines: [{ entryId: "submission", kind: "official" as const, due: at(3), occurredAt: at(2), enteredAt: at(4) }],
  changes: [{ publishedAt: at(1), detectedAt: at(2), reviewedAt: at(3) },
    { publishedAt: at(1), detectedAt: at(3), reviewedAt: null }],
  reasons: [{ kind: "declined" as const, reason: ' =SUM("a")', enteredAt: at(2) }],
  tasks: [], packages: [{ due: at(5), readyAt: at(3) }, { due: at(6), readyAt: null }] };

it("counts late entry separately and keeps missing review time unknown", async () => {
  const report = await buildPilotReport(input);
  expect(report.months[0]).toMatchObject({ official: 0, lateEntries: 1, detection: 2160, reaction: 1440,
    ready: 1, total: 2 });
  expect(report.months[1].reaction).toBeNull();
  expect(reportCsv(report)).toContain(`"' =SUM(""a"")"`);
});
it("deduplicates reporting delay across deadlines and counts true misses separately", async () => {
  const report = await buildPilotReport({ ...input, deadlines: [...input.deadlines,
    { ...input.deadlines[0], kind: "internal" },
    { entryId: "late", kind: "official", due: at(3), occurredAt: at(4), enteredAt: at(4) },
    { kind: "internal", due: at(5), occurredAt: null, enteredAt: null }] });
  expect(report.months[0]).toMatchObject({ lateEntries: 1, official: 1, internal: 1 });
});

it("compares month two to month one unless a partial baseline was imported", async () => {
  const report = await buildPilotReport(input);
  expect(report.baseline).toBe(report.months[0]);
  expect(report.comparison).toBe(report.months[1]);
  const imported = await buildPilotReport({ ...input, baseline: { official: 3 } });
  expect(imported.baseline).toEqual({ official: 3 });
  expect(imported.comparison).toBe(imported.months[0]);
});
