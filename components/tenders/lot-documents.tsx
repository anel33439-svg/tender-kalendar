import { Check, FileWarning } from "lucide-react";
import Link from "next/link";
import { changeLot, saveDocument } from "@/app/(dashboard)/actions";
import type { DossierDocument, LotRequiredDocument } from "@/domain/tenders/plan";
import type { ReadinessResult } from "@/domain/documents/readiness";
import type { TenderLot } from "@/domain/tenders/types";
import { ActionForm } from "./action-form";
import { documentLabels, readinessLabels, safeLink } from "./labels";

type Row = LotRequiredDocument & { readiness: ReadinessResult };
export function LotDocuments({ lot, documents, dossier, confirmed, ready, diskConnected }: {
  lot: TenderLot; documents: Row[]; dossier: DossierDocument[]; confirmed: boolean; ready: boolean; diskConnected: boolean;
}) {
  const canEdit = lot.sourceListed && ["participating", "preparation", "ready"].includes(lot.status);
  const visible = documents.filter(({ stage }) => stage === "submission" || ["won", "contract_signed", "archived"].includes(lot.status));
  return (
    <section className="panel lot-section" aria-labelledby="documents-title">
      <div className="section-head">
        <div><h2 id="documents-title">Документы</h2><p>{ready ? "Обязательный пакет готов к подаче" :
          confirmed ? "Проверьте незавершённые пункты" : "Подтвердите перечень для этого лота"}</p></div>
        {canEdit && !confirmed && (
          <ActionForm action={changeLot.bind(null, lot.id, "checklist")}>
            <button className="button">Подтвердить перечень</button>
          </ActionForm>
        )}
      </div>
      {visible.map((doc) => {
        const editable = doc.stage === "submission" ? canEdit : lot.sourceListed && lot.status === "won";
        const link = safeLink(doc.externalUrl);
        const good = doc.readiness === "ready" || doc.readiness === "not_applicable";
        return (
          <details className="lot-document" id={`doc-${doc.id}`} key={doc.id}
            open={doc.key === "technical_proposal" ? true : undefined}>
            <summary>
              <span>{doc.title}{!doc.required && <span className="subtle"> — по требованиям закупки</span>}</span>
              <span className={good ? "doc-state good" : "doc-state"}>
                {good ? <Check size={15} aria-hidden="true" /> : <FileWarning size={15} aria-hidden="true" />}
                {doc.kind === "dossier" ? readinessLabels[doc.readiness] : documentLabels[doc.status]}
              </span>
            </summary>
            {editable ? (
              <div role="group" aria-label={doc.title}>
                <ActionForm action={saveDocument.bind(null, lot.id, doc.id)} className="stack-form document-form">
                  <div className="fields">
                    <label className="field">Состояние документа
                      <select name="status" defaultValue={doc.status}>
                        {Object.entries(documentLabels).map(([status, label]) => <option key={status} value={status}>{label}</option>)}
                      </select>
                    </label>
                    {doc.kind === "dossier" && (
                      <label className="field">Документ из досье
                        <select name="dossierDocumentId" defaultValue={doc.dossierDocumentId ?? ""}>
                          <option value="">По сроку действия</option>
                          {dossier.filter(({ type }) => type === doc.dossierType).map(({ id, title }) =>
                            <option key={id} value={id}>{title}</option>)}
                        </select>
                      </label>
                    )}
                    <label className="field">Ссылка на файл<input type="url" name="externalUrl" maxLength={2048} defaultValue={doc.externalUrl ?? ""} /></label>
                    <label className="field">Комментарий или причина неприменимости<input name="comment" maxLength={1000} defaultValue={doc.comment ?? ""} /></label>
                  </div>
                  <button className="button">Сохранить документ</button>
                </ActionForm>
                {diskConnected && doc.kind !== "dossier" && <Link className="back-link document-form"
                  href={`/documents?browse=1&lot=${lot.id}&document=${doc.id}#disk-picker`}>Выбрать с Яндекс Диска</Link>}
              </div>
            ) : <p className="document-form">{doc.comment || documentLabels[doc.status]}</p>}
            {doc.diskPath && <p className="subtle document-form document-path">Путь на Диске: {doc.diskPath.slice(6)}</p>}
            {link && <a className="back-link document-form" href={link} rel="noreferrer">{doc.diskPath ? "Открыть в Яндекс Диске" : "Открыть файл"}</a>}
          </details>
        );
      })}
      {canEdit && (
        <details className="add-requirement">
          <summary>Добавить обязательный документ</summary>
          <ActionForm action={changeLot.bind(null, lot.id, "requirement")} className="stack-form">
            <label className="field">Название требования<input name="title" maxLength={250} required /></label>
            <button className="button">Добавить требование</button>
          </ActionForm>
        </details>
      )}
    </section>
  );
}
