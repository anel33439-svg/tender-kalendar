import { expect, test } from "@playwright/test";

test("a logged-out specialist is sent to login with the original path", async ({ page }) => {
  await page.goto("/dashboard?filter=active");
  await expect(page).toHaveURL(/[?]callbackUrl=/);
  const login = new URL(page.url());
  expect(login.pathname).toBe("/login");
  expect(login.searchParams.get("callbackUrl")).toBe("/dashboard?filter=active");
  await expect(page.getByRole("heading", { name: "Пилотная организация" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Войти через Яндекс ID" })).toBeVisible();
});

test("an uninvited identity sees a denial message and can retry", async ({ page }) => {
  await page.goto("/login?error=AccessDenied");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("приглашение");
  await expect(page.getByRole("button", { name: "Войти через Яндекс ID" })).toBeVisible();
});

test("an unauthenticated request can reach the Auth.js provider endpoint", async ({ request }) => {
  const response = await request.get("/api/auth/providers");
  expect(response.ok()).toBeTruthy();
  expect(Object.keys(await response.json())).toEqual(["yandex"]);
});

test("the login action sends the browser to Yandex with identity-only permissions", async ({ page }) => {
  await page.route("https://oauth.yandex.ru/authorize?**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Mock Yandex OAuth</title>" }));
  await page.goto("/login?callbackUrl=%2Fdashboard");
  await page.getByRole("button", { name: "Войти через Яндекс ID" }).click();
  await expect(page).toHaveURL(/^https:\/\/oauth\.yandex\.ru\/authorize\?/);
  const authorize = new URL(page.url());
  expect(authorize.searchParams.get("scope")?.split(" ").sort()).toEqual(["login:email", "login:info"]);
});
