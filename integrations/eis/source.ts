import type { SourceNotice, SourceSnapshot } from "../../domain/sources/types";

export interface EisSource {
  fetchNotice(registryNumber: string): Promise<SourceNotice>;
  /** Returns the latest full snapshot. An unchanged source may return the same snapshot ID. */
  fetchChanges(sourceId: string, since: Date): Promise<SourceSnapshot>;
  rateLimitPerMinute?: number;
}
