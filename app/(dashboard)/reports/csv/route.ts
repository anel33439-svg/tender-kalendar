import { dashboardAccess } from "@/lib/dashboard-access";
import { reportCsv } from "@/domain/metrics/report";

export async function GET() {
  const { scope } = await dashboardAccess();
  return new Response(reportCsv(await scope.metrics.report()), { headers: {
    "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="pilot.csv"',
    "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
  } });
}
