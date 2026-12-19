import { redirect } from "next/navigation";
import { dashboardAccess } from "@/lib/dashboard-access";
import { keys, labels, monthOf, outcomeLabel } from "@/domain/metrics/report";
import { PilotTable } from "@/components/reports/pilot-table";

async function saveBaseline(data: FormData) {
  "use server";
  const { scope } = await dashboardAccess();
  try {
    const entries = keys.filter(k => data.get(k)).map(k => [k, Number(data.get(k))]);
    await scope.metrics.saveBaseline(String(data.get("month")), Object.fromEntries(entries));
  } catch { redirect("/reports?error=1"); }
  redirect("/reports?saved=1");
}

export default async function Reports({ searchParams }: { searchParams: Promise<{ error?: string; saved?: string }> }) {
  const { scope, organization } = await dashboardAccess();
  const report = await scope.metrics.report();
  const query = await searchParams;
  return <div className="detail-main">
    <header className="page-head"><div><h1>Отчёты</h1><p>Результаты пилота · {organization.timezone}</p></div>
      <a className="button primary" href="/reports/csv" download>Скачать CSV</a></header>
    {query.error && <p role="alert">Проверьте месяц и значения. Готовых пакетов должно быть не больше числа лотов.</p>}
    {query.saved && <p role="status">База сохранена</p>}
    <p>{report.imported ? "Первый месяц сравнивается с историческими данными." :
      "Первый месяц формирует базу. Сравнение начинается со второго месяца."}</p>
    <PilotTable report={report} />
    <p className="subtle">Прочерк означает отсутствие данных. Пропуски определяются по фактическому времени события. Поздний ввод учтён отдельно.
      Готовность учитывает лоты с наступившим внутренним сроком подачи. Время обнаружения отсчитывается от обновления извещения.</p>
    <details className="panel context-panel" open={Boolean(query.error)}>
      <summary>Исторические данные</summary>
      <form className="stack-form" action={saveBaseline}>
        <p>Введите показатели за месяц до пилота. Оставьте неизвестные значения пустыми. Очистите все показатели, чтобы убрать базу.</p>
        <label className="field">Первый месяц пилота<input type="month" name="month" required min="2000-01"
          max={monthOf(new Date(), organization.timezone)} defaultValue={report.months[0].month} /></label>
        <div className="fields">{keys.map(key => <label className="field" key={key}>{labels[key]}
          <input type="number" min={0} step={["reaction", "detection"].includes(key) ? "any" : 1}
            name={key} defaultValue={report.imported ? report.baseline[key] ?? undefined : undefined} /></label>)}</div>
        <button className="button">Сохранить базу</button>
      </form>
    </details>
    <section className="panel context-panel"><h2>Причины отказов, возвратов и отклонений</h2>
      {!report.months.some(m => m.reasons.length) && <p>Нет записей за период</p>}
      {report.months.map(m => m.reasons.map((r,i) => <p key={m.month + i}>{m.month} · {outcomeLabel(r)} · {r.reason}</p>))}
    </section>
  </div>;
}
