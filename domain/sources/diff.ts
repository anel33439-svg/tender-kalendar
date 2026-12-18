import { createHash } from "node:crypto";
import { EisSourceError, lotChangeFields, noticeChangeFields, sourceSnapshotSchema } from "./types";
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

export function diffSnapshots(previous: SourceSnapshot, next: SourceSnapshot): SourceChange[] {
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
