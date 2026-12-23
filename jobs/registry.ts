import type { PgBoss } from "pg-boss";
import { z } from "zod";
import { reportFailure } from "../lib/diagnostics";
import { deliveryPolicy, sourcePolicy } from "../domain/operations/policy";
import type { EisSource } from "../integrations/eis/source";
import type { createNotifications } from "./notifications";
import type { createSourceJobs } from "./source-sync";

export interface WorkerDependencies {
  notifications?: ReturnType<typeof createNotifications>;
  store: ReturnType<typeof createSourceJobs>;
  source: EisSource | null;
  now?: () => Date;
}

const interval = sourcePolicy.dispatchSeconds;
const syncPayload = z.strictObject({ organizationId: z.uuid(), noticeId: z.uuid(), windowStart: z.int() });

export async function registerJobs(boss: PgBoss, { store, source, notifications, now = () => new Date() }: WorkerDependencies) {
  const { organizationId } = store;
  await boss.createQueue("source.dispatch", { policy: "exclusive" });
  await boss.createQueue("source.stale-check", { policy: "exclusive" });
  await boss.createQueue("source.sync", { policy: "singleton" });
  await boss.createQueue("notification.deliver", { policy: "exclusive" });

  async function flush() {
    if (notifications && !notifications.enabled) return;
    for (const { eventId } of await store.pending(now())) {
      await boss.send("notification.deliver", { organizationId, eventId }, {
        singletonKey: organizationId + "/" + eventId,
        retryDelay: deliveryPolicy.retryDelaySeconds, retryLimit: deliveryPolicy.queueRetryLimit,
      });
      // A null result also confirms an existing exclusive job. Rotate it out of the batch.
      await store.markQueued(eventId, now());
    }
  }

  async function handle(queue: string, process: (data: unknown) => Promise<void>) {
    await boss.work(queue, async jobs => {
      try {
        for (const job of jobs) await process(job.data);
      } catch (error) {
        reportFailure("worker.job", error);
        // pg-boss persists rejected handler errors.
        throw new Error("Worker job failed");
      }
    });
  }

  const options = { tz: "UTC", missed: "once" } as const;
  if (notifications?.enabled) {
    await handle("notification.deliver", async data => {
      const job = z.strictObject({ organizationId: z.uuid(), eventId: z.string().min(1).max(180) }).parse(data);
      if (job.organizationId !== organizationId) throw new Error("Invalid scope");
      await notifications.deliver(job.eventId, now());
    });
  }
  if (source) {
    await handle("source.dispatch", async () => {
      const windowStart = Math.floor(now().getTime() / (interval * 1000)) * interval * 1000;
      for (const noticeId of await store.active()) {
        await boss.send("source.sync", { organizationId, noticeId, windowStart }, {
          singletonKey: organizationId + "/" + noticeId, singletonSeconds: interval,
        });
      }
    });
    await handle("source.sync", async data => {
      const job = syncPayload.parse(data);
      if (job.organizationId !== organizationId) throw new Error("Invalid scope");
      await store.sync(job.noticeId, new Date(job.windowStart), source, now);
      await flush();
    });
    await boss.schedule("source.dispatch", "0 */3 * * *", {}, options);
  }
  await handle("source.stale-check", async () => {
    const time = now();
    if (source) await store.sweep(time);
    await flush();
    if (notifications?.enabled) {
      for (const eventId of await notifications.reminders(time)) {
        await boss.send("notification.deliver", { organizationId, eventId }, {
          singletonKey: organizationId + "/" + eventId, retryDelay: deliveryPolicy.retryDelaySeconds, retryLimit: deliveryPolicy.queueRetryLimit,
        });
      }
    }
    await store.heartbeat(time);
  });
  await boss.schedule("source.stale-check", "*/5 * * * *", {}, options);
}
