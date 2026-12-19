import { and, eq } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { dossierDocuments, lotRequiredDocuments } from "../../db/schema/documents";
import { lotParticipationPlans, lotTaskDependencies, lotTasks, procedureTemplates } from "../../db/schema/tasks";
import type { BusinessCalendar } from "../calendar/business-calendar";
import { checklistDocumentReadiness, dossierReadiness, scheduleTasks, submissionDeadline } from "../tenders/plan";
import type { LotTask } from "../tenders/plan";
import type { PlanConnection } from "../tenders/plan-repository";
import type { TenderLot } from "../tenders/types";

const preliminaryStatuses = ["found", "assessment", "awaiting_decision"];
const preparationStatuses = ["participating", "preparation", "ready"];

type Dependency = typeof lotTaskDependencies.$inferInsert;

function withoutCycles(existing: Dependency[], candidates: Dependency[]): Dependency[] {
  const outgoing = new Map<string, Set<string>>();
  function add({ prerequisiteId, taskId }: Dependency) {
    const successors = outgoing.get(prerequisiteId) ?? new Set<string>();
    successors.add(taskId);
    outgoing.set(prerequisiteId, successors);
  }
  function reaches(start: string, end: string) {
    const visited = new Set<string>();
    const todo = [start];
    while (todo.length) {
      const task = todo.pop()!;
      if (task === end) return true;
      if (visited.has(task)) continue;
      visited.add(task);
      todo.push(...outgoing.get(task) ?? []);
    }
    return false;
  }
  existing.forEach(add);
  return candidates.filter((edge) => {
    if (outgoing.get(edge.prerequisiteId)?.has(edge.taskId) || reaches(edge.taskId, edge.prerequisiteId)) return false;
    add(edge);
    return true;
  });
}

export async function refreshDossierSchedule<Driver extends PgQueryResultHKT>(
  tx: PlanConnection<Driver>, lot: TenderLot, tasks: LotTask[], calendar: BusinessCalendar, now: Date,
  procedure: (typeof procedureTemplates.$inferSelect)["procedure"],
) {
  const changed = new Set<string>();
  const satisfied = new Set<string>();
  const resumed = new Set<string>();
  const preliminary = preliminaryStatuses.includes(lot.status);
  if (!preliminary && !preparationStatuses.includes(lot.status)) return { changed, satisfied, resumed };
  const { id: lotId, organizationId } = lot;
  const [plan] = preliminary ? [] : await tx.select().from(lotParticipationPlans).where(and(
    eq(lotParticipationPlans.organizationId, organizationId), eq(lotParticipationPlans.lotId, lotId),
  ));
  if (!preliminary && !plan) return { changed, satisfied, resumed };
  const [template] = await tx.select().from(procedureTemplates).where(and(
    eq(procedureTemplates.organizationId, organizationId),
    plan ? eq(procedureTemplates.id, plan.templateId) : eq(procedureTemplates.procedure, procedure),
  ));
  if (!template) return { changed, satisfied, resumed };
  const rules = plan?.taskRules ?? template.tasks;
  const acquisitionRules = rules.filter((rule) => rule.dossierType && (!preliminary || rule.preliminary));
  if (!acquisitionRules.length) return { changed, satisfied, resumed };
  const dossier = await tx.select().from(dossierDocuments)
    .where(eq(dossierDocuments.organizationId, organizationId)).for("share");
  const checklist = preliminary ? [] : await tx.select().from(lotRequiredDocuments).where(and(
    eq(lotRequiredDocuments.organizationId, organizationId), eq(lotRequiredDocuments.lotId, lotId),
  ));
  const phase = preliminary ? "preliminary" : "participation";
  const byKey = new Map(tasks.filter((task) => task.phase === phase).map((task) => [task.key, task]));
  const anchor = submissionDeadline(lot);
  for (const rule of acquisitionRules) {
    const task = byKey.get(rule.key);
    if (task?.status === "done" || task?.status === "not_participating") continue;
    const requirement = checklist.find((document) => document.kind === "dossier" && document.dossierType === rule.dossierType);
    const defaultRequirement = template.documents.find((document) => document.kind === "dossier" && document.key === rule.dossierType);
    const readiness = requirement ? checklistDocumentReadiness(requirement, dossier, anchor, calendar.timezone)
      : dossierReadiness(dossier.filter((entry) => entry.type === rule.dossierType),
        anchor, calendar.timezone, defaultRequirement?.maxAgeDays);
    if (readiness === "ready" || readiness === "not_applicable") {
      if (task) satisfied.add(task.id);
      continue;
    }
    if (task) {
      if (task.scheduleState === "satisfied_by_dossier") resumed.add(task.id);
      continue;
    }
    const [initial] = scheduleTasks([{ ...rule, prerequisites: [] }], lot, calendar, now);
    if (preliminary && initial.scheduleState !== "critical_insufficient_time") continue;
    const [created] = await tx.insert(lotTasks).values({ ...initial, organizationId, lotId, phase,
      createdAt: now, initiallyCritical: initial.scheduleState === "critical_insufficient_time" }).returning();
    byKey.set(rule.key, created);
    tasks.push(created);
    changed.add(created.id);
    resumed.add(created.id);
  }

  if (plan && resumed.size) {
    // Plan generation omitted edges touching a dossier-satisfied acquisition.
    const candidates = rules.flatMap((rule) => rule.prerequisites.flatMap((key) => {
      const task = byKey.get(rule.key);
      const prerequisite = byKey.get(key);
      if (!task || !prerequisite || (!resumed.has(task.id) && !resumed.has(prerequisite.id))) return [];
      return [{ organizationId, lotId, taskId: task.id, prerequisiteId: prerequisite.id }];
    }));
    if (candidates.length) {
      const existing = await tx.select().from(lotTaskDependencies).where(and(
        eq(lotTaskDependencies.organizationId, organizationId), eq(lotTaskDependencies.lotId, lotId),
      ));
      // For legacy plans, the saved template can be newer than their persisted graph.
      const edges = withoutCycles(existing, candidates);
      if (edges.length) await tx.insert(lotTaskDependencies).values(edges).onConflictDoNothing();
    }
  }
  return { changed, satisfied, resumed };
}
