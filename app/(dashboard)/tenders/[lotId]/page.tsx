import Link from "next/link";
import { notFound } from "next/navigation";
import { CircleDot, ClipboardCheck } from "lucide-react";
import { z } from "zod";
import { dashboardAccess } from "@/lib/dashboard-access";
import { activeLot, sourceFieldLabels } from "@/domain/tenders/dashboard";
import { ActionForm } from "@/components/tenders/action-form";
import { LotWorkflow } from "@/components/tenders/lot-workflow";
import { LotTasks } from "@/components/tenders/lot-tasks";
import { LotDocuments } from "@/components/tenders/lot-documents";
import { LotAssessment } from "@/components/tenders/lot-assessment";
import { LotMilestones } from "@/components/tenders/lot-milestones";
import { dossierReadiness, submissionDeadline } from "@/domain/tenders/plan";
import { lawLabels, lotMilestones, lotStatusLabels, platformLabels, procedureLabels, safeLink, securityLabels, timeLabel } from "@/components/tenders/labels";
import { acknowledgeChange, changeLot } from "../../actions";
import { diskSettings } from "@/lib/disk-config";
import { createLotDiskFolders } from "../../documents/actions";

export default async function LotPage({ params }: { params: Promise<{ lotId: string }> }) {
  const { scope, organization } = await dashboardAccess();
  const { lotId } = await params;
  if (!z.uuid().safeParse(lotId).success) notFound();
  const lot = await scope.getLot(lotId);
  if (!lot) notFound();
  const notice = await scope.getNotice(lot.noticeId);
  if (!notice) notFound();
  const history = await scope.getLotHistory(lotId);
  const changes = notice.source === "eis" ? (await scope.listSourceChanges(notice.id))
    .filter(({ lotId: linkedLotId }) => !linkedLotId || linkedLotId === lotId) : [];
  const packageState = lot.planStatus === "generated" ? await scope.getLotPackageReadiness(lotId) : null;
  const diskConfig = diskSettings();
  const diskStatus = diskConfig ? await scope.yandexDisk(diskConfig).status() : null;
  const diskConnected = Boolean(diskStatus && !diskStatus.disconnectPending);
  const zone = organization.timezone;
  const showAssessment = lot.sourceListed && ["found", "assessment", "awaiting_decision"].includes(lot.status);
  const assessment = await scope.getLotAssessment(lotId);
  const showSummary = showAssessment || Boolean(assessment);
  const dossier = packageState || showSummary ? await scope.listDossierDocuments() : [];
  let summaryDossier = null;
  let officialSecurity = null;
  if (showSummary) {
    const template = (await scope.listProcedureTemplates()).find(({ procedure }) => procedure === notice.procedure);
    if (template) {
      const required = template.documents.filter((doc) => doc.kind === "dossier" && doc.stage === "submission" && doc.required);
      summaryDossier = {
        required: required.length,
        valid: required.filter((doc) => dossierReadiness(dossier.filter(({ type }) => type === doc.key),
          submissionDeadline(lot), zone, doc.maxAgeDays) === "ready").length,
      };
    }
    if (notice.source === "eis" && lot.sourceLotId) {
      const { snapshot } = await scope.getSourceState(notice.id);
      officialSecurity = snapshot?.payload.notice.lots.find(({ sourceLotId }) =>
        sourceLotId === lot.sourceLotId)?.bidSecurity?.amountMinor ?? null;
    }
  }
  const showSecurity = lot.sourceListed && ["participating", "preparation", "ready"].includes(lot.status);
  const website = safeLink(notice.platformUrl);
  return (
    <>
      <Link className="back-link" href="/tenders">Все тендеры</Link>
      <header className="page-head detail-head">
        <div><p className="notice-title">{notice.title}{lot.lotNumber ? ` / Лот ${lot.lotNumber}` : ""}</p>
          <h1>{lot.title}</h1><p>{lawLabels[notice.law]} / {procedureLabels[notice.procedure]}</p></div>
        <span aria-label="Статус лота" className="status-pill"><CircleDot size={16} aria-hidden="true" />{lotStatusLabels[lot.status]}</span>
      </header>
      {!lot.sourceListed && <p className="information">Лот исключён из актуального извещения. Здесь доступна его история.</p>}
      <div className="detail-grid">
        <div className="detail-main">
          <LotWorkflow lot={lot} ready={packageState?.ready ?? false} zone={zone} />
          {showSummary && <LotAssessment lot={lot} notice={notice} assessment={assessment} zone={zone}
            editable={showAssessment && lot.status !== "found"} officialSecurity={officialSecurity}
            dossier={summaryDossier} now={new Date()} />}
          {showAssessment && (
            <section className="panel lot-section">
              <div className="section-head">
                <div><h2>Выполнимость</h2><p>Оцените сроки до решения директора.</p></div>
                <ActionForm action={changeLot.bind(null, lot.id, "feasibility")}>
                  <button className="button">Проверить сроки</button>
                </ActionForm>
              </div>
              {!lot.sourceSubmissionAt && !lot.manualSubmissionAt && <p className="section-note">Не указан срок подачи.</p>}
              {history.tasks.filter(({ scheduleState, status }) =>
                scheduleState === "critical_insufficient_time" && !["done", "not_participating"].includes(status)).map((task) =>
                <p key={task.id} className="section-note critical-text">{task.title}. Начать немедленно.</p>)}
            </section>
          )}
          {packageState && <LotDocuments lot={lot} documents={packageState.documents} dossier={dossier}
            confirmed={Boolean(packageState.checklistConfirmedAt)} ready={packageState.ready} diskConnected={diskConnected} />}
          {history.tasks.length > 0 && <LotTasks lotId={lotId} tasks={history.tasks} editable={activeLot(lot)} zone={zone} />}
          {changes.length > 0 && (
            <section className="panel lot-section">
              <div className="section-head"><h2>Изменения ЕИС</h2></div>
              <ul className="plain-list">
                {changes.map((change) => (
                  <li id={`change-${change.id}`} className="task-item" key={change.id}>
                    <strong>{sourceFieldLabels[change.field]}</strong>
                    <p className="subtle">Обнаружено {timeLabel(change.detectedAt, zone)}</p>
                    <dl className="change-values">
                      {([["Было", change.oldValue], ["Стало", change.newValue]] as const).map(([label, value]) => (
                        <div key={label}><dt>{label}</dt><dd>{displayChange(change.field, value, zone)}</dd></div>
                      ))}
                    </dl>
                    {change.affectedTaskIds.length > 0 && <p>Задач пересчитано: {change.affectedTaskIds.length}</p>}
                    {change.reviewState === "review_required" ?
                      <ActionForm action={acknowledgeChange.bind(null, lotId, change.id)}><button className="button">Отметить проверенным</button></ActionForm>
                    : <p className="status-pill"><ClipboardCheck size={16} aria-hidden="true" />Проверено</p>}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {history.events.length > 0 && (
            <section className="panel lot-section">
              <div className="section-head"><h2>История лота</h2></div>
              <ol className="plain-list">
                {history.events.map((event) => (
                  <li className="task-item" key={event.id}>
                    <strong>{lotStatusLabels[event.toStatus]}</strong>
                    <p>Событие: {timeLabel(event.occurredAt, zone)}. Записано: {timeLabel(event.enteredAt, zone)}.</p>
                    {event.reason && <p>{event.reason}</p>}
                  </li>
                ))}
              </ol>
            </section>
          )}
        </div>
        <aside className="detail-context" aria-label="Сведения о лоте">
          <section className="panel context-panel">
            <h2>Сроки и площадка</h2>
            {notice.customerName && <p className="subtle">{notice.customerName}</p>}
            {notice.sourceReference && <p className="subtle">Номер закупки: {notice.sourceReference}</p>}
            <dl className="context-dates">
              {lotMilestones.map(({ label, official, manual: manualField }) => {
                const source = lot[official];
                const manual = lot[manualField];
                return (
                !source && !manual && label !== "Окончание подачи" ? null : <div key={label}>
                  <dt>{label}</dt>
                  {source && <dd><span className="subtle">Официальный</span><time dateTime={source.toISOString()}>{timeLabel(source, zone)}</time></dd>}
                  {manual && <dd><span className="subtle">Введён вручную</span><time dateTime={manual.toISOString()}>{timeLabel(manual, zone)}</time></dd>}
                  {!source && !manual && <dd>Срок не указан</dd>}
                </div>
                );
              })}
            </dl>
            {activeLot(lot) && <LotMilestones lot={lot} zone={zone} />}
            {website && <a href={website} rel="noreferrer">{notice.platform ? platformLabels[notice.platform] : "Открыть площадку"}</a>}
          </section>
          <section className="panel context-panel">
            <h2>Обеспечение заявки</h2>
            {showSecurity ? (
              <ActionForm action={changeLot.bind(null, lotId, "security")} className="stack-form">
                <label className="field">Состояние обеспечения<select name="status" defaultValue={lot.bidSecurityStatus}>
                  {Object.entries(securityLabels).map(([status, label]) => <option key={status} value={status}>{label}</option>)}
                </select></label>
                <label className="field">Фактическое время обеспечения (если выполнено ранее)
                  <input type="datetime-local" name="occurred" />
                </label>
                <button className="button">Сохранить обеспечение</button>
              </ActionForm>
            ) : <p>{securityLabels[lot.bidSecurityStatus]}</p>}
          </section>
          {diskConnected && activeLot(lot) && <section className="panel context-panel">
            <h2>Папки лота</h2>
            {diskStatus?.basePath
              ? <ActionForm action={createLotDiskFolders.bind(null, lotId)}><button className="button">Создать папки на Диске</button></ActionForm>
              : <Link href="/documents?browse=1#disk-picker">Выбрать корпоративную папку</Link>}
          </section>}
          {history.siblings.length > 1 && <section className="panel context-panel">
            <h2>Лоты одной закупки</h2>
            <ul className="plain-list lot-siblings">
              {history.siblings.map((item) => <li key={item.id}>{item.id === lotId ? <strong>{item.title}</strong>
                : <Link href={`/tenders/${item.id}`}>{item.title}</Link>}</li>)}
            </ul>
          </section>}
        </aside>
      </div>
    </>
  );
}

function displayChange(field: string, value: unknown, zone: string): string {
  if (value == null) return "Не указано";
  if (typeof value === "boolean") return value ? "Да" : "Нет";
  if (typeof value === "string") return field.endsWith("At") && Number.isFinite(Date.parse(value)) ? timeLabel(value, zone) : value;
  if (Array.isArray(value)) return value.length ? value.join(", ") : "Нет ссылок";
  if (typeof value === "object" && "amountMinor" in value && typeof value.amountMinor === "number") {
    return new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB" }).format(value.amountMinor / 100);
  }
  return "Не указано";
}
