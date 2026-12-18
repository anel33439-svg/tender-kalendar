import { Temporal } from "@js-temporal/polyfill";
import { saveLotMilestone } from "@/app/(dashboard)/actions";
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
      <p className="subtle">Часовой пояс: {zone}. Чтобы убрать ручной срок, очистите его поле и нажмите «Сохранить».</p>
      {lotMilestones.map(({ fieldLabel, manual }) => {
        const initialValue = localDateInput(lot[manual], zone);
        return (
          <ActionForm key={`${manual}/${initialValue}`} action={saveLotMilestone.bind(null, lot.id, manual)}
            className="stack-form milestone-editor" preserveFields>
            <label className="field">{fieldLabel}
              <input type="datetime-local" step={1} name="date" defaultValue={initialValue} />
            </label>
            <button className="button" aria-label={`Сохранить: ${fieldLabel.toLocaleLowerCase("ru")}`}>Сохранить</button>
          </ActionForm>
        );
      })}
    </details>
  );
}
