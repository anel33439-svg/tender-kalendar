import { and, eq } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { businessCalendarDays, organizations } from "../../db/schema";
import { lotTaskDependencies, lotTasks } from "../../db/schema/tasks";
import { BusinessCalendar } from "../calendar/business-calendar";
import type { TaskRule } from "../documents/templates";
import { scheduleTasks } from "../tenders/plan";
import type { PlanConnection } from "../tenders/plan-repository";
import type { TenderLot } from "../tenders/types";

export async function rescheduleTasks<Driver extends PgQueryResultHKT>(
  tx: PlanConnection<Driver>, lot: TenderLot, now: Date,
): Promise<string[]> {
  const lotFilter = and(eq(lotTasks.organizationId, lot.organizationId), eq(lotTasks.lotId, lot.id));
  const tasks = await tx.select().from(lotTasks).where(lotFilter);
  if (tasks.every((task) => !isPending(task))) return [];
  const edges = await tx.select().from(lotTaskDependencies).where(and(
    eq(lotTaskDependencies.organizationId, lot.organizationId), eq(lotTaskDependencies.lotId, lot.id),
  ));
  const [organization] = await tx.select({ timezone: organizations.timezone }).from(organizations)
    .where(eq(organizations.id, lot.organizationId));
  const days = await tx.select().from(businessCalendarDays)
    .where(eq(businessCalendarDays.organizationId, lot.organizationId));
  const calendar = new BusinessCalendar(organization.timezone, days);
  const prerequisites = new Map<string, string[]>();
  for (const { taskId, prerequisiteId } of edges) {
    const entry = prerequisites.get(taskId) ?? [];
    entry.push(prerequisiteId);
    prerequisites.set(taskId, entry);
  }
  const rules: TaskRule[] = tasks.map((task) => ({
    key: task.id, title: task.title, anchor: task.anchor, executorRole: task.executorRole ?? "specialist",
    duration: task.durationUnit === null || task.durationAmount === null
      ? null : { unit: task.durationUnit, amount: task.durationAmount },
    durationBasis: task.durationBasis, prerequisites: prerequisites.get(task.id) ?? [],
  }));
  const current = new Map(tasks.map((task) => [task.id, task]));
  const changed: string[] = [];
  for (const { key, officialDeadlineAt, internalDeadlineAt, plannedStartAt, scheduleState } of
    scheduleTasks(rules, lot, calendar, now)) {
    const task = current.get(key)!;
    if (!isPending(task) || task.scheduleState === "satisfied_by_dossier") continue;
    if (task.officialDeadlineAt?.getTime() === officialDeadlineAt?.getTime() &&
      task.internalDeadlineAt?.getTime() === internalDeadlineAt?.getTime() &&
      task.plannedStartAt?.getTime() === plannedStartAt?.getTime()) continue;
    await tx.update(lotTasks).set({ officialDeadlineAt, internalDeadlineAt, plannedStartAt, scheduleState })
      .where(and(lotFilter, eq(lotTasks.id, key)));
    changed.push(key);
  }
  return changed.sort();
}

export function isPending(task: { status: (typeof lotTasks.$inferSelect)["status"] }) {
  return task.status !== "done" && task.status !== "not_participating";
}
