import { describe, expect, it } from "vitest";
import { resolveLotTransition, TenderWorkflowError } from "./workflow";
import type { LotStatus } from "./types";

const occurredAt = new Date("2026-12-07T09:00:00Z");

describe("tender lot workflow", () => {
  it.each([
    ["found", "assessment"],
    ["assessment", "awaiting_decision"],
    ["awaiting_decision", "participating"],
    ["participating", "preparation"],
    ["preparation", "ready"],
    ["ready", "submitted"],
    ["submitted", "procedure"],
    ["procedure", "won"],
    ["won", "contract_signed"],
    ["procedure", "lost"],
    ["procedure", "rejected"],
    ["awaiting_decision", "declined"],
    ["awaiting_decision", "assessment"],
    ["contract_signed", "archived"],
    ["lost", "archived"],
    ["rejected", "archived"],
    ["declined", "archived"],
    ["cancelled", "archived"],
  ] satisfies [LotStatus, LotStatus][])("allows %s to move to %s", (from, to) => {
    expect(resolveLotTransition(from, { to, occurredAt, reason: "Recorded outcome" }))
      .toMatchObject({ to, occurredAt });
  });

  it.each([
    "found", "assessment", "awaiting_decision", "participating",
    "preparation", "ready", "submitted", "procedure", "won",
  ] satisfies LotStatus[])("allows cancellation from %s", (from) => {
    expect(resolveLotTransition(from, { to: "cancelled", occurredAt }).to).toBe("cancelled");
  });

  it.each([
    ["found", "submitted"],
    ["participating", "declined"],
    ["ready", "ready"],
    ["lost", "won"],
    ["declined", "cancelled"],
    ["archived", "assessment"],
  ] satisfies [LotStatus, LotStatus][])("rejects %s to %s", (from, to) => {
    expect(() => resolveLotTransition(from, { to, occurredAt, reason: "Recorded outcome" }))
      .toThrow(TenderWorkflowError);
  });

  it.each([
    ["awaiting_decision", "declined"],
    ["procedure", "rejected"],
  ] satisfies [LotStatus, LotStatus][])("requires a bounded nonblank reason for %s to %s", (from, to) => {
    for (const reason of [undefined, " \t\n ", "x".repeat(1001)]) {
      expect(() => resolveLotTransition(from, { to, occurredAt, reason })).toThrow(TenderWorkflowError);
    }
    expect(resolveLotTransition(from, { to, occurredAt, reason: "  Insufficient capacity  " }).reason)
      .toBe("Insufficient capacity");
  });

  it("rejects an invalid event instant", () => {
    expect(() => resolveLotTransition("found", { to: "assessment", occurredAt: new Date(NaN) }))
      .toThrow(TenderWorkflowError);
  });
});
