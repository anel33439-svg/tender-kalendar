import { normalizeSnapshot } from "../../domain/sources/diff";
import {
  EisSourceError, registryNumberSchema, sourceErrorCodes, sourceUrlSchema,
} from "../../domain/sources/types";
import type { SourceErrorCode, SourceNotice } from "../../domain/sources/types";
import type { EisSource } from "./source";

interface ProbeRow {
  sample: number;
  latencyMs: number;
  law?: SourceNotice["law"];
  procedure?: SourceNotice["procedure"];
  lots?: number;
  submissionDeadlines?: number;
  procedureDates?: number;
  bidSecurityValues?: number;
  contractSecurityValues?: number;
  hasPlatformLink?: boolean;
  lastUpdatedAt?: string;
  hasChangeMarker?: boolean;
  changeFeedOk?: boolean;
  revisionObserved?: boolean;
  stableLotIdentity?: boolean;
  error?: SourceErrorCode;
}

interface ProbeResult {
  decision: "GO" | "NO-GO";
  reason: "approval_required" | "invalid_config" | "source_unavailable" | "incomplete_coverage" | "coverage_verified";
  rateLimitPerMinute?: number;
  rows: ProbeRow[];
}

/** The approved provider factory owns transport timeouts and rate limiting. */
export async function probeEisSource(
  env: Record<string, string | undefined>,
  open: (config: { endpoint: string; token: string }) => EisSource,
): Promise<ProbeResult> {
  if (env.EIS_PROBE_APPROVED !== "true") return { decision: "NO-GO", reason: "approval_required", rows: [] };
  const endpoint = sourceUrlSchema.safeParse(env.EIS_PROBE_ENDPOINT);
  const token = env.EIS_PROBE_TOKEN?.trim();
  const numbers = env.EIS_PROBE_REGISTRY_NUMBERS?.split(",").map((value) => value.trim()) ?? [];
  if (!endpoint.success || !token || numbers.length < 5 || numbers.length > 10 ||
    new Set(numbers).size !== numbers.length || numbers.some((value) => !registryNumberSchema.safeParse(value).success)) {
    return { decision: "NO-GO", reason: "invalid_config", rows: [] };
  }
  let source: EisSource;
  try {
    source = open({ endpoint: endpoint.data, token });
  } catch {
    return { decision: "NO-GO", reason: "source_unavailable", rows: [] };
  }
  const rows: ProbeRow[] = [];
  const combinations = new Set<string>();
  for (const [index, number] of numbers.entries()) {
    const start = performance.now();
    const elapsed = () => Math.round(performance.now() - start);
    try {
      const initial = normalizeSnapshot({ id: "probe", notice: await source.fetchNotice(number) }).notice;
      const next = normalizeSnapshot(await source.fetchChanges(initial.sourceId, new Date(initial.updatedAt))).notice;
      if (initial.registryNumber !== number || next.registryNumber !== number || next.sourceId !== initial.sourceId) {
        throw new EisSourceError("invalid_payload");
      }
      const changeFeedOk = next.updatedAt >= initial.updatedAt;
      const revisionObserved = next.updatedAt > initial.updatedAt &&
        Boolean(initial.changeMarker && next.changeMarker && initial.changeMarker !== next.changeMarker);
      const initialIds = new Set(initial.lots.map((lot) => lot.sourceLotId));
      const stableLotIdentity = next.lots.some((lot) => initialIds.has(lot.sourceLotId));
      if (revisionObserved && stableLotIdentity && initial.law === next.law && initial.procedure === next.procedure) {
        combinations.add(`${next.law}:${next.procedure}`);
      }
      rows.push({
        sample: index + 1, latencyMs: elapsed(), law: next.law, procedure: next.procedure,
        lots: next.lots.length, submissionDeadlines: next.lots.length,
        procedureDates: next.lots.filter((lot) => lot.procedureAt).length,
        bidSecurityValues: next.lots.filter((lot) => lot.bidSecurity).length,
        contractSecurityValues: next.lots.filter((lot) => lot.contractSecurity).length,
        hasPlatformLink: Boolean(next.platformUrl), lastUpdatedAt: next.updatedAt,
        hasChangeMarker: Boolean(next.changeMarker), changeFeedOk, revisionObserved, stableLotIdentity,
      });
    } catch (error) {
      const code = error instanceof EisSourceError && sourceErrorCodes.includes(error.code) ? error.code : "unavailable";
      rows.push({ sample: index + 1, latencyMs: elapsed(), error: code });
    }
  }
  const covered = combinations.size === 6 && rows.every(({ error, hasChangeMarker, changeFeedOk }) =>
    !error && hasChangeMarker && changeFeedOk);
  const limit = source.rateLimitPerMinute;
  return {
    decision: covered ? "GO" : "NO-GO", reason: covered ? "coverage_verified" : "incomplete_coverage",
    rateLimitPerMinute: limit && Number.isSafeInteger(limit) && limit > 0 ? limit : undefined, rows,
  };
}
