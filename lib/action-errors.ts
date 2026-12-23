import { z } from "zod";
import { TenderWorkflowError } from "../domain/tenders/workflow";
import { DiskError } from "../integrations/yandex-disk/types";
import { reportFailure } from "./diagnostics";

const messages = {
  invalid_input: "Проверьте заполненные поля, даты и ссылки.",
  invalid_transition: "Состояние лота уже изменилось. Обновите страницу.",
  reason_required: "Укажите причину и повторите действие.",
  package_incomplete: "Проверьте обязательные документы и подтвердите комплектность.",
  not_found: "Запись недоступна. Вернитесь к списку тендеров.",
  conflict: "Проверьте номер закупки и лотов: такая запись уже есть.",
  storage_failure: "Данные не сохранились. Попробуйте ещё раз.",
};
export function actionError(error: unknown): { error: string } {
  if (error instanceof TenderWorkflowError) return { error: messages[error.code] };
  if (error instanceof z.ZodError || error instanceof RangeError) return { error: messages.invalid_input };
  if (error instanceof DiskError) {
    switch (error.code) {
      case "revoke_pending": return { error: "Яндекс ещё не подтвердил отключение. Повторите попытку." };
      case "unconfigured": return { error: "Настройте подключение Яндекс Диска." };
      case "unauthorized": return { error: "Доступ к Яндекс Диску истёк. Отключите Диск и подключите его заново." };
      case "not_found": return { error: "Эта папка или файл больше недоступны. Выберите другой." };
      case "invalid_input":
      case "path_conflict": return { error: "Проверьте путь на Яндекс Диске и повторите действие." };
      default: return { error: "Яндекс Диск недоступен. Попробуйте ещё раз." };
    }
  }
  reportFailure("action.save", error);
  return { error: messages.storage_failure };
}
