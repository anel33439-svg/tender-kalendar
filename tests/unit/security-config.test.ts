import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, expect, it, vi } from "vitest";
import nextConfig from "../../next.config";

const require = createRequire(import.meta.url);
const { logRequests } = require("next/dist/server/dev/log-requests.js");
afterEach(() => vi.restoreAllMocks());

it.each([
  "/api/auth/callback/yandex",
  "/api/integrations/yandex/callback",
])("does not write OAuth callback parameters to the installed Next request logger: %s", path => {
  const output = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  for (const suffix of ["", "/"]) {
    logRequests({ method: "GET", url: path + suffix + "?code=synthetic-code&state=synthetic-state" },
      { statusCode: 302 }, nextConfig.logging, 0n, 1000000n);
  }
  expect(output).not.toHaveBeenCalled();
});

it("keeps ordinary request logging enabled", () => {
  const output = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  logRequests({ method: "GET", url: "/api/health" }, { statusCode: 200 }, nextConfig.logging, 0n, 1000000n);
  expect(output).toHaveBeenCalled();
});

it("requires explicit independent Docker database passwords and retains loopback bindings", () => {
  const compose = readFileSync(new URL("../../docker-compose.yml", import.meta.url), "utf8");
  const passwords = [...compose.matchAll(/^\s+POSTGRES_PASSWORD:\s*(.+)$/gm)].map(match => match[1]);
  expect(passwords).toHaveLength(2);
  expect(passwords[0]).toMatch(/^\$\{POSTGRES_PASSWORD:\?[^}]+\}$/);
  expect(passwords[1]).toMatch(/^\$\{POSTGRES_TEST_PASSWORD:\?[^}]+\}$/);
  expect(compose).toContain('"127.0.0.1:5432:5432"');
  expect(compose).toContain('"127.0.0.1:5433:5432"');
  const example = readFileSync(new URL("../../.env.example", import.meta.url), "utf8");
  expect(example).toMatch(/^POSTGRES_PASSWORD=$/m);
  expect(example).toMatch(/^POSTGRES_TEST_PASSWORD=$/m);
});
