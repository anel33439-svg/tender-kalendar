import { expect, test } from "@playwright/test";
import { signInSpecialist } from "./dashboard-session";
test("release health reports separate operational states without credentials", async ({ request }) => {
  const response = await request.get("/api/health");
  expect(response.status()).toBe(503); // fixture deliberately has no worker process
  expect(await response.json()).toEqual({web:"ok", database:"ok", worker:"missing", source:{decision:"NO-GO",mode:"manual",freshness:"stale"}});
  expect(response.headers()["cache-control"]).toContain("no-store");
});
test("release specialist can reach critical work and download a report", async ({page,context,baseURL}) => {
  await page.goto("/attention");
  await expect(page).toHaveURL(/\/login/);
  await signInSpecialist(context,baseURL!);
  await page.goto("/attention");
  await expect(page.getByText("Не хватает времени").first()).toBeVisible();
  await page.goto("/reports");
  const download = page.waitForEvent("download");
  await page.getByRole("link",{name:"Скачать CSV"}).click();
  expect((await download).suggestedFilename()).toBe("pilot.csv");
});
