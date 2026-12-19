import { changeLot } from "@/app/(dashboard)/actions";
import type { TenderLot } from "@/domain/tenders/types";
import { ActionForm } from "./action-form";

const mainActions = {
  found: ["assessment", "Начать оценку"], assessment: ["awaiting_decision", "Передать директору"],
  awaiting_decision: ["participating", "Зафиксировать участие"], participating: ["generate", "Создать план"],
  preparation: ["ready", "Подтвердить готовность"], ready: ["submitted", "Зафиксировать подачу"],
  submitted: ["procedure", "Начать процедуру"], procedure: ["won", "Зафиксировать победу"],
  won: ["contract_signed", "Зафиксировать подписание"], lost: ["archived", "Архивировать"],
  declined: ["archived", "Архивировать"], cancelled: ["archived", "Архивировать"],
  rejected: ["archived", "Архивировать"], contract_signed: ["archived", "Архивировать"], archived: null,
} as const;

function OutcomeFields({ label }: { label: string }) {
  return <>
    <label className="field">Категория причины<select name="category" required defaultValue="">
      <option value="" disabled>Выберите причину</option>
      <option value="incomplete">Неполный пакет документов</option><option value="other">Другая причина</option>
    </select></label>
    <label className="field">Причина {label}<input name="reason" maxLength={1000} required /></label>
    <label className="field">Фактическое время {label}<input type="datetime-local" name="occurred" required /></label>
  </>;
}

export function LotWorkflow({ lot, ready, zone }: { lot: TenderLot; ready: boolean; zone: string }) {
  const primary = mainActions[lot.status];
  const needsOverride = !ready && ["ready", "preparation"].includes(lot.status);
  const decision = lot.status === "awaiting_decision";
  const terminal = ["lost", "rejected", "contract_signed", "declined", "cancelled", "archived"].includes(lot.status);
  if (!lot.sourceListed || !primary) return null;
  return (
    <section className="panel lot-workflow">
      <h2>Следующее действие</h2>
      {needsOverride ? (
        <>
          <p>Комплектность заявки ещё не подтверждена. Проверьте обязательные документы перед подачей.</p>
          <details className="workflow-exception">
            <summary>Подать с объяснением</summary>
            <ActionForm action={changeLot.bind(null, lot.id, "submit_override")} className="stack-form">
              <label className="field">Причина подачи с неполным пакетом
                <textarea required maxLength={1000} name="reason" rows={3} />
              </label>
              <label className="field">Фактическое время подачи<input name="occurred" type="datetime-local" /></label>
              <button className="button primary">Зафиксировать подачу</button>
            </ActionForm>
          </details>
        </>
      ) : (
        <ActionForm action={changeLot.bind(null, lot.id, primary[0])} className="stack-form">
          {(decision || ["submitted", "won", "contract_signed"].includes(primary[0])) && (
            <label className="field">
              {decision ? "Когда директор принял решение" : "Фактическое время события"}
              <input name="occurred" type="datetime-local" required={decision} aria-describedby="workflow-zone" />
            </label>
          )}
          <button className="button primary">{primary[1]}</button>
        </ActionForm>
      )}
      {(decision || needsOverride || ["ready", "procedure", "won"].includes(lot.status)) && (
        <p className="subtle" id="workflow-zone">Время организации: {zone}.</p>
      )}
      {!terminal && (
        <details>
          <summary>Другие действия</summary>
          {decision && (
            <>
              <ActionForm action={changeLot.bind(null, lot.id, "declined")} className="stack-form">
                <label className="field">Время отказа директора<input name="occurred" type="datetime-local" required /></label>
                <label className="field">Причина отказа<input name="reason" maxLength={1000} required /></label>
                <button className="button">Зафиксировать отказ</button>
              </ActionForm>
              <ActionForm action={changeLot.bind(null, lot.id, "assessment")} className="stack-form">
                <label className="field">Когда запросили уточнение<input name="occurred" type="datetime-local" required /></label>
                <button className="button">Вернуть на оценку</button>
              </ActionForm>
            </>
          )}
          {["submitted", "procedure"].includes(lot.status) && (
            <ActionForm action={changeLot.bind(null, lot.id, "returned")} className="stack-form">
              <OutcomeFields label="возврата" />
              <button className="button">Зафиксировать возврат</button>
            </ActionForm>
          )}
          {lot.status === "procedure" && (
            <>
              <ActionForm action={changeLot.bind(null, lot.id, "lost")} className="stack-form">
                <button className="button">Зафиксировать проигрыш</button>
              </ActionForm>
              <ActionForm action={changeLot.bind(null, lot.id, "rejected")} className="stack-form">
                <OutcomeFields label="отклонения" />
                <button className="button">Зафиксировать отклонение</button>
              </ActionForm>
            </>
          )}
          <ActionForm action={changeLot.bind(null, lot.id, "cancelled")} className="stack-form">
            <label className="field">Комментарий к отмене<input name="reason" maxLength={1000} /></label>
            <button className="button">Зафиксировать отмену</button>
          </ActionForm>
        </details>
      )}
    </section>
  );
}
