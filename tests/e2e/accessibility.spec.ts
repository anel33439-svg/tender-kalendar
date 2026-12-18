import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { signInSpecialist } from "./dashboard-session";

test.beforeEach(async ({ context, baseURL }) => {
  await signInSpecialist(context, baseURL!);
});

test("the work queue and add form expose visible keyboard focus and accessible labels", async ({ page }) => {
  await page.goto("/attention");
  await expect(page.getByRole("heading", { name: "Внимание" })).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "К содержимому" })).toBeFocused();
  const outline = await page.getByRole("link", { name: "К содержимому" }).evaluate((el) =>
    getComputedStyle(el).outlineStyle
  );
  expect(outline).not.toBe("none");
  await expect(page.getByText("Не хватает времени").first()).toBeVisible();
  for (const path of ["/attention", "/tenders?add=1", "/calendar"]) {
    await page.goto(path);
    await expect(page.getByRole("main")).toBeVisible();
    const audit = await new AxeBuilder({ page }).analyze();
    expect(audit.violations.filter(({ impact }) => impact === "critical" || impact === "serious")
      .map(({ id, nodes }) => ({ id, targets: nodes.map(({ target }) => target) })), path).toEqual([]);
  }
  await page.goto("/tenders?add=1");
  await expect(page.getByLabel("Предмет закупки")).toBeVisible();
});

test("calendar uses month and week controls on desktop and a reflowing date list on mobile and at 200% zoom", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/calendar");
  await expect(page.getByRole("button", { name: "Неделя", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Неделя", exact: true }).click();
  await expect(page.getByRole("button", { name: "Неделя", exact: true })).toHaveAttribute("aria-pressed", "true");
  const weekAudit = await new AxeBuilder({ page }).analyze();
  expect(weekAudit.violations.filter(({ impact }) => impact === "critical" || impact === "serious")
    .map(({ id, nodes }) => ({ id, targets: nodes.map(({ target }) => target) })), "Неделя").toEqual([]);

  await page.addStyleTag({ content: "html { zoom: 2; }" });
  // Browser zoom halves the CSS viewport, including width-based responsive styles.
  await page.setViewportSize({ width: 640, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
    .toBeLessThanOrEqual(0);
  await page.reload();
  await page.setViewportSize({ width: 390, height: 844 });
  for (const group of ["Сегодня", "Следующие 7 дней", "Позже"]) {
    await expect(page.getByRole("heading", { name: group, exact: true })).toBeVisible();
  }
  await expect(page.getByRole("button", { name: "Неделя", exact: true })).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
