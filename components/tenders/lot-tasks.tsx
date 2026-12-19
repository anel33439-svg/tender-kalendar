import { Temporal } from "@js-temporal/polyfill";
import { saveTask } from "@/app/(dashboard)/actions";
import type { LotTask } from "@/domain/tenders/plan";
import { ActionForm } from "./action-form";
import { executorLabels, taskLabels, timeLabel } from "./labels";

const scheduleLabels = {
  normal: "В срок", due: "Пора начать", critical_insufficient_time: "Не хватает времени",
  awaiting_date: "Ожидает даты", unconfigured: "Длительность не задана", satisfied_by_dossier: "Есть в досье",
};

export function LotTasks({ lotId, tasks, editable, zone }: { lotId: string; tasks: LotTask[]; editable: boolean; zone: string }) {
  return (
    <section className="panel lot-section">
      <div className="section-head"><div><h2>План и сроки</h2><p>Задачи подготовки и предельное время начала</p></div></div>
      <ul className="plain-list">
        {tasks.map((task) => {
          const date = task.manualDeadlineAt ?? task.internalDeadlineAt;
          const localDeadline = task.manualDeadlineAt ? Temporal.Instant.fromEpochMilliseconds(task.manualDeadlineAt.getTime())
            .toZonedDateTimeISO(zone).toPlainDateTime().toString({ smallestUnit: "minute" }) : "";
          return (
            <li key={task.id} id={`task-${task.id}`} className="task-item">
              <div className="task-line">
                <div><strong>{task.title}</strong><span className="subtle">{task.executorLabel ??
                  (task.executorRole ? executorLabels[task.executorRole as keyof typeof executorLabels] : "Нет ответственного")}</span></div>
                <div><span>{taskLabels[task.status]}</span><span className={task.scheduleState === "critical_insufficient_time" && task.status !== "done" ? "critical-text" : "subtle"}>
                  {task.status === "done" ? "Срок больше не отслеживается" : scheduleLabels[task.scheduleState]}</span></div>
                {date && <time dateTime={date.toISOString()}>{timeLabel(date, zone)}</time>}
              </div>
              {task.plannedStartAt && task.status !== "done" && (
                <p className="subtle">Начать до {timeLabel(task.plannedStartAt, zone)}</p>
              )}
              {editable && <details>
                <summary>Обновить задачу</summary>
                <ActionForm action={saveTask.bind(null, lotId, task.id)} className="stack-form">
                  <div className="fields">
                    <label className="field">Состояние задачи<select name="status" defaultValue={task.status}>
                      {Object.entries(taskLabels).filter(([key]) => key !== "not_participating").map(([key, text]) =>
                        <option key={key} value={key}>{text}</option>)}
                    </select></label>
                    {["contract_security", "bid_security"].includes(task.key) &&
                      <label className="field">Фактическое время обеспечения (если выполнено ранее)
                        <input type="datetime-local" name="occurred" />
                      </label>}
                    <label className="field">Роль<select name="role" defaultValue={task.executorRole ?? ""}>
                      <option value="">Не назначена</option>
                      {Object.entries(executorLabels).filter(([key]) => key !== "bank" && key !== "other")
                        .map(([key, text]) => <option key={key} value={key}>{text}</option>)}
                    </select></label>
                    <label className="field">Исполнитель<input name="executor" maxLength={120} defaultValue={task.executorLabel ?? ""} /></label>
                    <label className="field">Ручной срок<input name="deadline" type="datetime-local" defaultValue={localDeadline} /></label>
                    <label className="field wide">Комментарий<input name="comment" maxLength={1000} defaultValue={task.comment ?? ""} /></label>
                  </div>
                  <button className="button">Сохранить задачу</button>
                </ActionForm>
              </details>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
