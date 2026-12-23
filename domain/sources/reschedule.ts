import { and, eq } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { businessCalendarDays, organizations } from "../../db/schema";
import { lotTaskDependencies, lotTasks } from "../../db/schema/tasks";
import { BusinessCalendar } from "../calendar/business-calendar";
import type { TaskRule } from "../documents/templates";
import { observeReadiness } from "../tenders/observations";
import { scheduleTasks } from "../tenders/plan";
import type { PlanConnection } from "../tenders/plan-repository";
import type { TenderLot } from "../tenders/types";
import { refreshDossierSchedule } from "./dossier-schedule";
import type { SourceNotice } from "./types";

export async function rescheduleTasks<Driver extends PgQueryResultHKT>(
  tx: PlanConnection<Driver>, lot: TenderLot, now: Date,
  source: { procedure: SourceNotice["procedure"]; submissionChanged: boolean; dossierChanged?: boolean; taskChanged?: string },
): Promise<string[]> {
  const lotFilter = and(eq(lotTasks.organizationId, lot.organizationId), eq(lotTasks.lotId, lot.id));
  const tasks = await tx.select().from(lotTasks).where(lotFilter);
  if (!source.submissionChanged && !source.dossierChanged && tasks.every((task) => !isPending(task))) return [];
  const [organization] = await tx.select({ timezone: organizations.timezone }).from(organizations)
    .where(eq(organizations.id, lot.organizationId));
  if (source.submissionChanged && ["participating", "preparation", "ready"].includes(lot.status)) {
    await observeReadiness(tx, lot, organization.timezone, now);
  }
  const days = await tx.select().from(businessCalendarDays)
    .where(eq(businessCalendarDays.organizationId, lot.organizationId));
  const calendar = new BusinessCalendar(organization.timezone, days);
  const dossier = source.submissionChanged || source.dossierChanged
    ? await refreshDossierSchedule(tx, lot, tasks, calendar, now, source.procedure)
    : { changed: new Set<string>(), satisfied: new Set<string>(), resumed: new Set<string>() };
  const edges = await tx.select().from(lotTaskDependencies).where(and(
    eq(lotTaskDependencies.organizationId, lot.organizationId), eq(lotTaskDependencies.lotId, lot.id),
  ));
  // Dossier edits affect acquisition work and its connected dependency graph only.
  const affected = new Set([...dossier.changed, ...dossier.satisfied, ...dossier.resumed]);
  if (source.taskChanged) affected.add(source.taskChanged);
  if ((source.dossierChanged || source.taskChanged) && !source.submissionChanged) {
    let expanded = true;
    while (expanded) {
      expanded = false;
      for (const { taskId, prerequisiteId } of edges) {
        if (!affected.has(taskId) && !affected.has(prerequisiteId)) continue;
        if (!affected.has(taskId) || !affected.has(prerequisiteId)) expanded = true;
        affected.add(taskId);
        affected.add(prerequisiteId);
      }
    }
  }
  const inactiveDossierTaskIds = new Set(tasks.filter((task) => dossier.satisfied.has(task.id) ||
    (task.scheduleState === "satisfied_by_dossier" && !dossier.resumed.has(task.id))).map((task) => task.id));
  const prerequisites = new Map<string, string[]>();
  for (const { taskId, prerequisiteId } of edges) {
    if (inactiveDossierTaskIds.has(taskId) || inactiveDossierTaskIds.has(prerequisiteId)) continue;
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
  for (const { key, officialDeadlineAt, internalDeadlineAt, plannedStartAt: proposedStart, scheduleState: proposedState } of
    scheduleTasks(rules, lot, calendar, now, new Map(tasks.map(task => [task.id, task.manualDeadlineAt])))) {
    const task = current.get(key)!;
    if ((source.dossierChanged || source.taskChanged) && !source.submissionChanged && !affected.has(key)) continue;
    if (!isPending(task) || (inactiveDossierTaskIds.has(key) && !dossier.satisfied.has(key))) continue;
    const plannedStartAt = dossier.satisfied.has(key) ? null : proposedStart;
    const scheduleState = dossier.satisfied.has(key) ? "satisfied_by_dossier" : proposedState;
    const datesUnchanged = task.officialDeadlineAt?.getTime() === officialDeadlineAt?.getTime() &&
      task.internalDeadlineAt?.getTime() === internalDeadlineAt?.getTime() &&
      task.plannedStartAt?.getTime() === plannedStartAt?.getTime();
    if (datesUnchanged && task.scheduleState === scheduleState) continue;
    await tx.update(lotTasks).set({ officialDeadlineAt, internalDeadlineAt, plannedStartAt, scheduleState })
      .where(and(lotFilter, eq(lotTasks.id, key)));
    dossier.changed.add(key);
  }
  return [...dossier.changed].sort();
}

export function isPending(task: { status: (typeof lotTasks.$inferSelect)["status"] }) {
  return task.status !== "done" && task.status !== "not_participating";
}
