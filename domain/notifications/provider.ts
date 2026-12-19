import { setTimeout as delay } from "node:timers/promises";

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
  async function post({ text }: NotificationMessage) {
    if (next > Date.now()) await delay(next - Date.now());
    next = Date.now() + 1100;
    try {
      const response = await request(url, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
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
    const result = ready.then(() => post(input));
    ready = result.then(() => undefined, () => undefined);
    return result;
  } };
}
