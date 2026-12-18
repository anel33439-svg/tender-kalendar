"use client";

import { useState } from "react";
import Link from "next/link";
import { addTender } from "@/app/(dashboard)/actions";
import { lawLabels, platformLabels, procedureLabels } from "./labels";
import { ActionForm } from "./action-form";

export function options(labels: Record<string, string>) {
  return Object.entries(labels).map(([key, label]) => <option key={key} value={key}>{label}</option>);
}

export function AddTender({ zone }: { zone: string }) {
  const [lotCount, setLotCount] = useState(1);
  return (
    <ActionForm action={addTender} className="add-form panel" preserveFields>
      <div className="fields">
        <label className="field wide">Предмет закупки<input required maxLength={500} name="title" /></label>
        <label className="field">Заказчик<input maxLength={500} name="customer" /></label>
        <label className="field">Номер закупки<input maxLength={128} name="reference" /></label>
        <label className="field">Закон<select name="law">{options(lawLabels)}</select></label>
        <label className="field">Способ закупки<select name="procedure">{options(procedureLabels)}</select></label>
        <label className="field">Электронная площадка<select name="platform"><option value="">Не выбрана</option>{options(platformLabels)}</select></label>
        <label className="field">Ссылка на площадку<input type="url" maxLength={2048} name="platformUrl" /></label>
      </div>
      <div className="section-intro">
        <h2>Лоты</h2>
        <p>Введите даты по часовому поясу организации: {zone}.</p>
      </div>
      <input type="hidden" name="lotCount" value={lotCount} />
      {Array.from({ length: lotCount }, (_, i) => (
        <fieldset key={i} className="lot-fields">
          <legend>Лот {i + 1}</legend>
          <div className="fields">
            <label className="field">Номер лота<input required name={`lot-${i}-number`} maxLength={128} defaultValue={i + 1} /></label>
            <label className="field">Название лота<input required name={`lot-${i}-title`} maxLength={500} aria-label="Название лота" /></label>
            <label className="field wide">Окончание подачи<input type="datetime-local" name={`lot-${i}-submission`} aria-label="Окончание подачи" /></label>
          </div>
          <details>
            <summary>Другие даты процедуры и обеспечения</summary>
            <div className="fields">
              {[
                ["bid-security", "Срок обеспечения заявки"], ["procedure", "Дата процедуры"],
                ["contract-security", "Срок обеспечения контракта"], ["contract-signing", "Срок подписания"],
              ].map(([key, label]) => (
                <label className="field" key={key}>{label}<input type="datetime-local" name={`lot-${i}-${key}`} /></label>
              ))}
            </div>
          </details>
        </fieldset>
      ))}
      <div className="button-row">
        <button className="button" type="button" disabled={lotCount >= 20} onClick={() => setLotCount(lotCount + 1)}>Добавить лот</button>
        {lotCount > 1 && <button className="button" type="button" onClick={() => setLotCount(lotCount - 1)}>Убрать последний лот</button>}
      </div>
      <div className="button-row form-footer">
        <button className="button primary">Сохранить закупку</button>
        <Link className="button" href="/tenders">Отмена</Link>
      </div>
    </ActionForm>
  );
}
