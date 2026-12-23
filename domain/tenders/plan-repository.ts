import { randomUUID } from "node:crypto";
import { and, asc, inArray, notInArray, eq, isNull } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { z } from "zod";
import type * as schema from "../../db/schema";
import { businessCalendarDays } from "../../db/schema/business-calendar";
import { auditLog } from "../../db/schema/audit";
import { dossierDocuments, lotRequiredDocuments } from "../../db/schema/documents";
import { organizations } from "../../db/schema/organizations";
import { lotParticipationPlans, lotTaskDependencies, lotTasks, procedureTemplates } from "../../db/schema/tasks";
import { tenderLots, tenderNotices } from "../../db/schema/tenders";
import { diskReference } from "../../integrations/yandex-disk/types";
import { BusinessCalendar, parsePlainDate } from "../calendar/business-calendar";
import { documentCommentLimit } from "../documents/readiness";
import {
  boundedText, defaultProcedureRules, documentStatuses, documentUrl, dossierTypes, executorRoles, externalUrl,
  procedureTemplateInput, taskStatuses,
} from "../documents/templates";
import type { ProcedureTemplateInput, TaskRule } from "../documents/templates";
import { dossierReadiness, evaluatePackageReadiness, scheduleTasks, submissionDeadline } from "./plan";
import type { DossierDocument, FeasibilityResult, ParticipationPlan } from "./plan";
import { tenderProcedures } from "./types";
import type { TenderLot } from "./types";
import { observeReadiness, observeSecurity } from "./observations";
import { TenderWorkflowError } from "./workflow";
import { isPending, rescheduleTasks } from "../sources/reschedule";
import { parseDomainInput as parsePlanValue } from "../shared/validation";

const id = z.uuid();
const comment = boundedText(documentCommentLimit).nullish();
const documentPatch = z.object({
  status: z.enum(documentStatuses).optional(),
  externalUrl: documentUrl.nullish(),
  diskReference: diskReference.nullish(),
  comment,
  dossierDocumentId: id.nullish(),
  maxAgeDays: z.int().min(0).max(3660).nullish(),
});
const taskPatch = z.object({
  occurredAt: z.date().optional(),
  status: z.enum(taskStatuses).exclude(["not_participating"]).optional(),
  externalUrl: externalUrl.nullish(),
  comment,
  executorRole: z.enum(executorRoles).nullish(),
  executorLabel: boundedText(120).nullish(),
  manualDeadlineAt: z.date().nullish(),
});
const plainDate = z.string().refine((date) => {
  try {
    parsePlainDate(date);
    return true;
  } catch {
    return false;
  }
});
const dossierInput = z.object({
  id: id.optional(),
  type: z.enum(dossierTypes),
  title: boundedText(250),
  externalUrl: documentUrl.nullish(),
  diskReference: diskReference.nullish(),
  version: boundedText(100).nullish(),
  issuedOn: plainDate.nullish(),
  expiresOn: plainDate.nullish(),
  expiresAt: z.date().nullish(),
  maxAgeDays: z.int().min(0).max(3660).nullish(),
  ownerRole: z.enum(executorRoles).nullish(),
  comment,
}).refine(({ issuedOn, expiresOn }) => !issuedOn || !expiresOn || expiresOn >= issuedOn);


export type PlanConnection<Driver extends PgQueryResultHKT> =
  Pick<PgDatabase<Driver, typeof schema>, "select" | "insert" | "update">;

export async function seedProcedureDefaults<Driver extends PgQueryResultHKT>(
  tx: PlanConnection<Driver>, organizationId: string,
) {
  const rules = procedureTemplateInput.parse(defaultProcedureRules);
  await tx.insert(procedureTemplates).values(tenderProcedures.map((procedure) => ({
    organizationId, procedure, ...rules,
  }))).onConflictDoNothing({ target: [procedureTemplates.organizationId, procedureTemplates.procedure] });
}

