import { Temporal } from "@js-temporal/polyfill";
import { saveLotMilestones } from "@/app/(dashboard)/actions";
import type { TenderLot } from "@/domain/tenders/types";
import { ActionForm } from "./action-form";
import { lotMilestones } from "./labels";

function localDateInput(instant: Date | null, zone: string) {
  if (!instant) return "";
  return Temporal.Instant.fromEpochMilliseconds(instant.getTime()).toZonedDateTimeISO(zone)
    .toPlainDateTime().toString({ smallestUnit: "second" });
}

export function LotMilestones({ lot, zone }: { lot: TenderLot; zone: string }) {
  return (
    <details className="stack-form">
      <summary>Изменить ручные сроки</summary>
      <ActionForm action={saveLotMilestones.bind(null, lot.id)} className="stack-form" preserveFields>
        {lotMilestones.map(({ fieldLabel, manual }) => (
          <label className="field" key={manual}>{fieldLabel}
            <input type="datetime-local" step={1} name={manual} defaultValue={localDateInput(lot[manual], zone)} />
          </label>
        ))}
        <p className="subtle">Часовой пояс: {zone}. Официальные даты ЕИС сохраняются отдельно.</p>
        <button className="button">Сохранить ручные сроки</button>
      </ActionForm>
    </details>
  );
}
