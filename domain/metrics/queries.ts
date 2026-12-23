import { and, eq } from "drizzle-orm";
import type { PgQueryResultHKT } from "drizzle-orm/pg-core";
import { z } from "zod";
import { auditLog, lotObservations, lotParticipationPlans, lotStatusHistory, lotTasks, organizations, pilotSettings,
  sourceChanges, sourceSnapshots, tenderLots } from "../../db/schema";
import type { SpecialistSession } from "../../lib/auth-config";
import type { PlanConnection } from "../tenders/plan-repository";
import { buildPilotReport, keys, monthOf, type Baseline, type PilotReportInput } from "./report";
import { recalculateOrganization } from "../calendar/recalculate";

const configuration = z.object({
  timezone: z.string().max(80).refine(zone => {
    try { new Intl.DateTimeFormat("ru", { timeZone: zone }); return !/^[+-]/.test(zone); } catch { return false; }
  }),
  approachingHours: z.int().min(1).max(8760), directorDays: z.int().min(1).max(365),
  telegram: z.boolean(), max: z.boolean(), monitoring: z.boolean(),
});
const historySchema = z.partialRecord(z.enum(keys), z.number().nonnegative().max(1e9))
  .refine(values => keys.every(k => values[k] == null || k === "detection" || k === "reaction" || Number.isInteger(values[k])))
  .refine(values => values.ready == null || (values.total != null && values.ready <= values.total));

