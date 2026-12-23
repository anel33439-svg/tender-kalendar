import { expect, test } from "@playwright/test";
import { signInSpecialist } from "./dashboard-session";

test("dossier tracks document validity and keeps credentials out of browser output", async ({ page, context, baseURL }) => {
  await signInSpecialist(context, baseURL!);
  const consoleMessages: string[] = [];
  page.on("console", (message) => consoleMessages.push(message.text()));
  await page.goto("/documents");
  await expect(page.getByRole("heading", { name: "Документы", exact: true })).toBeVisible();
  const panel = page.getByRole("region", { name: "Справка об отсутствии задолженности по заработной плате" });
  await expect(panel.getByText("Документ отсутствует")).toBeVisible();
  await panel.getByText("Добавить документ").click();
  await panel.getByLabel("Название").fill("Справка для пилота");
  await panel.getByLabel("Ссылка на файл").fill("https://disk.yandex.ru/client/disk");
  await panel.getByRole("button", { name: "Сохранить документ" }).click();
  await expect(panel.getByText("Проверьте срок действия")).toBeVisible();
  await expect(panel.getByRole("link", { name: "Справка для пилота" })).toBeVisible();
  const content = [await page.content(), await (await page.request.get("/api/auth/session")).text(),
    await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } })), ...consoleMessages].join(" ");
  expect(content).not.toContain("playwright-disk-access-secret");
  expect(content).not.toContain("playwright-disk-refresh-secret");
});

test("connects separately, links a Disk file through metadata, and revokes consent", async ({ page, context, baseURL }) => {
  await signInSpecialist(context, baseURL!);
  const consoleMessages: string[] = [];
  page.on("console", (message) => consoleMessages.push(message.text()));
  await page.route("https://oauth.yandex.com/authorize?**", async (route) => {
    const provider = new URL(route.request().url());
    expect(provider.searchParams.get("scope")).toBe("cloud_api:disk.read,cloud_api:disk.write");
    const callback = new URL("/api/integrations/yandex/callback", baseURL);
    callback.searchParams.set("state", provider.searchParams.get("state")!);
    callback.searchParams.set("code", "playwright-disk-code");
    await route.fulfill({ status: 302, headers: { location: callback.href } });
  });
  await page.goto("/documents");
  await expect(page.getByText("Не подключён", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Подключить Яндекс Диск" }).click();
  await expect(page.getByText("Подключён", { exact: true })).toBeVisible();
  const region = page.getByRole("region", { name: "Сертификаты, лицензии и СРО" });
  await region.getByRole("link", { name: "Выбрать с Диска" }).click();
  await expect(page.getByRole("link", { name: "Документы компании", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Выбрать Документы компании" })).toHaveCount(0);
  await page.getByRole("link", { name: "Документы компании", exact: true }).click();
  await page.getByRole("link", { name: "Выбрать лицензия.pdf" }).click();
  const picker = page.getByRole("region", { name: "Файлы и папки" });
  const tomorrow = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
  await picker.getByLabel("Действует до").fill(tomorrow);
  await picker.getByRole("button", { name: "Сохранить документ" }).click();
  await expect(region.getByText("Действует", { exact: true })).toBeVisible();
  await expect(region.getByRole("link", { name: "лицензия.pdf" })).toHaveAttribute("href", /^https:\/\/disk\.yandex\.ru\/client\/disk\//);
  const entry = region.locator("li").filter({ has: page.getByRole("link", { name: "лицензия.pdf", exact: true }) });
  await entry.getByText("Изменить сведения", { exact: true }).click();
  await entry.getByLabel("Версия", { exact: true }).fill("OLD-V1");
  await entry.getByRole("button", { name: "Сохранить документ" }).click();
  await expect(entry.locator("form")).toHaveAttribute("aria-busy", "false");
  await page.reload();
  await entry.getByText("Изменить сведения", { exact: true }).click();
  await expect(entry.getByLabel("Версия", { exact: true })).toHaveValue("OLD-V1");
  await entry.getByRole("link", { name: "Заменить с Диска" }).click();
  await page.getByRole("link", { name: "Документы компании", exact: true }).click();
  await page.getByRole("link", { name: "Выбрать лицензия.pdf" }).click();
  await expect(picker.getByLabel("Версия", { exact: true })).toHaveValue("");
  await picker.getByRole("button", { name: "Сохранить документ" }).click();
  await expect(picker).toHaveCount(0);
  await entry.getByText("Изменить сведения", { exact: true }).click();
  await expect(entry.getByLabel("Версия", { exact: true })).toHaveValue("2026-12-18T09:00:00Z");
  const rendered = [await page.content(), await (await page.request.get("/api/auth/session")).text(),
    await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } })), ...consoleMessages].join(" ");
  for (const secret of ["playwright-disk-access-secret", "playwright-disk-refresh-secret", "playwright-disk-app-secret"]) {
    expect(rendered).not.toContain(secret);
  }
  await page.getByRole("button", { name: "Отключить", exact: true }).click();
  await expect(page.getByText("Не подключён", { exact: true })).toBeVisible();
  await expect(region.getByRole("link", { name: "лицензия.pdf" })).toBeVisible();
});
