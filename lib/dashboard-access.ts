import "server-only";
import { cache } from "react";
import { getApplicationDb, requireSpecialistSession } from "./auth";

export const dashboardAccess = cache(async () => {
  const { userId, organizationId } = await requireSpecialistSession();
  const scope = getApplicationDb().forOrganization(userId, organizationId);
  const organization = await scope.getOrganization();
  return { scope, organization };
});
