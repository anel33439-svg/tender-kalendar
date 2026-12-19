import Link from "next/link";
import { redirect } from "next/navigation";
import { dashboardAccess } from "@/lib/dashboard-access";
import { diskSettings } from "@/lib/disk-config";
import { getEnv } from "@/lib/env";
import { maximumDuration } from "@/domain/calendar/schedule";
import { connectDisk, disconnectDisk } from "../documents/actions";

const procedures = {
  electronic_auction: "Электронный аукцион",
  electronic_request_for_quotations: "Запрос котировок",
  electronic_competition: "Электронный конкурс",
};
const units = { business_days: "раб. дн.", calendar_days: "кал. дн.", hours: "ч" };

async function save(data: FormData) {
  "use server";
  const { scope } = await dashboardAccess();
  try {
    if (data.has("template")) {
      const template = (await scope.listProcedureTemplates()).find(t => t.id === data.get("template"));
      if (!template) throw new Error();
      const tasks = template.tasks.map(t => {
        if (!t.duration) return t;
        const amount = data.get("rule-" + t.key);
        if (!amount) throw new Error();
        return { ...t, duration: { ...t.duration, amount: Number(amount) } };
      });
      await scope.saveProcedureTemplate(template.id, { tasks, documents: template.documents });
    } else if (data.has("date")) {
      if (!["work","off"].includes(String(data.get("kind")))) throw new Error();
      await scope.importCalendarDays([{ date: String(data.get("date")), isBusinessDay: data.get("kind") === "work",
        verifiedAt: new Date(), source: "manual" }]);
    } else {
      await scope.metrics.configure({ timezone: String(data.get("timezone")).trim(),
        approachingHours: Number(data.get("hours")), directorDays: Number(data.get("days")),
        telegram: data.has("telegram"), max: data.has("max"), monitoring: data.has("monitoring") });
    }
  } catch { redirect("/settings?error=1"); }
  redirect("/settings?saved=1");
}

export default async function Settings({ searchParams }: { searchParams: Promise<{ saved?: string; error?: string }> }) {
  const { organization, scope } = await dashboardAccess();
  const disk = diskSettings();
  const [options, templates, days, status, query] = await Promise.all([scope.metrics.settings(),
    scope.listProcedureTemplates(), scope.listCalendarDays(), scope.yandexDisk(disk).status(), searchParams]);
  const env = getEnv();
  return <div className="detail-main">
    <header className="page-head"><div><h1>Настройки</h1><p>{organization.name}</p></div></header>
    {query.error && <p role="alert">Не удалось сохранить. Проверьте значения и повторите попытку.</p>}
    {query.saved && <p className="information" role="status">Сохранено</p>}
    <form className="panel context-panel form-body" action={save}>
      <h2>Время и уведомления</h2>
      <label className="field">Часовой пояс IANA<input name="timezone" required defaultValue={organization.timezone} list="zones" /></label>
      <datalist id="zones">{Intl.supportedValuesOf("timeZone").map(zone => <option key={zone} value={zone} />)}</datalist>
      <div className="fields">
        <label className="field">До срока, часов<input type="number" min="1" max="8760" name="hours" required defaultValue={options.approachingHours} /></label>
        <label className="field">До подачи без решения директора, дней<input type="number" min="1" max="365" name="days" required defaultValue={options.directorDays} /></label>
      </div>
      <label><input type="checkbox" name="telegram" defaultChecked={options.telegram} /> Telegram · {env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID ? "настроен" : "не настроен"}</label>
      <label><input type="checkbox" name="max" defaultChecked={options.max} /> MAX · {env.MAX_BOT_TOKEN && env.MAX_CHAT_ID ? "настроен" : "не настроен"}</label>
      <h2>Источник</h2>
      <label><input type="checkbox" name="monitoring" defaultChecked={options.monitoring} /> Проверять активные извещения в тестовом режиме</label>
      <p className="subtle">Прямой доступ к ЕИС отключён. В ручном режиме запросов к источнику нет.</p>
      <button className="button primary">Сохранить настройки</button>
    </form>
    <section className="panel context-panel form-body"><h2>Сроки подготовки</h2>
      <p className="subtle">Изменения применяются к новым планам. Уже созданные задачи сохраняют сроки.</p>
      {templates.map(template => <details key={template.id}><summary>{procedures[template.procedure]}</summary>
        <form className="form-body stack-form" action={save}>
          <input type="hidden" name="template" value={template.id} />
          <div className="fields">{template.tasks.map(t => t.duration && <label key={t.key} className="field">
            {t.title}, {units[t.duration.unit]}<input name={"rule-" + t.key} type="number" required min="0"
              max={maximumDuration[t.duration.unit]} defaultValue={t.duration.amount} /></label>)}</div>
          <button className="button">Сохранить сроки</button>
        </form></details>)}
    </section>
    <form className="panel context-panel form-body" action={save}>
      <h2>Исключения рабочего календаря</h2>
      <div className="fields">
        <label className="field">Дата<input type="date" name="date" required /></label>
        <label className="field">Тип дня<select name="kind"><option value="off">Выходной</option><option value="work">Рабочий</option></select></label>
      </div>
      <button className="button">Сохранить день</button>
      <details><summary>Указанные даты ({days.length})</summary>
        {days.map(day => <p key={day.date}>{day.date} · {day.isBusinessDay ? "Рабочий" : "Выходной"}</p>)}
      </details>
    </form>
    <section className="panel context-panel form-body"><h2>Яндекс Диск</h2>
      <p>{status?.disconnectPending ? "Ожидается отключение" : status ? "Подключён" : disk ? "Не подключён" : "Не настроен"}</p>
      {status ? <form action={disconnectDisk}><button className="button">Отключить Яндекс Диск</button></form> :
        disk && <form action={connectDisk}><button className="button">Подключить Яндекс Диск</button></form>}
      <Link href="/documents">Документы и выбор папки</Link>
    </section>
  </div>;
}
