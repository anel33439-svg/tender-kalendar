import { test, expect } from "@playwright/test";
import { signInSpecialist } from "./dashboard-session";

test("specialist edits reminders and imports a partial baseline on mobile", async ({ page, context, baseURL }) => {
  await signInSpecialist(context, baseURL!);
  await page.setViewportSize({ width: 390, height: 850 });
  await page.goto("/settings");
  await page.getByLabel("До срока, часов").fill("32");
  await page.getByRole("button", { name: "Сохранить настройки" }).press("Enter");
  await expect(page.getByRole("status").filter({hasText: "Сохранено"})).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("До срока, часов")).toHaveValue("32");
  await page.getByRole("link", { name: "Отчёты" }).click();
  await expect(page.getByText("Первый месяц формирует базу", {exact:false})).toBeVisible();
  await page.getByText("Исторические данные").click();
  await page.getByLabel("Пропущено официальных сроков").fill("9");
  await page.getByRole("button", { name: "Сохранить базу" }).click();
  await expect(page.getByRole("row").filter({ hasText: "Пропущено официальных сроков" }).getByRole("cell").first()).toHaveText("9");
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Скачать CSV" }).click();
  expect((await download).suggestedFilename()).toBe("pilot.csv");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});
