import Link from "next/link";
import { AddTender } from "@/components/tenders/add-tender";
import { lotStatusLabels, lawLabels, procedureLabels, timeLabel } from "@/components/tenders/labels";
import { attentionQueue, dashboardReadiness } from "@/domain/tenders/dashboard";
import { submissionDeadline } from "@/domain/tenders/plan";
import { dashboardAccess } from "@/lib/dashboard-access";

export default async function TendersPage({ searchParams }: { searchParams: Promise<{ add?: string; check?: string }> }) {
  const { scope, organization } = await dashboardAccess();
  const { add, check } = await searchParams;
  if (add === "1") return (
    <>
      <Link className="back-link" href="/tenders">Все тендеры</Link>
      <header className="page-head"><div><h1>Добавить тендер</h1><p>Одна закупка и отдельный план для каждого лота</p></div></header>
      <AddTender zone={organization.timezone} />
    </>
  );
  const data = await scope.getDashboardData();
  const readiness = dashboardReadiness(data, organization.timezone);
  const visible = data.lots.filter(({ lot }) => lot.sourceListed);
  const riskLotIds = new Set(attentionQueue(data, organization.timezone, new Date())
    .filter(({ risk }) => risk === "critical").map(({ href }) => href.split("#")[0].split("/").at(-1)));
  return (
    <>
      <header className="page-head">
        <div><h1>Тендеры</h1><p>Решения, готовность и сроки по каждому лоту</p></div>
        <Link className="button primary" href="/tenders?add=1">Добавить тендер</Link>
      </header>
      {check && <p role="status" className="form-error">Закупка сохранена. Откройте лот и повторите проверку сроков.</p>}
      {visible.length ? (
        <section className="panel lot-list" aria-label="Список лотов">
          {visible.map(({ lot, notice }) => {
            const deadline = submissionDeadline(lot);
            const packageStatus = readiness.get(lot.id);
            return (
              <article className="lot-list-row" key={lot.id}>
                <div>
                  <span className="subtle">{notice.title}{lot.lotNumber ? ` / Лот ${lot.lotNumber}` : ""}</span>
                  <h2><Link href={`/tenders/${lot.id}`}>{lot.title}</Link></h2>
                  <p>{lawLabels[notice.law]} / {procedureLabels[notice.procedure]}</p>
                </div>
                <div className="lot-list-status">
                  <span className="status-pill">{lotStatusLabels[lot.status]}</span>
                  <span className="subtle">{packageStatus === "ready" ? "Пакет готов" :
                    packageStatus === "incomplete" ? "Пакет неполный" : "Пакет не проверен"}</span>
                  {riskLotIds.has(lot.id) && <span className="critical-text">! Не хватает времени</span>}
                </div>
                <div className="lot-list-date">
                  <span className="subtle">Подача</span>
                  {deadline ? <time dateTime={deadline.toISOString()}>{timeLabel(deadline, organization.timezone)}</time> : <span>Срок не указан</span>}
                </div>
              </article>
            );
          })}
        </section>
      ) : <section className="panel empty-state"><h2>Тендеров пока нет</h2><p>Добавьте закупку и сроки подачи по её лотам.</p></section>}
    </>
  );
}
