import Link from "next/link";
import { AlertCircle, Check, Clock3, FileMinus } from "lucide-react";
import { saveDossier } from "@/app/(dashboard)/documents/actions";
import { dossierTitles, dossierTypes } from "@/domain/documents/templates";
import { evaluateDocumentReadiness } from "@/domain/documents/readiness";
import type { DossierDocument } from "@/domain/tenders/plan";
import { ActionForm } from "@/components/tenders/action-form";
import { executorLabels, safeLink } from "@/components/tenders/labels";

export function DossierForm({ kind, entry, selectedPath }: {
  kind: (typeof dossierTypes)[number]; entry?: DossierDocument; selectedPath?: string;
}) {
  return <ActionForm action={saveDossier.bind(null, kind, entry?.id ?? null, selectedPath ?? null)}
    className="stack-form document-form" preserveFields>
    {selectedPath && <p className="document-path">Выбрано на Диске: {selectedPath.slice("disk:/".length)}.
      Версия будет взята из выбранного файла, если поле оставить пустым. Проверьте даты действия нового документа.</p>}
    <div className="fields">
      <label className="field">Название<input name="title" maxLength={250} required
        defaultValue={entry?.title ?? selectedPath?.split("/").at(-1)} /></label>
      {!selectedPath && <label className="field">Ссылка на файл<input type="url" name="externalUrl" maxLength={2048} defaultValue={entry?.externalUrl ?? ""} /></label>}
      <label className="field">Дата выдачи<input type="date" name="issuedOn" defaultValue={entry?.issuedOn ?? ""} /></label>
      <label className="field">Действует до<input type="date" name="expiresOn" defaultValue={entry?.expiresOn ?? ""} /></label>
      <label className="field">Допустимый возраст в днях<input type="number" min={0} max={3660} step={1} name="maxAgeDays" defaultValue={entry?.maxAgeDays ?? ""} /></label>
      <label className="field">Версия<input name="version" maxLength={100} defaultValue={selectedPath ? "" : entry?.version ?? ""} /></label>
      <label className="field">Ответственный<select name="ownerRole" defaultValue={entry?.ownerRole ?? ""}>
        <option value="">Не указан</option>
        {Object.entries(executorLabels).map(([role, label]) => <option key={role} value={role}>{label}</option>)}
      </select></label>
      <label className="field wide">Комментарий<textarea name="comment" maxLength={1000} defaultValue={entry?.comment ?? ""} /></label>
    </div>
    <button className="button">Сохранить документ</button>
  </ActionForm>;
}

function DossierStatus({ entry, now, timezone }: { entry?: DossierDocument; now: Date; timezone: string }) {
  if (!entry?.externalUrl) return <span className="doc-state"><FileMinus size={15} aria-hidden="true" />Документ отсутствует</span>;
  const current = evaluateDocumentReadiness({ ...entry, present: true, submissionAt: now, timezone });
  if (current === "unknown_expiry") return <span className="doc-state"><AlertCircle size={15} aria-hidden="true" />Проверьте срок действия</span>;
  if (current === "expires_before_submission") return <span className="doc-state critical-text"><AlertCircle size={15} aria-hidden="true" />Срок истёк</span>;
  const next = evaluateDocumentReadiness({ ...entry, present: true, submissionAt: new Date(now.getTime() + 7 * 86_400_000), timezone });
  if (next === "expires_before_submission") return <span className="doc-state"><Clock3 size={15} aria-hidden="true" />Срок скоро истекает</span>;
  return <span className="doc-state good"><Check size={15} aria-hidden="true" />Действует</span>;
}

export function Dossier({ entries, connected, timezone, now }: {
  entries: DossierDocument[]; connected: boolean; timezone: string; now: Date;
}) {
  return <div className="panel dossier-list">
    {dossierTypes.map((kind, index) => {
      const rows = entries.filter((entry) => entry.type === kind);
      return <section className="dossier-type" id={`dossier-${kind}`} aria-labelledby={`title-${kind}`} key={kind}>
        <div className="section-head"><h2 id={`title-${kind}`}>{dossierTitles[index]}</h2>
          {rows.length === 0 && <DossierStatus now={now} timezone={timezone} />}
        </div>
        <ul className="plain-list">
          {rows.map((entry) => {
            const href = safeLink(entry.externalUrl);
            return <li className="dossier-entry" key={entry.id}>
              <div className="section-head">{href ? <a href={href} rel="noreferrer">{entry.title}</a> : <strong>{entry.title}</strong>}
                <DossierStatus entry={entry} now={now} timezone={timezone} /></div>
              {(entry.expiresOn || entry.issuedOn) && <p className="subtle">
                {entry.issuedOn && <>Выдан <time dateTime={entry.issuedOn}>{entry.issuedOn.split("-").reverse().join(".")}</time>. </>}
                {entry.expiresOn && <>Действует до <time dateTime={entry.expiresOn}>{entry.expiresOn.split("-").reverse().join(".")}</time>.</>}
              </p>}
              {entry.diskPath && <p className="subtle document-path">Путь на Диске: {entry.diskPath.slice(6)}</p>}
              <details><summary>Изменить сведения</summary><DossierForm kind={kind} entry={entry} />
                {connected && <Link href={`/documents?browse=1&type=${kind}&entry=${entry.id}#disk-picker`}>Заменить с Диска</Link>}
              </details>
            </li>;
          })}
        </ul>
        <div className="dossier-actions">
          <details><summary>Добавить документ</summary><DossierForm kind={kind} /></details>
          {connected && <Link href={`/documents?browse=1&type=${kind}#disk-picker`}>Выбрать с Диска</Link>}
        </div>
      </section>;
    })}
  </div>;
}
