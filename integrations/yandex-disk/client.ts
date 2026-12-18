import { z } from "zod";
import { diskChild, DiskError, diskPath, diskResourceId, diskRoot, requireDiskPath } from "./types";

const endpoint = "https://cloud-api.yandex.net/v1/disk/resources";
const pageSize = 50;
const maxOffset = 10_000;
const resource = z.object({
  path: diskPath, type: z.enum(["file", "dir"]), name: z.string().min(1).max(255),
  resource_id: diskResourceId.nullish(), modified: z.iso.datetime({ offset: true }).nullish(),
}).transform((data) => ({
  path: data.path, type: data.type, name: data.name, resourceId: data.resource_id ?? null, modified: data.modified ?? null,
}));
const listing = z.object({
  path: diskPath, type: z.literal("dir"), _embedded: z.object({
    items: z.array(resource).max(pageSize), total: z.number().int().nonnegative(),
  }),
});
export type DiskResource = z.output<typeof resource>;

export async function readDiskJson<T>(response: Response, schema: z.ZodType<T>, limit = 256_000): Promise<T> {
  const reader = response.body?.getReader();
  try {
    if (!reader) throw new Error();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > limit) throw new Error();
      chunks.push(part.value);
    }
    return schema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  } catch {
    void reader?.cancel().catch(() => {});
    throw new DiskError("provider_unavailable");
  }
}

export class YandexDiskClient {
  constructor(private readonly accessToken: string) {}

  private async request(method: "GET" | "PUT", path: string, query?: Record<string, string>) {
    const url = new URL(endpoint);
    url.search = new URLSearchParams({ ...query, path: requireDiskPath(path) }).toString();
    try {
      return await fetch(url, {
        method, headers: { Authorization: `OAuth ${this.accessToken}` }, signal: AbortSignal.timeout(5000),
        cache: "no-store", redirect: "error",
      });
    } catch {
      throw new DiskError("provider_unavailable");
    }
  }

  private requireSuccess(response: Response) {
    if (response.ok) return;
    void response.body?.cancel().catch(() => {});
    if ([401, 403].includes(response.status)) throw new DiskError("unauthorized");
    if (response.status === 404) throw new DiskError("not_found");
    throw new DiskError("provider_unavailable");
  }

  async metadata(path: string) {
    const response = await this.request("GET", path, { fields: "path,type,name,resource_id,modified" });
    this.requireSuccess(response);
    const entry = await readDiskJson(response, resource);
    if (entry.path !== path) throw new DiskError("provider_unavailable");
    return entry;
  }

  async list(path: string, offset = 0) {
    if (!Number.isInteger(offset) || offset < 0 || offset > maxOffset) throw new DiskError("invalid_input");
    const response = await this.request("GET", path, {
      offset: String(offset), limit: String(pageSize), sort: "name",
      fields: "path,type,_embedded.total,_embedded.items.path,_embedded.items.type,_embedded.items.name,_embedded.items.resource_id,_embedded.items.modified",
    });
    this.requireSuccess(response);
    const { path: returnedPath, _embedded: { items, total } } = await readDiskJson(response, listing);
    if (returnedPath !== path || items.some((item) => item.path !== diskChild(path, item.name))) throw new DiskError("provider_unavailable");
    const next = offset + items.length;
    return { items, nextOffset: items.length && next < total && next <= maxOffset ? next : null };
  }

  async createFolder(path: string) {
    const result = await this.request("PUT", path);
    if (result.status === 409) {
      void result.body?.cancel().catch(() => {});
      const entry = await this.metadata(path);
      if (entry.type !== "dir") throw new DiskError("path_conflict");
      return;
    }
    this.requireSuccess(result);
    void result.body?.cancel().catch(() => {});
  }

  getOpenUrl(path: string) {
    const segments = requireDiskPath(path).slice(diskRoot.length).split("/").filter(Boolean);
    return ["https://disk.yandex.ru/client/disk", ...segments.map(encodeURIComponent)].join("/");
  }

  async createTenderFolderStructure(registryNumber: string, lotNumber: string, base = diskRoot) {
    const dossier = diskChild(base, "Корпоративное досье");
    const templates = diskChild(base, "Шаблоны");
    const tenders = diskChild(base, "Тендеры");
    const notice = diskChild(tenders, registryNumber);
    const lot = diskChild(notice, lotNumber);
    const sections = { source: "Исходные", preparation: "Подготовка", ready: "Готово к подаче", contract: "Контракт" };
    for (const folder of [dossier, templates, tenders, notice, lot]) await this.createFolder(folder);
    const links: Record<keyof typeof sections, string> = { source: "", preparation: "", ready: "", contract: "" };
    for (const key of Object.keys(sections) as (keyof typeof sections)[]) {
      const path = diskChild(lot, sections[key]);
      await this.createFolder(path);
      links[key] = this.getOpenUrl(path);
    }
    return { dossier: this.getOpenUrl(dossier), templates: this.getOpenUrl(templates), lot: this.getOpenUrl(lot), ...links };
  }
}

export type TenderFolderLinks = Awaited<ReturnType<YandexDiskClient["createTenderFolderStructure"]>>;