function dossierSatisfiesTask(
  rule: TaskRule, entries: DossierDocument[], lot: TenderLot, timezone: string,
  template: typeof procedureTemplates.$inferSelect,
) {
  if (!rule.dossierType) return false;
  const requirement = template.documents.find((document) => document.kind === "dossier" && document.key === rule.dossierType);
  return dossierReadiness(
    entries.filter((entry) => entry.type === rule.dossierType), submissionDeadline(lot), timezone, requirement?.maxAgeDays,
  ) === "ready";
}

const canEditSubmissionPackage = (lot: TenderLot) =>
  ["participating", "preparation", "ready"].includes(lot.status);

export function createPlanRepository<Driver extends PgQueryResultHKT>(
  { organizationId, userId }: { organizationId: string; userId: string },
  withMembership: <Result>(operation: (tx: PlanConnection<Driver>) => Promise<Result>) => Promise<Result>,
) {
  const templatesFilter = eq(procedureTemplates.organizationId, organizationId);
  const dossierFilter = eq(dossierDocuments.organizationId, organizationId);
  const planFilter = (lotId: string) => and(eq(lotParticipationPlans.organizationId, organizationId),
    eq(lotParticipationPlans.lotId, lotId));
  const tasksFilter = (lotId: string) => and(eq(lotTasks.organizationId, organizationId), eq(lotTasks.lotId, lotId));
  const documentsFilter = (lotId: string) =>
    and(eq(lotRequiredDocuments.organizationId, organizationId), eq(lotRequiredDocuments.lotId, lotId));
  const lotFilter = (lotId: string) =>
    and(eq(tenderLots.organizationId, organizationId), eq(tenderLots.id, parsePlanValue(id, lotId)));

  async function lockLot(tx: PlanConnection<Driver>, lotId: string) {
    const [lot] = await tx.select().from(tenderLots).where(lotFilter(lotId)).for("update");
    if (!lot) throw new TenderWorkflowError("not_found");
    return lot;
  }

  async function requireEditablePlan(tx: PlanConnection<Driver>, lotId: string) {
    const lot = await lockLot(tx, lotId);
    if (!canEditSubmissionPackage(lot)) {
      throw new TenderWorkflowError("invalid_transition");
    }
    const [plan] = await tx.select().from(lotParticipationPlans).where(planFilter(lotId));
    if (!plan) throw new TenderWorkflowError("not_found");
    return lot;
  }

  async function timezone(tx: PlanConnection<Driver>) {
    const [organization] = await tx.select({ timezone: organizations.timezone }).from(organizations)
      .where(eq(organizations.id, organizationId));
    return organization.timezone;
  }

  async function calendar(tx: PlanConnection<Driver>) {
    const zone = await timezone(tx);
    const days = await tx.select().from(businessCalendarDays)
      .where(eq(businessCalendarDays.organizationId, organizationId));
    return new BusinessCalendar(zone, days);
  }

  async function matchingTemplate(tx: PlanConnection<Driver>, lot: TenderLot, templateId?: string) {
    const [notice] = await tx.select({ procedure: tenderNotices.procedure }).from(tenderNotices)
      .where(and(eq(tenderNotices.organizationId, organizationId), eq(tenderNotices.id, lot.noticeId)));
    const [template] = await tx.select().from(procedureTemplates).where(and(
      templatesFilter, eq(procedureTemplates.procedure, notice.procedure),
      templateId === undefined ? undefined : eq(procedureTemplates.id, parsePlanValue(id, templateId)),
    ));
    if (!template) throw new TenderWorkflowError("not_found");
    return template;
  }

  function seedProcedureTemplates() {
    return withMembership((tx) => seedProcedureDefaults(tx, organizationId));
  }

  function listProcedureTemplates() {
    return withMembership((tx) => tx.select().from(procedureTemplates).where(templatesFilter)
      .orderBy(asc(procedureTemplates.procedure)));
  }

  function saveProcedureTemplate(templateId: string, input: ProcedureTemplateInput) {
    return withMembership(async (tx) => {
      const [updated] = await tx.update(procedureTemplates).set(parsePlanValue(procedureTemplateInput, input))
        .where(and(templatesFilter, eq(procedureTemplates.id, parsePlanValue(id, templateId)))).returning();
      if (!updated) throw new TenderWorkflowError("not_found");
      await tx.insert(auditLog).values({ organizationId, userId, action: "template.update", objectType: "organization", objectId: organizationId });
      return updated;
    });
  }

  function generateFeasibilityCheck(lotId: string, now: Date): Promise<FeasibilityResult> {
    return withMembership(async (tx) => {
      const lot = await lockLot(tx, lotId);
      if (!["found", "assessment", "awaiting_decision"].includes(lot.status)) {
        throw new TenderWorkflowError("invalid_transition");
      }
      parsePlanValue(z.date(), now);
      const template = await matchingTemplate(tx, lot);
      const businessCalendar = await calendar(tx);
      const dossier = await tx.select().from(dossierDocuments).where(dossierFilter);
      const earlyRules = template.tasks.filter((rule) => rule.preliminary && rule.duration &&
        !dossierSatisfiesTask(rule, dossier, lot, businessCalendar.timezone, template));
      const critical = scheduleTasks(earlyRules, lot, businessCalendar, now)
        .filter((task) => task.scheduleState === "critical_insufficient_time");
      for (const task of critical) {
        const { officialDeadlineAt, internalDeadlineAt, plannedStartAt, scheduleState } = task;
        await tx.insert(lotTasks).values({ ...task, organizationId, lotId, phase: "preliminary", createdAt: now, initiallyCritical: true })
          .onConflictDoUpdate({
            target: [lotTasks.organizationId, lotTasks.lotId, lotTasks.phase, lotTasks.key],
            set: { officialDeadlineAt, internalDeadlineAt, plannedStartAt, scheduleState },
            setWhere: notInArray(lotTasks.status, ["done", "not_participating"]),
          });
      }
      await rescheduleTasks(tx, lot, now, { procedure: template.procedure, submissionChanged: true });
      const tasks = await tx.select().from(lotTasks).where(and(tasksFilter(lotId), eq(lotTasks.phase, "preliminary")))
        .orderBy(asc(lotTasks.key));
      return { warnings: tasks.filter(task => isPending(task) && task.scheduleState === "critical_insufficient_time"),
        awaitingSubmissionDate: !submissionDeadline(lot) };
    });
  }

  async function readPlan(tx: PlanConnection<Driver>, plan: typeof lotParticipationPlans.$inferSelect): Promise<ParticipationPlan> {
    const tasks = await tx.select().from(lotTasks).where(tasksFilter(plan.lotId)).orderBy(asc(lotTasks.key));
    const dependencies = await tx.select().from(lotTaskDependencies).where(and(
      eq(lotTaskDependencies.organizationId, organizationId), eq(lotTaskDependencies.lotId, plan.lotId),
    ));
    const documents = await tx.select().from(lotRequiredDocuments).where(documentsFilter(plan.lotId))
      .orderBy(asc(lotRequiredDocuments.key));
    return { ...plan, tasks, dependencies, documents };
  }

  function getParticipationPlan(lotId: string) {
    return withMembership(async (tx) => {
      parsePlanValue(id, lotId);
      const [plan] = await tx.select().from(lotParticipationPlans).where(planFilter(lotId));
      return plan ? readPlan(tx, plan) : null;
    });
  }

  function generateParticipationPlan(lotId: string, templateId: string, now = new Date()): Promise<ParticipationPlan> {
    return withMembership(async (tx) => {
      const lot = await lockLot(tx, lotId);
      if (!["participating", "preparation", "ready"].includes(lot.status)) {
        throw new TenderWorkflowError("invalid_transition");
      }
      parsePlanValue(id, templateId);
      parsePlanValue(z.date(), now);
      const [existing] = await tx.select().from(lotParticipationPlans).where(planFilter(lotId));
      if (existing) {
        if (existing.templateId !== templateId) throw new TenderWorkflowError("conflict");
        return readPlan(tx, existing);
      }
      const template = await matchingTemplate(tx, lot, templateId);
      const [plan] = await tx.insert(lotParticipationPlans).values({
        organizationId, lotId, templateId, taskRules: template.tasks,
      }).returning();
      const preliminary = await tx.select().from(lotTasks).where(and(
        tasksFilter(lotId), eq(lotTasks.phase, "preliminary"),
      ));
      const earlyByKey = new Map(preliminary.map((task) => [task.key, task]));
      const businessCalendar = await calendar(tx);
      const dossier = await tx.select().from(dossierDocuments).where(dossierFilter).for("share");
      const satisfied = new Set(template.tasks.filter((rule) =>
        dossierSatisfiesTask(rule, dossier, lot, businessCalendar.timezone, template)).map((rule) => rule.key));
      const activeRules = template.tasks.filter((rule) => !satisfied.has(rule.key))
        .map((rule) => ({ ...rule, prerequisites: rule.prerequisites.filter((key) => !satisfied.has(key)) }));
      const scheduled = scheduleTasks(activeRules, lot, businessCalendar, now);
      for (const { key, id } of preliminary) {
        if (!satisfied.has(key)) continue;
        await tx.update(lotTasks).set({
          phase: "participation", plannedStartAt: null, scheduleState: "satisfied_by_dossier",
        }).where(and(tasksFilter(lotId), eq(lotTasks.id, id)));
      }
      const taskIdByKey = new Map<string, string>();
      for (const task of scheduled) {
        const earlyTask = earlyByKey.get(task.key);
        const [saved] = earlyTask
          ? await tx.update(lotTasks).set({
            anchor: task.anchor, officialDeadlineAt: task.officialDeadlineAt, internalDeadlineAt: task.internalDeadlineAt,
            plannedStartAt: task.plannedStartAt, scheduleState: task.scheduleState, durationUnit: task.durationUnit,
            durationAmount: task.durationAmount, durationBasis: task.durationBasis, phase: "participation",
          }).where(and(tasksFilter(lotId), eq(lotTasks.id, earlyTask.id))).returning()
          : await tx.insert(lotTasks).values({ ...task, organizationId, lotId, phase: "participation",
            createdAt: now, initiallyCritical: task.scheduleState === "critical_insufficient_time" }).returning();
        taskIdByKey.set(task.key, saved.id);
      }
      const dependencies = activeRules.flatMap(({ key, prerequisites }) => prerequisites.map((prerequisite) => ({
        organizationId, lotId, taskId: taskIdByKey.get(key)!, prerequisiteId: taskIdByKey.get(prerequisite)!,
      })));
      if (dependencies.length) await tx.insert(lotTaskDependencies).values(dependencies);
      if (template.documents.length) await tx.insert(lotRequiredDocuments).values(template.documents.map((rule) => ({
        ...rule, organizationId, lotId, dossierType: rule.kind === "dossier" ? rule.key : null,
      })));
      await tx.update(tenderLots).set({ planStatus: "generated", documentReadiness: "incomplete" }).where(lotFilter(lotId));
      return readPlan(tx, plan);
    });
  }

  function listDossierDocuments() {
    return withMembership((tx) => tx.select().from(dossierDocuments).where(dossierFilter).orderBy(asc(dossierDocuments.title)));
  }

  function upsertDossierDocument(input: z.input<typeof dossierInput>) {
    return withMembership(async (tx) => {
      const { id, diskReference: disk, ...fields } = parsePlanValue(dossierInput, input);
      const document = { ...fields, diskPath: disk === undefined ? undefined : disk?.path ?? null,
        diskResourceId: disk === undefined ? undefined : disk?.resourceId ?? null };
      // Use the same lot-before-dossier lock order as submission.
      const active = await tx.select().from(tenderLots).where(and(eq(tenderLots.organizationId, organizationId),
        inArray(tenderLots.status, ["found", "assessment", "awaiting_decision", "participating", "preparation", "ready"]))).orderBy(tenderLots.id).for("update");
      if (!id) {
        const [created] = await tx.insert(dossierDocuments).values({ ...document, organizationId }).returning();
        await tx.insert(auditLog).values({ organizationId, userId, action: "document.update", objectType: "document", objectId: created.id });
        for (const lot of active) await refreshSummary(tx, lot, true);
        return created;
      }
      const [saved] = await tx.update(dossierDocuments).set(document)
        .where(and(dossierFilter, eq(dossierDocuments.id, id), eq(dossierDocuments.type, document.type))).returning();
      if (!saved) throw new TenderWorkflowError("not_found");
      await tx.insert(auditLog).values({ organizationId, userId, action: "document.update", objectType: "document", objectId: saved.id });
      for (const lot of active) await refreshSummary(tx, lot, true);
      return saved;
    });
  }

  async function packageReadiness(tx: PlanConnection<Driver>, lot: TenderLot) {
    const [plan] = await tx.select().from(lotParticipationPlans).where(planFilter(lot.id));
    const checklist = await tx.select().from(lotRequiredDocuments).where(documentsFilter(lot.id));
    const dossier = await tx.select().from(dossierDocuments).where(dossierFilter).for("share");
    const zone = await timezone(tx);
    return evaluatePackageReadiness(checklist, dossier, submissionDeadline(lot), zone, plan?.checklistConfirmedAt ?? null);
  }

  function getLotPackageReadiness(lotId: string) {
    return withMembership(async (tx) => packageReadiness(tx, await lockLot(tx, lotId)));
  }

  async function refreshSummary(tx: PlanConnection<Driver>, lot: TenderLot, dossierChanged = false) {
    if (dossierChanged) {
      const [notice] = await tx.select({ procedure: tenderNotices.procedure }).from(tenderNotices)
        .where(and(eq(tenderNotices.organizationId, organizationId), eq(tenderNotices.id, lot.noticeId)));
      await rescheduleTasks(tx, lot, new Date(), { procedure: notice.procedure, submissionChanged: false, dossierChanged: true });
    }
    if (lot.planStatus !== "generated") return false;
    const ready = await observeReadiness(tx, lot, await timezone(tx), new Date());
    await tx.update(tenderLots).set({ documentReadiness: ready ? "ready" : "incomplete" }).where(lotFilter(lot.id));
    return ready;
  }

  function confirmLotChecklist(lotId: string, confirmedAt = new Date()) {
    return withMembership(async (tx) => {
      const lot = await requireEditablePlan(tx, lotId);
      parsePlanValue(z.date(), confirmedAt);
      const [plan] = await tx.update(lotParticipationPlans).set({ checklistConfirmedAt: confirmedAt })
        .where(and(planFilter(lotId), isNull(lotParticipationPlans.checklistConfirmedAt))).returning();
      await refreshSummary(tx, lot);
      return plan ?? (await tx.select().from(lotParticipationPlans).where(planFilter(lotId)))[0];
    });
  }

  function addLotRequirement(lotId: string, title: string) {
    return withMembership(async (tx) => {
      const lot = await requireEditablePlan(tx, lotId);
      const [document] = await tx.insert(lotRequiredDocuments).values({
        organizationId, lotId, key: "special_" + randomUUID(),
        title: parsePlanValue(boundedText(250), title), kind: "special", stage: "submission", required: true,
      }).returning();
      await tx.update(lotParticipationPlans).set({ checklistConfirmedAt: null }).where(planFilter(lotId));
      await refreshSummary(tx, lot);
      return document;
    });
  }

  function updateLotDocument(lotId: string, documentId: string, input: z.input<typeof documentPatch>) {
    return withMembership(async (tx) => {
      const lot = await lockLot(tx, lotId);
      const { diskReference: disk, ...fields } = parsePlanValue(documentPatch, input);
      const filter = and(documentsFilter(lotId), eq(lotRequiredDocuments.id, parsePlanValue(id, documentId)));
      const [existing] = await tx.select().from(lotRequiredDocuments).where(filter);
      if (!existing) throw new TenderWorkflowError("not_found");
      const reference = disk === undefined && fields.externalUrl !== undefined && fields.externalUrl !== existing.externalUrl ? null : disk;
      const data = { ...fields, diskPath: reference === undefined ? undefined : reference?.path ?? null,
        diskResourceId: reference === undefined ? undefined : reference?.resourceId ?? null };
      if (!canEditSubmissionPackage(lot) && !(lot.status === "won" && existing.stage === "contract")) {
        throw new TenderWorkflowError("invalid_transition");
      }
      if (data.maxAgeDays != null && existing.kind !== "dossier") {
        throw new TenderWorkflowError("invalid_input");
      }
      if ((data.status ?? existing.status) === "not_applicable" && !(data.comment === undefined ? existing.comment : data.comment)) {
        throw new TenderWorkflowError("reason_required");
      }
      if (data.dossierDocumentId) {
        if (!existing.dossierType) throw new TenderWorkflowError("invalid_input");
        const [selected] = await tx.select({ id: dossierDocuments.id }).from(dossierDocuments).where(and(
          dossierFilter, eq(dossierDocuments.id, data.dossierDocumentId), eq(dossierDocuments.type, existing.dossierType),
        ));
        if (!selected) throw new TenderWorkflowError("not_found");
      }
      const [saved] = Object.values(data).some((value) => value !== undefined)
        ? await tx.update(lotRequiredDocuments).set(data).where(filter).returning() : [existing];
      if (reference !== undefined) {
        await tx.insert(auditLog).values({ organizationId, userId, action: "document.update", objectType: "document", objectId: saved.id });
      }
      if (existing.stage === "submission") await refreshSummary(tx, lot, existing.kind === "dossier");
      return saved;
    });
  }

  function updatePlanTask(lotId: string, taskId: string, input: z.input<typeof taskPatch>) {
    return withMembership(async (tx) => {
      const lot = await lockLot(tx, lotId);
      const { occurredAt, ...changes } = parsePlanValue(taskPatch, input);
      const filter = and(tasksFilter(lotId), eq(lotTasks.id, parsePlanValue(id, taskId)));
      const [existing] = await tx.select().from(lotTasks).where(filter);
      if (!existing) throw new TenderWorkflowError("not_found");
      if (["declined", "cancelled", "archived", "lost", "rejected", "contract_signed"].includes(lot.status)) {
        throw new TenderWorkflowError("invalid_transition");
      }
      if (Object.values(changes).every((value) => value === undefined)) return existing;
      if (changes.status && changes.status !== existing.status &&
        (existing.key === "bid_security" || existing.key === "contract_security")) {
        await observeSecurity(tx, lot, existing.key, changes.status === "done", occurredAt ?? new Date());
        await tx.insert(auditLog).values({ organizationId, userId, action: "lot.update", objectType: "lot", objectId: lotId });
      }
      const [saved] = await tx.update(lotTasks).set({ ...changes,
        completedAt: changes.status && changes.status !== existing.status ?
          (changes.status === "done" ? new Date() : null) : undefined,
      }).where(filter).returning();
      if (changes.manualDeadlineAt !== undefined) {
        const [notice] = await tx.select({ procedure: tenderNotices.procedure }).from(tenderNotices)
          .where(and(eq(tenderNotices.organizationId, organizationId), eq(tenderNotices.id, lot.noticeId)));
        await rescheduleTasks(tx, lot, new Date(), { procedure: notice.procedure, submissionChanged: false, taskChanged: existing.id });
        return (await tx.select().from(lotTasks).where(filter))[0];
      }
      return saved;
    });
  }

  async function closePreliminary(tx: PlanConnection<Driver>, lotId: string) {
    await tx.update(lotTasks).set({ status: "not_participating" })
      .where(and(tasksFilter(lotId), eq(lotTasks.phase, "preliminary")));
  }

  return {
    operations: {
      seedProcedureTemplates, listProcedureTemplates, saveProcedureTemplate, generateFeasibilityCheck,
      generateParticipationPlan, getParticipationPlan, confirmLotChecklist, addLotRequirement,
      listDossierDocuments, upsertDossierDocument, getLotPackageReadiness, updateLotDocument, updatePlanTask,
    },
    refreshSummary,
    closePreliminary,
  };
}
