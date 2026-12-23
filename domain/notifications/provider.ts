import { setTimeout as delay } from "node:timers/promises";
import { deliveryPolicy } from "../operations/policy";

export type NotificationMessage = { text: string };
export type DeliveryReceipt = { externalId: string };
export interface NotificationProvider {
  send(input: NotificationMessage): Promise<DeliveryReceipt>;
}
export class DeliveryError extends Error {
  constructor(readonly code: "transient" | "uncertain" | "rejected") {
    super(code);
  }
}

// Serialize per specialist chat, including concurrent requests in this worker.
export function httpProvider(url: string, request: typeof fetch, headers: Record<string, string>,
  body: (text: string) => object, receipt: (data: unknown) => string): NotificationProvider {
  let ready = Promise.resolve();
  let next = 0;
  async function post({ text }: NotificationMessage, expires: number) {
    if (next > Date.now()) await delay(next - Date.now());
    const remaining = expires - Date.now();
    if (remaining <= 0) throw new DeliveryError("transient");
    next = Date.now() + deliveryPolicy.chatIntervalMs;
    try {
      const response = await request(url, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(remaining),
        headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body(text)),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new DeliveryError(response.status === 429 || response.status >= 500 ? "transient" : "rejected");
      }
      return { externalId: receipt(await response.json()) };
    } catch (error) {
      throw error instanceof DeliveryError ? error : new DeliveryError("uncertain");
    }
  }
  return { send(input) {
    const expires = Date.now() + deliveryPolicy.httpTimeoutMs;
    const result = ready.then(() => post(input, expires));
    ready = result.then(() => undefined, () => undefined);
    return result;
  } };
}
