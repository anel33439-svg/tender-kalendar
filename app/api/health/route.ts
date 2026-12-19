import { getApplicationDb } from "../../../lib/auth";
import { healthResponse } from "../../../lib/health";
import { pilot } from "../../../db/pilot";
export const dynamic = "force-dynamic";
export async function GET() {
  const result = await healthResponse(() => getApplicationDb()
    .forOrganization(pilot.specialistId, pilot.organizationId).sourceJobs.health(new Date()));
  return Response.json(result.body, {status:result.status, headers:{"Cache-Control":"no-store"}});
}
