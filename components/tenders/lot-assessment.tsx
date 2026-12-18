import { saveLotAssessment } from "@/app/(dashboard)/actions";
import { maxAssessmentAmountMinor, maxReasonLength, minMarginBasisPoints } from "@/domain/tenders/types";
import type { TenderAssessment, TenderLot, TenderNotice } from "@/domain/tenders/types";
import { submissionDeadline } from "@/domain/tenders/plan";
import { ActionForm } from "./action-form";
import { executorLabels, timeLabel } from "./labels";

const feasibilityLabels = {
  feasible: "Выполнимо",
  conditional: "Выполнимо при условиях",
  not_feasible: "Невыполнимо",
};
const securityMethods = { deposit: "Депозит", guarantee: "Банковская гарантия", not_required: "Не требуется" };
const money = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat("ru-RU", { style: "percent", maximumFractionDigits: 2 });
const hourCount = new Intl.NumberFormat("ru-RU", { style: "unit", unit: "hour", unitDisplay: "short" });
const absent = "Не указано";

function amount(minor: number | null | undefined) {
  return minor == null ? absent : money.format(minor / 100);
}

function inputAmount(minor: number | null | undefined) {
  return minor == null ? "" : String(minor / 100);
}

export function LotAssessment({ lot, notice, assessment, editable, officialSecurity, dossier, zone, now }: {
  lot: TenderLot; notice: TenderNotice; assessment: TenderAssessment | null; editable: boolean;
  officialSecurity: number | null; dossier: { valid: number; required: number } | null;
  zone: string; now: Date;
}) {
  const submissionAt = submissionDeadline(lot);
  const hours = submissionAt ? Math.floor((submissionAt.getTime() - now.getTime()) / 3_600_000) : null;
  const remaining = hours === null ? null : hours < 0 ? "Срок истёк"
    : hours === 0 ? "Осталось менее часа" : `До подачи ${hourCount.format(hours)}`;
  const securityMethod = assessment?.bidSecurityMethod ? securityMethods[assessment.bidSecurityMethod] : null;
  const bidAmount = officialSecurity ?? assessment?.bidSecurityAmountMinor;
  return (
    <section className="panel lot-section" aria-labelledby="assessment-title">
      <div className="section-head">
        <h2 id="assessment-title">Сводка для директора</h2>
      </div>
      <dl className="change-values assessment-summary">
        <div><dt>Предмет и заказчик</dt><dd>{notice.title}<br />{notice.customerName ?? "Заказчик не указан"}</dd></div>
        <div><dt>Начальная цена и себестоимость</dt><dd>{amount(assessment?.initialPriceMinor)} / {amount(assessment?.estimatedCostMinor)}</dd></div>
        <div><dt>Предполагаемая маржа</dt><dd>{assessment?.estimatedMarginBps == null ? absent : percent.format(assessment.estimatedMarginBps / 10_000)}</dd></div>
        <div><dt>Обеспечение заявки</dt><dd>{securityMethod ?? "Способ не указан"}{bidAmount != null && <><br />{amount(bidAmount)}{officialSecurity != null && " (ЕИС)"}</>}</dd></div>
        <div><dt>Документация и выполнимость</dt><dd>
          {assessment?.documentationReviewed ? "Документация изучена" : "Изучение не подтверждено"}<br />
          {assessment?.technicalFeasibility ? feasibilityLabels[assessment.technicalFeasibility] : "Техническая оценка не указана"}
          {assessment && ` / ${executorLabels[assessment.executorRole]}`}
        </dd></div>
        <div><dt>Срок подачи</dt><dd>{submissionAt ? <><time dateTime={submissionAt.toISOString()}>{timeLabel(submissionAt, zone)}</time><br />{remaining}</> : absent}</dd></div>
        <div><dt>Корпоративное досье на дату подачи</dt><dd>{dossier ? `Действительны ${dossier.valid} из ${dossier.required} обязательных документов` : "Проверка недоступна"}</dd></div>
        <div><dt>Критические требования и риски</dt><dd>{assessment?.keyRisks ?? absent}</dd></div>
      </dl>
      {editable && <details className="add-requirement" open={!assessment}>
        <summary>Заполнить оценку лота</summary>
        <ActionForm action={saveLotAssessment.bind(null, lot.id)} className="stack-form" preserveFields>
          <label><input type="checkbox" name="documentationReviewed" defaultChecked={assessment?.documentationReviewed} /> Документация изучена</label>
          <div className="fields">
            <label className="field">Техническая выполнимость
              <select name="feasibility" defaultValue={assessment?.technicalFeasibility ?? ""}>
                <option value="">Не оценена</option>
                {Object.entries(feasibilityLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </label>
            <label className="field">Кто проводил оценку
              <select name="executorRole" defaultValue={assessment?.executorRole ?? "engineer"}>
                <option value="engineer">{executorLabels.engineer}</option>
                <option value="specialist">{executorLabels.specialist}</option>
              </select>
            </label>
            <label className="field">Начальная цена, ₽
              <input name="initialPrice" type="number" min="0" max={maxAssessmentAmountMinor / 100} step=".01" defaultValue={inputAmount(assessment?.initialPriceMinor)} />
            </label>
            <label className="field">Предварительная себестоимость, ₽
              <input name="estimatedCost" type="number" min="0" max={maxAssessmentAmountMinor / 100} step=".01" defaultValue={inputAmount(assessment?.estimatedCostMinor)} />
            </label>
            <label className="field">Предполагаемая маржа, %
              <input name="estimatedMargin" type="number" min={minMarginBasisPoints / 100} max="100" step=".01" defaultValue={inputAmount(assessment?.estimatedMarginBps)} />
            </label>
            <label className="field">Сумма обеспечения заявки, ₽
              <input name="securityAmount" type="number" min="0" max={maxAssessmentAmountMinor / 100} step=".01" defaultValue={inputAmount(assessment?.bidSecurityAmountMinor)} />
            </label>
            <label className="field">Способ обеспечения заявки
              <select name="securityMethod" defaultValue={assessment?.bidSecurityMethod ?? ""}>
                <option value="">Не указан</option>
                {Object.entries(securityMethods).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </label>
            <label className="field wide">Критические требования и риски
              <textarea name="keyRisks" rows={3} maxLength={maxReasonLength} defaultValue={assessment?.keyRisks ?? ""} />
            </label>
          </div>
          <button className="button">Сохранить оценку</button>
        </ActionForm>
      </details>}
    </section>
  );
}
