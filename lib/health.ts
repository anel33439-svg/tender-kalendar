export interface HealthSnapshot { lastSeenAt: Date | null; sourceFreshness: "fresh" | "stale" | "not_monitored" }
export async function healthResponse(load: () => Promise<HealthSnapshot>, now = new Date()) {
  try {
    const data = await load();
    const age = data.lastSeenAt ? +now - +data.lastSeenAt : null;
    const worker = age === null ? "missing" : age < 0 || age > 600000 ? "stale" : "ok";
    return {status: worker === "ok" ? 200 : 503, body: {web:"ok", database:"ok", worker,
      source:{decision:"NO-GO", mode:"manual", freshness:data.sourceFreshness}}};
  } catch {
    return {status:503, body:{web:"ok", database:"unavailable", worker:"unknown",
      source:{decision:"NO-GO", mode:"manual", freshness:"unknown"}}};
  }
}
