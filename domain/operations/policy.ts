export const deliveryPolicy = {
  maxAttempts: 4, claimMs: 60_000, retryDelaySeconds: 65, queueRetryLimit: 3,
  httpTimeoutMs: 10_000, chatIntervalMs: 1_100,
} as const;
export const sourcePolicy = {
  dispatchSeconds: 10_800, staleMs: 6 * 3_600_000, failureLimit: 2,
  pendingRetryMs: 10 * 60_000, pendingBatch: 100, workerStaleMs: 10 * 60_000,
} as const;
export const healthPolicy = {
  cacheMs: 5000, totalMs: 4000, connectMs: 1000, statementMs: 2000,
} as const;
