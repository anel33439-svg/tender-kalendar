import { createHash } from "node:crypto";
import { EisSourceError, lotChangeFields, noticeChangeFields, sourceSnapshotSchema, sourceUrlSchema } from "./types";
import type { SourceChange, SourceChangeValue, SourceSnapshot } from "./types";

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value).sort(([a], [b]) => a < b ? -1 : Number(a !== b));
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

const digest = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
export const snapshotHash = (snapshot: SourceSnapshot) => digest(snapshot.notice);

export function normalizeSnapshot(value: unknown): SourceSnapshot {
  const parsed = sourceSnapshotSchema.safeParse(value);
  if (!parsed.success || Buffer.byteLength(canonicalJson(parsed.data)) > 256 * 1024) {
    throw new EisSourceError("invalid_payload");
  }
  return parsed.data;
}

function publicLink(link: string | null, fallback = false): string | null {
  if (!link) return null;
  const parsed = sourceUrlSchema.safeParse(link);
  if (parsed.success) return parsed.data;
  if (fallback) {
    const withoutFragment = sourceUrlSchema.safeParse(link.split("#", 1)[0]);
    if (withoutFragment.success) return withoutFragment.data;
    const base = sourceUrlSchema.safeParse(link.split(/[?#]/, 1)[0]);
    if (base.success) return base.data;
  }
  return null;
}

function publicLinks(links: string[]): string[] {
  return [...new Set(links.map((link) => publicLink(link)).filter((link) => link !== null))].sort();
}

/** Draft versions could retain more URL metadata than the current source contract. */
export function cleanSnapshotLinks(snapshot: SourceSnapshot): SourceSnapshot {
  const { notice } = snapshot;
  const sourceUrl = publicLink(notice.sourceUrl, true);
  if (!sourceUrl) throw new EisSourceError("invalid_payload");
  return { ...snapshot, notice: {
    ...notice, sourceUrl, platformUrl: publicLink(notice.platformUrl, true),
    documentLinks: publicLinks(notice.documentLinks),
    lots: notice.lots.map((lot) => ({ ...lot, documentLinks: publicLinks(lot.documentLinks) })),
  } };
}

export function diffSnapshots(previousInput: SourceSnapshot, nextInput: SourceSnapshot): SourceChange[] {
  const previous = cleanSnapshotLinks(previousInput);
  const next = cleanSnapshotLinks(nextInput);
  if (previous.notice.sourceId !== next.notice.sourceId || previous.notice.registryNumber !== next.notice.registryNumber) {
    throw new EisSourceError("invalid_payload");
  }
  const changes: SourceChange[] = [];
  const beforeHash = snapshotHash(previous);
  const afterHash = snapshotHash(next);
  if (beforeHash === afterHash) return changes;
  function compare(
    field: SourceChange["field"], sourceLotId: string | null, oldValue: SourceChangeValue, newValue: SourceChangeValue,
  ) {
    if (canonicalJson(oldValue) === canonicalJson(newValue)) return;
    const fingerprint = digest([previous.id, beforeHash, next.id, afterHash, field, sourceLotId, oldValue, newValue]);
    changes.push({ field, sourceLotId, oldValue, newValue, fingerprint });
  }
  for (const field of noticeChangeFields) compare(field, null, previous.notice[field], next.notice[field]);
  const oldLots = new Map(previous.notice.lots.map((lot) => [lot.sourceLotId, lot]));
  const newLots = new Map(next.notice.lots.map((lot) => [lot.sourceLotId, lot]));
  for (const id of [...new Set([...oldLots.keys(), ...newLots.keys()])].sort()) {
    const before = oldLots.get(id);
    const after = newLots.get(id);
    if (!before || !after) {
      compare("lotPresent", id, Boolean(before), Boolean(after));
      continue;
    }
    for (const field of lotChangeFields) compare(field, id, before[field], after[field]);
  }
  return changes;
}
