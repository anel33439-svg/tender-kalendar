import { expect, it } from "vitest";
import { reportFailure } from "../../lib/diagnostics";
import { actionError } from "../../lib/action-errors";
import { TenderWorkflowError } from "../../domain/tenders/workflow";
import { z } from "zod";

it("keeps safe failure categories and a reference without raw messages, SQL or credentials", () => {
  const output: string[] = [];
  const error = Object.assign(new Error("postgres://secret SQL query document-path"), { code: "40P01", detail: "private" });
  const result = reportFailure("database.operation", error, message => output.push(message));
  expect(result.category).toBe("database_deadlock");
  expect(result.reference).toMatch(/^[0-9a-f-]{36}$/);
  expect(output).toEqual([JSON.stringify(result)]);
  for (const value of ["secret", "SQL", "document-path", "private"]) expect(output.join()).not.toContain(value);
});

it("distinguishes invalid document input from a storage failure", () => {
  expect(actionError(new TenderWorkflowError("storage_failure")).error).toBe("Данные не сохранились. Попробуйте ещё раз.");
  expect(actionError(z.string().safeParse(1).error).error).toBe("Проверьте заполненные поля, даты и ссылки.");
});
