import { expect, it, vi } from "vitest";
import { attentionQueue, calendarEvents } from "../../domain/tenders/dashboard";
import { reminderContexts, sourceContext } from "../../domain/notifications/service";
import { httpProvider } from "../../domain/notifications/provider";

type Data = Parameters<typeof reminderContexts>[0];
const now = new Date("2026-01-01T10:00:00Z");
const day = (n: number) => new Date(+now + n * 86400000);
function data(status = "participating", task: object = {}): Data {
  return { lots: [{ notice: { id: "n", title: "Notice" }, lot: { id: "l", noticeId: "n", title: "Lot", sourceListed: true,
    status, sourceSubmissionAt: day(20), manualSubmissionAt: null, bidSecurityStatus: "not_started" } }],
    tasks: [{ id: "t", lotId: "l", key: "work", title: "Work", anchor: "submission", status: "not_started",
      scheduleState: "normal", executorRole: "engineer", internalDeadlineAt: day(10), officialDeadlineAt: day(20),
      manualDeadlineAt: null, plannedStartAt: day(5), ...task }], checklist: [], dossier: [], changes: [], plans: [] } as unknown as Data;
}

it("activates contract tasks only after award in reminders and attention", () => {
  const d = data("participating", { anchor: "contract_signing", key: "contract_signing", internalDeadlineAt: day(0.5), officialDeadlineAt: null });
  expect(reminderContexts(d, "UTC", now).size).toBe(0);
  expect(calendarEvents(d).some(e => e.id === "t")).toBe(false);
  d.lots[0].lot.status = "won";
  expect(reminderContexts(d, "UTC", now).size).toBe(1);
  expect(calendarEvents(d).some(e => e.id === "t")).toBe(true);
});

it("suppresses obsolete critical starts consistently after a safe manual postponement", () => {
  const d = data("participating", { scheduleState: "critical_insufficient_time", plannedStartAt: day(-1), manualDeadlineAt: day(15) });
  expect(reminderContexts(d, "UTC", now).size).toBe(0);
  expect(attentionQueue(d, "UTC", now).filter(i => i.id === "t")).toEqual([]);
});

it("raises a specific action for an active task without its required anchor date", () => {
  const d = data("won", { anchor: "contract_signing", scheduleState: "awaiting_date", plannedStartAt: null,
    internalDeadlineAt: null, officialDeadlineAt: null });
  expect(attentionQueue(d, "UTC", now)).toContainEqual(expect.objectContaining({ id: "t", title: "Указать дату: Work", risk: "owner" }));
  expect([...reminderContexts(d, "UTC", now).values()]).toContainEqual(expect.objectContaining({ action: "Указать дату: Work" }));
});

it("summarizes every source change in a stable order including already reviewed rows", () => {
  const d = data();
  d.lots.push({ ...d.lots[0], lot: { ...d.lots[0].lot, id: "second", title: "Second lot" } });
  d.changes = [
    { id: "b", snapshotId: "s", lotId: "second", field: "contractSigningAt", reviewState: "reviewed" },
    { id: "a", snapshotId: "s", lotId: "l", field: "submissionAt", reviewState: "review_required" },
  ] as Data["changes"];
  const event = { noticeId: "n", snapshotId: "s", kind: "source.changed" } as Parameters<typeof sourceContext>[1];
  const result = sourceContext(d, event)!;
  expect(result.risk).toContain("Перенесено окончание подачи");
  expect(result.risk).toContain("Изменился срок подписания");
  expect(result.risk).toContain("Second lot");
  d.changes.reverse();
  expect(sourceContext(d, event)).toEqual(result);
});

it("does not start an HTTP send that has already spent its timeout in the local queue", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    let release!: (response: Response) => void;
    const firstResponse = new Promise<Response>(resolve => { release = resolve; });
    const request = vi.fn().mockReturnValueOnce(firstResponse).mockResolvedValue(Response.json({ id: "late" }));
    const provider = httpProvider("https://example.test", request, {}, text => ({ text }), () => "ok");
    const first = provider.send({ text: "first" });
    await Promise.resolve();
    const second = provider.send({ text: "second" });
    const observed = second.then(() => null, error => error);
    vi.setSystemTime(Date.now() + 11000);
    release(Response.json({ id: "first" }));
    await first;
    expect(await observed).toMatchObject({ code: "transient" });
    expect(request).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});
