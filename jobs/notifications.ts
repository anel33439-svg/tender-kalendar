import { z } from "zod";
import type { Db } from "../db/client";
import { DeliveryError, type NotificationProvider } from "../domain/notifications/provider";
import { formatMessage, reminderContexts, sourceContext, type NotificationDelivery } from "../domain/notifications/service";
import { maxProvider } from "../integrations/max/provider";
import { telegramProvider } from "../integrations/telegram/provider";
import type { AppEnv } from "../lib/env";

type Providers = Partial<Record<NotificationDelivery["channel"], NotificationProvider>>;
export function configuredProviders(env: AppEnv): Providers {
  const providers: Providers = {};
  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID)
    providers.telegram = telegramProvider(env.TELEGRAM_BOT_TOKEN, env.TELEGRAM_CHAT_ID);
  if (env.MAX_BOT_TOKEN && env.MAX_CHAT_ID)
    providers.max = maxProvider(env.MAX_BOT_TOKEN, env.MAX_CHAT_ID);
  return providers;
}

export function createNotifications(scope: ReturnType<Db["forOrganization"]>, appUrl: string, providers: Providers) {
  const store = scope.notifications;
  const channels = (["telegram", "max"] as const).filter(channel => providers[channel]);
  async function enabledChannels() {
    const settings = await scope.metrics.settings();
    return { settings, enabled: channels.filter(channel => settings[channel]) };
  }
  async function reminders(now: Date) {
    const { settings, enabled } = await enabledChannels();
    if (!enabled.length) return [];
    const { timezone } = await scope.getOrganization();
    const events = reminderContexts(await scope.getDashboardData({ activeOnly: true }), timezone, now, settings);
    const done = new Set((await store.finished([...events.keys()]))
      .map(r => r.channel + "/" + r.eventId));
    return [...events.keys()].filter(id => enabled.some(c => !done.has(c + "/" + id)));
  }

  async function deliver(eventId: string, now: Date) {
    if (!channels.length) return;
    const source = z.uuid().safeParse(eventId).success;
    let success = true;
    let retry = false;
    let attempted = false;
    for (const channel of channels) {
      const { settings, enabled } = await enabledChannels();
      if (!enabled.includes(channel)) continue;
      attempted = true;
      const { timezone } = await scope.getOrganization();
      const event = source ? await store.sourceEvent(eventId) : undefined;
      if (source && !event) return;
      const [kind, id] = eventId.split(":");
      if (!source && (!z.uuid().safeParse(id).success || !["task", "missing-date", "doc", "decision"].includes(kind))) return;
      const selection = event ? { noticeId: event.noticeId, snapshotId: event.snapshotId ?? undefined } :
        kind === "doc" ? { documentId: id } : kind === "decision" ? { lotId: id } : { taskId: id };
      const data = await scope.getDashboardData(selection);
      const context = event ? sourceContext(data, event) : reminderContexts(data, timezone, now, settings).get(eventId);
      if (!context) return;
      const message = formatMessage(context, timezone, appUrl);
      const input = { eventId, channel, now };
      let row = await store.queueNotification(input);
      if (row.status === "sending") {
        let externalId = null;
        let error: NotificationDelivery["error"] = null;
        try {
          externalId = (await providers[channel]!.send(message)).externalId;
        } catch (failure) {
          error = failure instanceof DeliveryError ? failure.code : "uncertain";
        }
        row = await store.finish(input, row.attempts, externalId, error);
        // A newer attempt owns the receipt; never overwrite it or acknowledge on its behalf.
        if (!row) throw new Error("Retry delivery");
      }
      if (row.status !== "sent") success = false;
      if (row.status === "retry") retry = true;
    }
    if (attempted && success && source) await scope.sourceJobs.acknowledgeDelivery(eventId, now);
    if (retry) throw new Error("Retry delivery");
  }
  return { reminders, deliver, enabled: channels.length > 0 };
}
