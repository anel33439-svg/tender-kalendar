import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type * as schema from "../../db/schema";
import { auditLog } from "../../db/schema/audit";
import { lotDecisions, lotStatusHistory } from "../../db/schema/tenders";
import type { SpecialistSession } from "../../lib/auth-config";
import type { LotStatus } from "./types";
import type { resolveLotTransition } from "./workflow";

export async function recordLotTransition<Driver extends PgQueryResultHKT>(
  tx: Pick<PgDatabase<Driver, typeof schema>, "insert">,
  actor: SpecialistSession, lotId: string, fromStatus: LotStatus,
  transition: ReturnType<typeof resolveLotTransition>,
) {
  const { organizationId, userId } = actor;
  const { to, occurredAt, reason, decision } = transition;
  const record = { organizationId, lotId, recordedByUserId: userId, occurredAt, reason };
  await tx.insert(lotStatusHistory).values({ ...record, fromStatus, toStatus: to, incompletePackage: transition.incompletePackage });
  if (decision) await tx.insert(lotDecisions).values({ ...record, decision });
  await tx.insert(auditLog).values({
    organizationId, userId, action: "lot.update", objectType: "lot", objectId: lotId,
  });
}
