import { expect, it } from "vitest";
import { formatMessage } from "./service";

it("provides localized context and only a deep link", () => {
  const input = formatMessage({ tender: "Аукцион", lot: "Лот 3", action: "Подписать", role: "Директор",
    risk: "Срок", official: new Date("2026-01-01T10:00Z"), internal: new Date("2026-01-01T09:00Z"),
    href: "/tenders/id#task-id" }, "Europe/Moscow", "https://example.org");
  expect(Object.keys(input)).toEqual(["text"]);
  for (const value of ["Аукцион", "Лот 3", "Подписать", "Директор", "Срок", "13:00", "12:00",
    "https://example.org/tenders/id#task-id"]) expect(input.text).toContain(value);
});
