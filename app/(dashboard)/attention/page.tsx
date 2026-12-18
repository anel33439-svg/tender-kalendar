import Link from "next/link";
import { AttentionQueue } from "@/components/attention/queue";
import { attentionQueue } from "@/domain/tenders/dashboard";
import { dashboardAccess } from "@/lib/dashboard-access";

export default async function AttentionPage() {
  const { scope, organization } = await dashboardAccess();
  const rows = attentionQueue(await scope.getDashboardData(), organization.timezone, new Date());
  return (
    <>
      <header className="page-head">
        <div><h1>Внимание</h1><p>Действия по закупкам в порядке срочности</p></div>
        <Link className="button primary" href="/tenders?add=1">Добавить тендер</Link>
      </header>
      <AttentionQueue rows={rows} zone={organization.timezone} />
    </>
  );
}
