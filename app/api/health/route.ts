import { loadApplicationHealth } from "../../../lib/application-health";
import { createHealthProbe } from "../../../lib/health";
export const dynamic = "force-dynamic";
const probe = createHealthProbe(loadApplicationHealth);
export async function GET() {
  const result = await probe();
  return Response.json(result.body, {status:result.status, headers:{"Cache-Control":"no-store"}});
}
