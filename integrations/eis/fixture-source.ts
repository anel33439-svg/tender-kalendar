import { normalizeSnapshot } from "../../domain/sources/diff";
import { EisSourceError, registryNumberSchema, sourceIdSchema } from "../../domain/sources/types";
import type { EisSource } from "./source";

export function createFixtureSource(fixtures: readonly unknown[]): EisSource {
  const snapshots = fixtures.map(normalizeSnapshot).sort((a, b) => b.notice.updatedAt.localeCompare(a.notice.updatedAt));
  return {
    async fetchNotice(registryNumber) {
      if (!registryNumberSchema.safeParse(registryNumber).success) throw new EisSourceError("invalid_payload");
      const found = snapshots.find((item) => item.notice.registryNumber === registryNumber);
      if (!found) throw new EisSourceError("not_found");
      return structuredClone(found.notice);
    },
    async fetchChanges(sourceId, since) {
      if (!sourceIdSchema.safeParse(sourceId).success || !Number.isFinite(since.getTime())) {
        throw new EisSourceError("invalid_payload");
      }
      const found = snapshots.find((item) => item.notice.sourceId === sourceId);
      if (!found) throw new EisSourceError("not_found");
      return structuredClone(found);
    },
  };
}
