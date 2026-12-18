import { describe, expect, it } from "vitest";
import { evaluateDocumentReadiness } from "./readiness";

const submissionAt = new Date("2026-12-17T22:00:00Z"); // 18 December in Moscow.
const context = { submissionAt, timezone: "Europe/Moscow" };

describe("document readiness on the submission date", () => {
  it.each([
    [{ present: false }, "absent"],
    [{ present: true }, "unknown_expiry"],
    [{ present: true, expiresOn: "2026-12-17" }, "expires_before_submission"],
    [{ present: true, expiresOn: "2026-12-18" }, "ready"],
    [{ present: true, expiresAt: new Date("2026-12-17T21:59:59Z") }, "expires_before_submission"],
    [{ present: true, expiresAt: submissionAt }, "ready"],
    [{ present: true, maxAgeDays: 4 }, "unknown_expiry"],
    [{ present: true, issuedOn: "2026-12-14", maxAgeDays: 4 }, "ready"],
    [{ present: true, issuedOn: "2026-12-13", maxAgeDays: 4 }, "expires_before_submission"],
    [{ present: true, issuedOn: "2026-12-19", expiresOn: "2026-12-31" }, "unknown_expiry"],
    [{ present: true, expiresOn: "2026-12-31", maxAgeDays: 4 }, "unknown_expiry"],
  ] as const)("evaluates %o as %s", (document, expected) => {
    expect(evaluateDocumentReadiness({ ...context, ...document })).toBe(expected);
  });

  it("requires a reason to exempt a document", () => {
    expect(() => evaluateDocumentReadiness({ ...context, present: false, notApplicable: "   " }))
      .toThrow();
    expect(evaluateDocumentReadiness({ ...context, present: false, notApplicable: "No such requirement" }))
      .toBe("not_applicable");
  });
});