export function createMetrics<Driver extends PgQueryResultHKT>(
  { userId, organizationId }: SpecialistSession,
  scoped: <T>(operation: (tx: PlanConnection<Driver>) => Promise<T>) => Promise<T>,
) {
  const filter = eq(pilotSettings.organizationId, organizationId);
  const organization = eq(organizations.id, organizationId);
  const actor = { userId, organizationId, objectId: organizationId, objectType: "organization" as const };

  function settings() {
    return scoped(async tx => (await tx.select().from(pilotSettings).where(filter))[0] ??
      { approachingHours: 24, directorDays: 7, telegram: true, max: true, monitoring: true });
  }
  function configure(input: z.input<typeof configuration>) {
    return scoped(async tx => {
      const { timezone, ...values } = configuration.parse(input);
      const [previous] = await tx.select({ timezone: organizations.timezone }).from(organizations).where(organization).for("no key update");
      await tx.update(organizations).set({ timezone }).where(organization);
      await tx.insert(pilotSettings).values({ organizationId, ...values })
        .onConflictDoUpdate({ target: pilotSettings.organizationId, set: values });
      await tx.insert(auditLog).values({ ...actor, action: "settings.update" });
      if (previous.timezone !== timezone) await recalculateOrganization(tx, organizationId, new Date());
    });
  }
  function saveBaseline(firstMonth: string, input: Baseline) {
    return scoped(async tx => {
      const [{ timezone }] = await tx.select().from(organizations).where(organization);
      z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/).max(7).refine(m => m <= monthOf(new Date(), timezone)).parse(firstMonth);
      const baseline = Object.keys(input).length ? historySchema.parse(input) : null;
      const values = { firstMonth, baseline };
      await tx.insert(pilotSettings).values({ organizationId, ...values })
        .onConflictDoUpdate({ target: pilotSettings.organizationId, set: values });
      await tx.insert(auditLog).values({ ...actor, action: "baseline.update" });
    });
  }

  function report(now = new Date()) {
    return scoped(async tx => {
      const [{ timezone }] = await tx.select().from(organizations).where(organization);
      const [settings] = await tx.select().from(pilotSettings).where(filter);
      const lots = await tx.select().from(tenderLots).where(eq(tenderLots.organizationId, organizationId));
      const plans = await tx.select().from(lotParticipationPlans).where(eq(lotParticipationPlans.organizationId, organizationId));
      const tasks = await tx.select().from(lotTasks).where(eq(lotTasks.organizationId, organizationId));
      const history = await tx.select().from(lotStatusHistory).where(eq(lotStatusHistory.organizationId, organizationId));
      const observations = await tx.select().from(lotObservations).where(eq(lotObservations.organizationId, organizationId));
      const changes = await tx.select({ lotId: sourceChanges.lotId, field: sourceChanges.field, newValue: sourceChanges.newValue,
        snapshot: sourceSnapshots.payload, detectedAt: sourceChanges.detectedAt,
        reviewedAt: sourceChanges.reviewedAt }).from(sourceChanges).innerJoin(sourceSnapshots,
        and(eq(sourceSnapshots.organizationId, organizationId), eq(sourceSnapshots.id, sourceChanges.snapshotId)))
        .where(eq(sourceChanges.organizationId, organizationId));
      const deadlines: PilotReportInput["deadlines"] = [];
      const packages: PilotReportInput["packages"] = [];
      const reasons: PilotReportInput["reasons"] = [];
      for (const { toStatus, reason, enteredAt, incompletePackage } of history) {
        if (toStatus === "declined" || toStatus === "rejected")
          reasons.push({ kind: toStatus, reason: reason ?? "", enteredAt, incompletePackage });
      }
      for (const { kind, reason, enteredAt, incompletePackage } of observations) {
        if (kind === "returned") reasons.push({ kind, reason: reason ?? "", enteredAt, incompletePackage });
      }
      for (const lot of lots) {
        const events = history.filter(e => e.lotId === lot.id);
        const records = observations.filter(o => o.lotId === lot.id);
        const listings = changes.filter(c => c.lotId === lot.id && c.field === "lotPresent")
          .sort((a,b) => +a.detectedAt - +b.detectedAt);
        const closed = events.find(e => ["cancelled", "declined"].includes(e.toStatus));
        function eligible(due: Date) {
          if (closed ? closed.occurredAt <= due : ["cancelled", "declined"].includes(lot.status)) return false;
          const listing = listings.findLast(c => c.detectedAt <= due);
          return listing ? listing.newValue === true : listings.length ? listings[0].newValue === false : lot.sourceListed;
        }
        const plan = plans.find(p => p.lotId === lot.id);
        const work = tasks.filter(t => t.lotId === lot.id && t.status !== "not_participating" &&
          t.scheduleState !== "satisfied_by_dossier");
        const submitted = events.find(e => e.toStatus === "submitted");
        const won = lot.status === "won" || events.some(e => e.toStatus === "won");
        const participating = plan || submitted || events.some(e => e.toStatus === "participating") ||
          ["participating","preparation","ready","submitted","procedure","won"].includes(lot.status);
        if (!participating && !work.length) continue;
        const application = work.find(t => t.key === "application");
        const packageDue = application?.manualDeadlineAt ?? application?.internalDeadlineAt ??
          lot.manualSubmissionAt ?? lot.sourceSubmissionAt;
        if (participating && packageDue && eligible(packageDue)) {
          const interval = records.find(o => o.kind === "ready_interval" && o.occurredAt < packageDue &&
            o.endedAt && o.endedAt >= packageDue);
          packages.push({ due: packageDue, readyAt: interval?.occurredAt ?? plan?.packageReadyAt ?? null });
        }
        const milestones = [
          ["application", lot.sourceSubmissionAt, submitted, participating],
          ["procedure", lot.sourceProcedureAt, events.find(e => e.toStatus === "procedure"), submitted],
          ["contract_signing", lot.sourceContractSigningAt, events.find(e => e.toStatus === "contract_signed"), won],
          ["bid_security", lot.sourceBidSecurityAt, null, participating && lot.bidSecurityStatus !== "not_required"],
          ["contract_security", lot.sourceContractSecurityAt, null, won],
        ] as const;
        function addDeadline(kind: "official" | "internal", due: Date, key: string) {
          if (!eligible(due)) return;
          const milestone = milestones.find(([name]) => name === key);
          const task = work.find(t => t.key === key);
          const security = key === "bid_security" || key === "contract_security";
          const intervals = security ? records.filter(o => o.kind === key) : [];
          const event = security ? intervals.find(o => o.occurredAt <= due && (!o.endedAt || o.endedAt >= due)) : milestone?.[2];
          // Only legacy confirmations without any observations have unknown timing.
          if (security && !intervals.length && (task?.status === "done" || (key === "bid_security" &&
            ["guarantee_issued", "deposit_transferred"].includes(lot.bidSecurityStatus)))) return;
          if (!milestone && task?.status === "done" && !task.completedAt) return;
          const completed = milestone ? null : task?.completedAt ?? null;
          deadlines.push({ kind, due, entryId: event?.id ?? task?.id, occurredAt: event?.occurredAt ?? completed,
            enteredAt: event?.enteredAt ?? completed });
        }
        for (const [key, due, , applicable] of milestones) {
          if (due && applicable) addDeadline("official", due, key);
        }
        for (const task of work) {
          if ((!won && task.anchor.startsWith("contract")) || (task.anchor === "procedure" && !submitted) ||
            (task.key === "bid_security" && lot.bidSecurityStatus === "not_required")) continue;
          const due = task.manualDeadlineAt ?? task.internalDeadlineAt;
          if (due) addDeadline("internal", due, task.key);
        }
      }
      const dates = [...history.map(e => e.enteredAt), ...changes.map(c => c.detectedAt),
        ...tasks.flatMap(t => t.createdAt ? [t.createdAt] : [])];
      const firstMonth = settings?.firstMonth ?? monthOf(dates.reduce((min,d) => d < min ? d : min, now), timezone);
      return buildPilotReport({ timezone, firstMonth, now, baseline: settings?.baseline, deadlines, reasons, tasks, packages,
        changes: changes.map(c => ({ ...c, publishedAt: new Date(c.snapshot.notice.updatedAt) })) });
    });
  }
  return { settings, configure, saveBaseline, report };
}
