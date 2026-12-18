import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { signInSpecialist } from "./dashboard-session";

test.beforeEach(async ({ context, baseURL }) => {
  await signInSpecialist(context, baseURL!);
});

async function saveManualDate(page: Page, fieldLabel: string, value: string) {
  const input = page.getByLabel(fieldLabel, { exact: true });
  await input.fill(value);
  await page.locator("form").filter({ has: input }).getByRole("button", { name: /^Сохранить/ }).click();
}

test("records a signed contract for one manual lot and leaves its sibling untouched", async ({ page }) => {
  const reference = randomUUID();
  const primaryLot = "Монтаж вентиляции " + reference.slice(0, 8);
  const siblingLot = "Балансировка системы " + reference.slice(0, 8);
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/attention$/);
  await page.getByRole("link", { name: "Добавить тендер" }).click();
  await page.getByLabel("Предмет закупки").fill("Монтаж систем вентиляции");
  await page.getByLabel("Заказчик").fill("Учебная организация");
  await page.getByLabel("Номер закупки").fill("ВЕНТ-" + reference);
  await page.getByLabel("Название лота").fill(primaryLot);
  await page.getByLabel("Окончание подачи").fill("2035-02-07T12:00");
  await page.getByRole("button", { name: "Добавить лот" }).click();
  const siblingForm = page.getByRole("group", { name: "Лот 2" });
  await siblingForm.getByLabel("Название лота").fill(siblingLot);
  await siblingForm.getByLabel("Окончание подачи").fill("2035-02-08T12:00");
  await page.getByRole("button", { name: "Сохранить закупку" }).click();

  await page.getByRole("link", { name: primaryLot, exact: true }).click();
  await expect(page.getByRole("heading", { name: primaryLot })).toBeVisible();
  await page.getByRole("button", { name: "Начать оценку", exact: true }).click();
  await page.getByLabel("Техническая выполнимость").selectOption("conditional");
  await page.getByLabel("Начальная цена, ₽").fill("1500000");
  await page.getByLabel("Предварительная себестоимость, ₽").fill("1200000");
  await page.getByLabel("Предполагаемая маржа, %").fill("20");
  await page.getByLabel("Критические требования и риски").fill("Проверить доступ к шахтам");
  await page.getByRole("button", { name: "Сохранить оценку" }).click();
  const summary = page.getByRole("region", { name: "Сводка для директора" });
  await expect(summary).toContainText("Проверить доступ к шахтам");
  await page.getByRole("button", { name: "Передать директору", exact: true }).click();
  await expect(page.getByLabel("Статус лота")).toContainText("Ожидает решения");
  await page.reload();
  await expect(summary).toContainText("Проверить доступ к шахтам");
  await expect(summary).toContainText(/20\s*%/);
  await expect(summary).toContainText("Выполнимо при условиях");
  await expect(summary).toContainText("Учебная организация");
  await page.getByLabel("Когда директор принял решение").fill("2026-12-18T09:00");
  await page.getByRole("button", { name: "Зафиксировать участие", exact: true }).click();
  await page.getByRole("button", { name: "Создать план", exact: true }).click();

  const proposal = page.getByRole("group", { name: "Техническое предложение" });
  await proposal.getByLabel("Состояние документа").selectOption("ready");
  await proposal.getByRole("button", { name: "Сохранить документ" }).click();

  await page.getByLabel("Состояние обеспечения").selectOption("deposit_transferred");
  await page.getByRole("button", { name: "Сохранить обеспечение" }).click();
  await expect(page.getByRole("button", { name: "Сохранить обеспечение" })).toBeEnabled();
  await page.reload();
  await expect(page.getByLabel("Состояние обеспечения")).toHaveValue("deposit_transferred");
  await expect(proposal.getByLabel("Состояние документа")).toHaveValue("ready");

  await page.getByText("Подать с объяснением", { exact: true }).click();
  await expect(page.getByLabel("Причина подачи с неполным пакетом")).toBeVisible();
  await page.getByLabel("Причина подачи с неполным пакетом").fill("Решение директора зафиксировано вне сервиса");
  await page.getByRole("button", { name: "Зафиксировать подачу" }).click();
  for (const action of ["Начать процедуру", "Зафиксировать победу"]) {
    await page.getByRole("button", { name: action, exact: true }).click();
  }
  const signingTask = page.getByRole("listitem").filter({ has: page.getByText("Подписать контракт", { exact: true }) });
  await expect(signingTask).toContainText("Ожидает даты");
  await page.getByText("Изменить ручные сроки", { exact: true }).click();
  await saveManualDate(page, "Ручной срок подписания контракта", "2035-02-16T13:30");
  await expect(signingTask.locator("time")).toHaveAttribute("datetime", "2035-02-16T10:30:00.000Z");
  await page.getByRole("navigation").getByRole("link", { name: "Календарь" }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("listitem").filter({ hasText: primaryLot })
    .getByRole("link", { name: "Подписание контракта", exact: true })).toBeVisible();
  await page.goBack();
  await page.getByRole("button", { name: "Зафиксировать подписание", exact: true }).click();
  await expect(page.getByLabel("Статус лота")).toContainText("Контракт подписан");
  await page.getByRole("navigation").getByRole("link", { name: "Тендеры" }).click();
  await page.getByRole("link", { name: siblingLot, exact: true }).click();
  await expect(page.getByLabel("Статус лота")).toContainText("Найден");
  await expect(page.getByRole("button", { name: "Начать оценку" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Техническое предложение" })).toHaveCount(0);
  await expect(page.getByText("Проверить доступ к шахтам")).toHaveCount(0);
});

test("preserves independent deadline edits made from stale tabs and allows clearing one", async ({ page, context }) => {
  const lotName = "Координация монтажа " + randomUUID().slice(0, 8);
  await page.goto("/tenders?add=1");
  await page.getByLabel("Предмет закупки").fill("Инженерные работы");
  await page.getByLabel("Название лота").fill(lotName);
  await page.getByRole("button", { name: "Сохранить закупку" }).click();
  const lotPath = await page.getByRole("link", { name: lotName, exact: true }).getAttribute("href");
  expect(lotPath).toMatch(/^\/tenders\//);
  await page.goto(lotPath!);
  const secondTab = await context.newPage();
  await secondTab.goto(lotPath!);
  for (const tab of [page, secondTab]) {
    await tab.getByText("Изменить ручные сроки", { exact: true }).click();
    await expect(tab.getByLabel("Ручной срок обеспечения контракта", { exact: true })).toHaveValue("");
  }

  const security = 'time[datetime="2035-02-14T09:00:00.000Z"]';
  const signing = 'time[datetime="2035-02-16T10:30:00.000Z"]';
  await saveManualDate(page, "Ручной срок обеспечения контракта", "2035-02-14T12:00");
  await expect(page.locator(security)).toBeVisible();
  await saveManualDate(secondTab, "Ручной срок подписания контракта", "2035-02-16T13:30");
  await expect(secondTab.locator(signing)).toBeVisible();
  await expect(secondTab.locator(security)).toBeVisible();

  await secondTab.reload();
  await secondTab.getByText("Изменить ручные сроки", { exact: true }).click();
  await saveManualDate(secondTab, "Ручной срок обеспечения контракта", "");
  await expect(secondTab.locator(security)).toHaveCount(0);
  await expect(secondTab.locator(signing)).toBeVisible();
});

test("agrees on incomplete readiness in the list and detail after a source extension", async ({ page }) => {
  await page.goto("/tenders");
  const row = page.getByRole("article").filter({ has: page.getByRole("link", { name: "Ventilation system", exact: true }) });
  await expect(row).toContainText("Пакет неполный");
  await row.getByRole("link", { name: "Ventilation system", exact: true }).click();
  const docs = page.getByRole("region", { name: "Документы" });
  await expect(docs).toContainText("Истечёт до подачи");
  await expect(page.getByText("Подать с объяснением", { exact: true })).toBeVisible();
});

test("keeps both lots available for correction when their numbers conflict", async ({ page }) => {
  await page.goto("/tenders?add=1");
  await page.getByLabel("Предмет закупки").fill("Настройка автоматики");
  await page.getByRole("group", { name: "Лот 1" }).getByLabel("Название лота").fill("Автоматика первого корпуса");
  await page.getByRole("button", { name: "Добавить лот" }).click();
  const sibling = page.getByRole("group", { name: "Лот 2" });
  await sibling.getByLabel("Название лота").fill("Автоматика второго корпуса");
  await sibling.getByLabel("Номер лота").fill("1");
  await page.getByRole("button", { name: "Сохранить закупку" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Проверьте номер закупки и лотов");
  await expect(page.getByLabel("Предмет закупки")).toHaveValue("Настройка автоматики");
  await expect(sibling.getByLabel("Название лота")).toHaveValue("Автоматика второго корпуса");
});

test("puts the most urgent work first, even when another lot has an earlier deadline", async ({ page }) => {
  await page.goto("/attention");
  const queue = page.getByRole("list", { name: "Очередь действий" });
  await expect(queue).toBeVisible();
  const labels = await queue.locator("[data-risk]").evaluateAll((rows) =>
    [...new Set(rows.map((row) => row.getAttribute("data-risk")))]
  );
  expect(labels).toEqual(["critical", "source", "due", "expiring", "owner", "upcoming"]);
  const first = queue.getByRole("listitem").first();
  await expect(first).toContainText("Не хватает времени");
  await first.getByRole("link").click();
  await expect(page).toHaveURL(/\/tenders\/[0-9a-f-]+/);
});
