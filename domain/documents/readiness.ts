import { Temporal } from "@js-temporal/polyfill";
import { parsePlainDate } from "../calendar/business-calendar";

export const readinessResults = [
  "ready", "expires_before_submission", "absent", "unknown_expiry", "not_applicable",
] as const;
export type ReadinessResult = (typeof readinessResults)[number];

export interface DocumentReadinessInput {
  submissionAt: Date | null;
  timezone: string;
  present: boolean;
  issuedOn?: string | null;
  expiresOn?: string | null;
  expiresAt?: Date | null;
  maxAgeDays?: number | null;
  notApplicable?: string | null;
}

export const documentCommentLimit = 1000;

export function evaluateDocumentReadiness(input: DocumentReadinessInput): ReadinessResult {
  if (input.notApplicable != null) {
    const reason = input.notApplicable.trim();
    if (!reason || reason.length > documentCommentLimit || reason.includes("\0")) {
      throw new RangeError("A reason is required to exempt a document");
    }
    return "not_applicable";
  }
  if (!input.present) return "absent";
  if (!input.submissionAt || !Number.isFinite(input.submissionAt.getTime())) return "unknown_expiry";
  const submissionDate = Temporal.Instant.fromEpochMilliseconds(input.submissionAt.getTime())
    .toZonedDateTimeISO(input.timezone).toPlainDate();
  const issuedOn = input.issuedOn ? parsePlainDate(input.issuedOn) : null;
  if (issuedOn && Temporal.PlainDate.compare(issuedOn, submissionDate) > 0) return "unknown_expiry";

  const maxAge = input.maxAgeDays;
  if (maxAge != null && (!issuedOn || !Number.isSafeInteger(maxAge) || maxAge < 0 || maxAge > 3660)) {
    return "unknown_expiry";
  }
  const explicitDate = input.expiresOn ? parsePlainDate(input.expiresOn) : null;
  const relativeDate = issuedOn && maxAge != null ? issuedOn.add({ days: maxAge }) : null;
  const expiryInstant = input.expiresAt?.getTime();
  if (expiryInstant !== undefined && !Number.isFinite(expiryInstant)) return "unknown_expiry";
  if (!explicitDate && !relativeDate && expiryInstant === undefined) return "unknown_expiry";
  if ((expiryInstant !== undefined && expiryInstant < input.submissionAt.getTime()) ||
      (explicitDate && Temporal.PlainDate.compare(explicitDate, submissionDate) < 0) ||
      (relativeDate && Temporal.PlainDate.compare(relativeDate, submissionDate) < 0)) {
    return "expires_before_submission";
  }
  return "ready";
}
