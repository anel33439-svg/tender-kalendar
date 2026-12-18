import { z } from "zod";
import { tenderLaws, tenderPlatforms, tenderProcedures } from "../tenders/types";

export const registryNumberSchema = z.string().regex(/^\d{1,32}$/);
export const sourceIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/);
const text = z.string().trim().min(1).max(500).regex(/^[^\u0000-\u001f\u007f]+$/u);
const publicLinkParameters = new Set(["regNumber", "purchaseNumber", "noticeNumber", "lotNumber", "id"]);
export const sourceUrlSchema = z.string().max(2048).transform((value, ctx) => {
  const url = URL.parse(value);
  const params = url ? [...url.searchParams] : [];
  if (!url || url.protocol !== "https:" || url.username || url.password || url.href.includes("#") ||
    params.some(([name, parameter]) => !publicLinkParameters.has(name) || !registryNumberSchema.safeParse(parameter).success) ||
    new Set(params.map(([name]) => name)).size !== params.length || url.href.length > 2048) {
    ctx.addIssue({ code: "custom", message: "Invalid source URL" });
    return z.NEVER;
  }
  if (params.length) url.searchParams.sort();
  else url.search = "";
  return url.href;
});
const instant = z.iso.datetime({ offset: true }).transform((value) => new Date(value).toISOString());
const optionalInstant = instant.nullish().transform((value) => value ?? null);
const links = z.array(sourceUrlSchema).max(32).default([]).transform((values) => [...new Set(values)].sort());
const security = z.strictObject({
  amountMinor: z.int().nonnegative().nullable(),
  currency: z.literal("RUB"),
}).nullish().transform((value) => value ?? null);
const sourceLotSchema = z.strictObject({
  sourceLotId: sourceIdSchema, lotNumber: sourceIdSchema, title: text, submissionAt: instant,
  procedureAt: optionalInstant, bidSecurityAt: optionalInstant,
  contractSecurityAt: optionalInstant, contractSigningAt: optionalInstant,
  bidSecurity: security, contractSecurity: security, documentLinks: links, cancelled: z.boolean().default(false),
});
const sourceNoticeSchema = z.strictObject({
  sourceId: sourceIdSchema, registryNumber: registryNumberSchema, title: text, customerName: text.nullable(),
  sourceUrl: sourceUrlSchema, law: z.enum(tenderLaws), procedure: z.enum(tenderProcedures),
  platform: z.enum(tenderPlatforms).nullable(), platformUrl: sourceUrlSchema.nullable(),
  updatedAt: instant, changeMarker: sourceIdSchema.nullable(), cancelled: z.boolean(), documentLinks: links,
  lots: z.array(sourceLotSchema).min(1).max(100).refine((lots) =>
    new Set(lots.map(({ lotNumber }) => lotNumber)).size === lots.length &&
    new Set(lots.map(({ sourceLotId }) => sourceLotId)).size === lots.length)
    .transform((lots) => lots.sort((a, b) => a.sourceLotId < b.sourceLotId ? -1 : Number(a.sourceLotId !== b.sourceLotId))),
});
export const sourceSnapshotSchema = z.strictObject({ id: sourceIdSchema, notice: sourceNoticeSchema });
export type SourceNotice = z.output<typeof sourceNoticeSchema>;
export type SourceLot = z.output<typeof sourceLotSchema>;
export type SourceSnapshot = z.output<typeof sourceSnapshotSchema>;

export const noticeChangeFields = [
  "title", "customerName", "sourceUrl", "law", "procedure", "platform", "platformUrl", "documentLinks",
  "changeMarker", "cancelled",
] as const satisfies readonly (keyof SourceNotice)[];
export const lotDateFields = [
  "submissionAt", "procedureAt", "bidSecurityAt", "contractSecurityAt", "contractSigningAt",
] as const satisfies readonly (keyof SourceLot)[];
export const lotChangeFields = [
  "lotNumber", "title", ...lotDateFields, "bidSecurity", "contractSecurity", "documentLinks", "cancelled",
] as const satisfies readonly (keyof SourceLot)[];
export const sourceChangeFields = [
  ...noticeChangeFields, "lotNumber", ...lotDateFields, "bidSecurity", "contractSecurity", "lotPresent",
] as const;

export type SourceChangeValue = SourceNotice[(typeof noticeChangeFields)[number]]
  | SourceLot[(typeof lotChangeFields)[number]] | null;
export interface SourceChange {
  field: (typeof sourceChangeFields)[number];
  sourceLotId: string | null;
  oldValue: SourceChangeValue;
  newValue: SourceChangeValue;
  fingerprint: string;
}

export const sourceErrorCodes = ["invalid_payload", "not_found", "unavailable", "rate_limited", "denied"] as const;
export type SourceErrorCode = (typeof sourceErrorCodes)[number];
const sourceMessages: Record<SourceErrorCode, string> = {
  invalid_payload: "Invalid EIS source data", not_found: "EIS notice not found",
  unavailable: "EIS source unavailable", rate_limited: "EIS source rate limit reached", denied: "EIS source access denied",
};
export class EisSourceError extends Error {
  constructor(readonly code: SourceErrorCode) {
    super(sourceMessages[code]);
    this.name = "EisSourceError";
  }
}
