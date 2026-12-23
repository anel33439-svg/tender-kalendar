import { randomUUID } from "node:crypto";
import { z } from "zod";
import { TenderWorkflowError } from "../domain/tenders/workflow";
import { DiskError } from "../integrations/yandex-disk/types";

type Operation = "database.operation" | "disk.operation" | "worker.job" | "worker.startup" | "worker.shutdown" | "action.save" | "action.feasibility";
const databaseCategories: Record<string, string> = {
  "40P01": "database_deadlock", "40001": "database_serialization", "23505": "database_conflict",
  "23503": "database_reference", "08006": "database_connection", ECONNREFUSED: "database_connection", ETIMEDOUT: "timeout",
};
export function reportFailure(operation: Operation, error: unknown, sink: (message: string) => void = console.error) {
  let category = "unexpected";
  if (error instanceof z.ZodError || error instanceof RangeError) category = "invalid_input";
  else if (error instanceof TenderWorkflowError) category = error.code;
  else if (error instanceof DiskError) category = error.code;
  else {
    // Driver wrappers may put the safe SQLSTATE on their cause. Never copy messages or parameters.
    let candidate: unknown = error;
    for (let depth = 0; depth < 3 && candidate && typeof candidate === "object"; depth++) {
      const value = candidate as { code?: unknown; cause?: unknown };
      if (typeof value.code === "string" && Object.hasOwn(databaseCategories, value.code)) {
        category = databaseCategories[value.code]; break;
      }
      candidate = value.cause;
    }
  }
  const record = { event: "operation.failure", operation, category, reference: randomUUID() };
  try { sink(JSON.stringify(record)); } catch { /* Diagnostics must not replace the operation's failure. */ }
  return record;
}
