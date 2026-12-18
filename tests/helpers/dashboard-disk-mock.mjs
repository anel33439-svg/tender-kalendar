import { setupServer } from "msw/node";
import { http, HttpResponse } from "msw";

const root = { path: "disk:/", type: "dir", name: "Диск" };
const folder = { path: "disk:/Документы компании", type: "dir", name: "Документы компании" };
const file = {
  path: "disk:/Документы компании/лицензия.pdf", type: "file", name: "лицензия.pdf",
  resource_id: "file-test-id", modified: "2026-12-18T09:00:00Z",
};
const accessToken = "playwright-disk-access-secret";
setupServer(
  http.post("https://oauth.yandex.com/token", async ({ request }) => {
    const params = await request.formData();
    if (params.get("code") !== "playwright-disk-code" || !params.get("code_verifier") || !params.get("device_id")) {
      return new HttpResponse(null, { status: 400 });
    }
    return HttpResponse.json({ token_type: "bearer", access_token: accessToken, refresh_token: "playwright-disk-refresh-secret", expires_in: 3600 });
  }),
  http.post("https://oauth.yandex.com/revoke_token", async ({ request }) => {
    const params = await request.formData();
    return params.get("access_token") === accessToken ? HttpResponse.json({ status: "ok" }) : new HttpResponse(null, { status: 400 });
  }),
  http.get("https://cloud-api.yandex.net/v1/disk/resources", ({ request }) => {
    if (request.headers.get("authorization") !== `OAuth ${accessToken}`) return new HttpResponse(null, { status: 401 });
    const path = new URL(request.url).searchParams.get("path");
    if (path === root.path) return HttpResponse.json({ ...root, _embedded: { total: 1, items: [folder] } });
    if (path === folder.path) return HttpResponse.json({ ...folder, _embedded: { total: 1, items: [file] } });
    if (path === file.path) return HttpResponse.json(file);
    return new HttpResponse(null, { status: 404 });
  }),
  http.all("https://oauth.yandex.com/*", () => new HttpResponse(null, { status: 503 })),
  http.all("https://cloud-api.yandex.net/*", () => new HttpResponse(null, { status: 503 })),
).listen({ onUnhandledFrame: "bypass" });
