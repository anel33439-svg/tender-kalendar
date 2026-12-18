import { describe, expect, it } from "vitest";
import { createFixtureSource } from "../../integrations/eis/fixture-source";
import { probeEisSource } from "../../integrations/eis/probe";
import { diffSnapshots, normalizeSnapshot, snapshotHash } from "./diff";
import auction44 from "../../tests/fixtures/eis/44-auction.json";
import quotation44 from "../../tests/fixtures/eis/44-quotation.json";
import competition44 from "../../tests/fixtures/eis/44-competition.json";
import auction223 from "../../tests/fixtures/eis/223-auction.json";
import quotation223 from "../../tests/fixtures/eis/223-quotation.json";
import competition223 from "../../tests/fixtures/eis/223-competition.json";

const cases = [
  [auction44, "44_fz", "electronic_auction"], [quotation44, "44_fz", "electronic_request_for_quotations"],
  [competition44, "44_fz", "electronic_competition"], [auction223, "223_fz", "electronic_auction"],
  [quotation223, "223_fz", "electronic_request_for_quotations"], [competition223, "223_fz", "electronic_competition"],
] as const;

describe("EIS source contracts", () => {
  it.each(cases)("normalizes synthetic notice %#", async (fixture, law, procedure) => {
    const source = createFixtureSource([fixture]);
    const notice = await source.fetchNotice(fixture.notice.registryNumber);
    expect(notice).toMatchObject({
      law, procedure, updatedAt: "2026-08-01T07:00:00.000Z",
      changeMarker: "revision-1", cancelled: false, platformUrl: expect.stringMatching(/^https:/),
    });
    expect(notice.lots[0]).toMatchObject({
      sourceLotId: "lot-1", lotNumber: "1", submissionAt: "2026-08-28T08:00:00.000Z",
      procedureAt: procedure === "electronic_request_for_quotations" ? null : "2026-08-31T08:00:00.000Z",
      bidSecurity: { amountMinor: 500000, currency: "RUB" }, contractSecurity: { amountMinor: 1500000, currency: "RUB" },
      documentLinks: ["https://documents.example.test/notice"],
    });
    expect(await source.fetchChanges(notice.sourceId, new Date(notice.updatedAt))).toMatchObject({ notice });
  });

  it("is insensitive to keys, lot order, link order and equivalent timestamp spellings", () => {
    const firstLot = { ...auction44.notice.lots[0], documentLinks: [
      "https://documents.example.test/notice", "https://documents.example.test/amendment",
    ] };
    const notice = { ...auction44.notice, lots: [firstLot, { ...firstLot, sourceLotId: "lot-2", lotNumber: "2" }] };
    const before = normalizeSnapshot({ ...auction44, notice });
    const after = normalizeSnapshot({
      notice: { ...notice, updatedAt: "2026-08-01T07:00:00Z",
        lots: [...notice.lots].reverse().map((lot) => ({ ...lot, documentLinks: [...lot.documentLinks].reverse() })) },
      id: "same-metadata-2",
    });
    expect(snapshotHash(before)).toBe(snapshotHash(after));
    expect(diffSnapshots(before, after)).toEqual([]);
  });

  it("reports exact values with stable fingerprints and distinguishes cancellation", () => {
    const before = normalizeSnapshot(auction44);
    const after = normalizeSnapshot({ id: "revision-2", notice: {
      ...auction44.notice, cancelled: true, lots: [
        { ...auction44.notice.lots[0], submissionAt: "2026-08-31T08:00:00Z" },
      ],
    } });
    const changes = diffSnapshots(before, after);
    expect(changes).toEqual([
      expect.objectContaining({ field: "cancelled", sourceLotId: null, oldValue: false, newValue: true }),
      expect.objectContaining({ field: "submissionAt", sourceLotId: "lot-1",
        oldValue: "2026-08-28T08:00:00.000Z", newValue: "2026-08-31T08:00:00.000Z" }),
    ]);
    expect(diffSnapshots(before, after)).toEqual(changes);
    expect(new Set(changes.map(({ fingerprint }) => fingerprint)).size).toBe(2);
  });

  it("rejects unknown payload fields, missing stable IDs, and missing deadlines", () => {
    const lot = auction44.notice.lots[0];
    for (const invalid of [{ ...lot, body: "restricted payload" }, { ...lot, sourceLotId: undefined },
      { ...lot, submissionAt: null }, { ...lot, documentLinks: ["https://user:secret@example.test/item"] }]) {
      expect(() => normalizeSnapshot({ ...auction44, notice: { ...auction44.notice, lots: [invalid] } }))
        .toThrow("Invalid EIS source data");
    }
  });

  it("keeps the probe closed without approval and redacts source failures", async () => {
    const config = { EIS_PROBE_REGISTRY_NUMBERS: cases.map(([item]) => item.notice.registryNumber).join(","),
      EIS_PROBE_ENDPOINT: "https://approved.example.test/feed", EIS_PROBE_TOKEN: "test-secret" };
    const open = () => createFixtureSource(cases.slice(0, 5).map(([item]) => item));
    expect(await probeEisSource(config, open)).toEqual({ decision: "NO-GO", reason: "approval_required", rows: [] });
    const result = await probeEisSource({ ...config, EIS_PROBE_APPROVED: "true" }, open);
    expect(result.decision).toBe("NO-GO");
    expect(result.rows).toHaveLength(6);
    expect(result.rows[0]).toMatchObject({ lots: 1, submissionDeadlines: 1, hasChangeMarker: true, changeFeedOk: true });
    expect(result.rows[5]).toMatchObject({ error: "not_found" });
    expect(JSON.stringify(result)).not.toMatch(/test-secret|Ventilation|approved.example/);
  });

  it("requires an observable revision with stable lot identity for all six probe combinations", async () => {
    const config = { EIS_PROBE_REGISTRY_NUMBERS: cases.map(([item]) => item.notice.registryNumber).join(","),
      EIS_PROBE_APPROVED: "true", EIS_PROBE_ENDPOINT: "https://approved.example.test/feed", EIS_PROBE_TOKEN: "test-secret" };
    const current = createFixtureSource(cases.map(([item]) => item));
    expect(await probeEisSource(config, () => current)).toMatchObject({ decision: "NO-GO", reason: "incomplete_coverage" });
    const revised = (unstable = false) => ({
      fetchNotice: current.fetchNotice,
      async fetchChanges(id: string, since: Date) {
        const snapshot = await current.fetchChanges(id, since);
        return normalizeSnapshot({ ...snapshot, notice: { ...snapshot.notice,
          updatedAt: "2026-08-03T08:00:00Z", changeMarker: "revision-2",
          lots: snapshot.notice.lots.map((lot) => ({ ...lot, submissionAt: "2026-08-29T08:00:00Z",
            sourceLotId: unstable ? "different-identity" : lot.sourceLotId })),
        } });
      },
    });
    expect(await probeEisSource(config, () => revised(true))).toMatchObject({ decision: "NO-GO" });
    expect(await probeEisSource(config, () => revised())).toMatchObject({ decision: "GO", reason: "coverage_verified" });
  });
});
