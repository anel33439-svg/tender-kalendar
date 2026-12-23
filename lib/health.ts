import { healthPolicy, sourcePolicy } from "../domain/operations/policy";
export interface HealthSnapshot { lastSeenAt: Date | null; sourceFreshness: "fresh" | "stale" | "not_monitored" }

// One cached result and one in-flight load per web process, including failures.
// Browser/proxy caching remains disabled on the HTTP response.
export function createHealthProbe(load: (signal: AbortSignal) => Promise<HealthSnapshot>, clock = Date.now) {
  type Result = Awaited<ReturnType<typeof healthResponse>>;
  let cached: { result: Result; at: number } | undefined;
  let pending: Promise<Result> | undefined;
  let active: Promise<Result> | undefined;
  return function probe(): Promise<Result> {
    const now = clock();
    if (cached && now >= cached.at && now - cached.at < healthPolicy.cacheMs) return Promise.resolve(cached.result);
    if (pending) return pending;
    // A loader that ignores cancellation must not accumulate behind timed-out probes.
    if (active) return Promise.resolve(unavailableHealth());
    const controller = new AbortController();
    const work = healthResponse(() => load(controller.signal), () => new Date(clock()));
    active = work;
    void work.then(() => { if (active === work) active = undefined; });
    let timer: ReturnType<typeof setTimeout>;
    const deadline = new Promise<Result>(resolve => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(unavailableHealth());
      }, healthPolicy.totalMs);
    });
    pending = Promise.race([work, deadline]).then(result => {
      cached = { result, at: clock() };
      return result;
    }).finally(() => { clearTimeout(timer); pending = undefined; });
    return pending;
  };
}

function unavailableHealth() {
  return {status:503, body:{web:"ok", database:"unavailable", worker:"unknown",
    source:{decision:"NO-GO", mode:"manual", freshness:"unknown"}}};
}

export async function healthResponse(load: () => Promise<HealthSnapshot>, now: Date | (() => Date) = () => new Date()) {
  try {
    const data = await load();
    const evaluatedAt = typeof now === "function" ? now() : now;
    const age = data.lastSeenAt ? +evaluatedAt - +data.lastSeenAt : null;
    const worker = age === null ? "missing" : age < 0 || age > sourcePolicy.workerStaleMs ? "stale" : "ok";
    return {status: worker === "ok" ? 200 : 503, body: {web:"ok", database:"ok", worker,
      source:{decision:"NO-GO", mode:"manual", freshness:data.sourceFreshness}}};
  } catch {
    return unavailableHealth();
  }
}
