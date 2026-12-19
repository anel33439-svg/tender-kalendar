import { expect, it } from "vitest";
import { formatMessage, reminderContexts, sourceContext } from "./service";

it("provides localized context and only a deep link", () => {
  const input = formatMessage({ tender: "Аукцион", lot: "Лот 3", action: "Подписать", role: "Директор",
    risk: "Срок", official: new Date("2026-01-01T10:00Z"), internal: new Date("2026-01-01T09:00Z"),
    href: "/tenders/id#task-id" }, "Europe/Moscow", "https://example.org");
  expect(Object.keys(input)).toEqual(["text"]);
  for (const value of ["Аукцион", "Лот 3", "Подписать", "Директор", "Срок", "13:00", "12:00",
    "https://example.org/tenders/id#task-id"]) expect(input.text).toContain(value);
});

const now = new Date("2026-01-01T10:00Z");
const day = (offset: number) => new Date(+now + offset * 86400000);
const lot = { id: "lot", noticeId: "notice", sourceListed: true, status: "participating",
  sourceSubmissionAt: day(1), sourceProcedureAt: day(2), sourceBidSecurityAt: day(3),
  sourceContractSecurityAt: day(4), sourceContractSigningAt: day(5),
  manualSubmissionAt: day(6), manualProcedureAt: day(7), manualBidSecurityAt: day(8),
  manualContractSecurityAt: day(9), manualContractSigningAt: day(10) };
const row = { lot, notice: { id: "notice" } };
type Data = Parameters<typeof reminderContexts>[0];

it.each([["procedureAt", 2], ["bidSecurityAt", 3], ["contractSecurityAt", 4], ["contractSigningAt", 5]] as const)(
  "selects matching official and internal dates for %s", (field, offset) => {
    const data = { lots: [row], changes: [{ field, snapshotId: "s", lotId: lot.id }] } as unknown as Data;
    expect(sourceContext(data, { snapshotId: "s", noticeId: lot.noticeId } as Parameters<typeof sourceContext>[1]))
      .toMatchObject({ official: day(offset), internal: day(offset + 5) });
  });

it("retains official risk despite a later override but suppresses obsolete starts", () => {
  const task = { id: "t", lotId: lot.id, status: "not_started", key: "task", plannedStartAt: day(-1),
    internalDeadlineAt: day(1), manualDeadlineAt: day(7), officialDeadlineAt: day(1),
    scheduleState: "critical_insufficient_time" };
  const data = { lots: [row], tasks: [task], checklist: [] } as unknown as Data;
  expect([...reminderContexts(data, "UTC", now).values()]).toMatchObject([{ official: day(1), risk: "Не хватает времени" }]);
  task.officialDeadlineAt = day(10);
  expect(reminderContexts(data, "UTC", now).size).toBe(0);
});

it.each([["contract_security", "contract", "won", 4], ["bid_security", "submission", "participating", 3]] as const)(
  "uses the document anchor for %s", (key, stage, status, offset) => {
    const data = { lots: [{ ...row, lot: { ...lot, status } }], tasks: [], checklist: [{
      required: true, lotId: lot.id, key, stage, kind: "lot", status: "not_started" }] } as unknown as Data;
    expect([...reminderContexts(data, "UTC", now).values()])
      .toMatchObject([{ official: day(offset), internal: day(offset + 5) }]);
  });
