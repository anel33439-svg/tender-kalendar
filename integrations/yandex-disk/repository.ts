import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type * as schema from "../../db/schema";
import { auditLog, organizations, yandexDiskConnections } from "../../db/schema";
import { decryptSecret, encryptSecret } from "../../lib/encryption";
import { YandexDiskClient } from "./client";
import { exchangeDiskCode, refreshDiskToken, revokeDiskToken } from "./oauth";
import { diskParent, diskScopes, DiskError, requireDiskPath, type DiskSettings } from "./types";

type ConnectionRow = typeof yandexDiskConnections.$inferSelect;
type DiskTransaction<Driver extends PgQueryResultHKT> = Pick<PgDatabase<Driver, typeof schema>, "select" | "insert" | "update" | "delete">;

export function createDiskRepository<Driver extends PgQueryResultHKT>(
  actor: { userId: string; organizationId: string },
  settings: DiskSettings | null,
  transact: <Result>(operation: (tx: DiskTransaction<Driver>) => Promise<Result>) => Promise<Result>,
) {
  const filter = eq(yandexDiskConnections.organizationId, actor.organizationId);
  const context = (id: string, kind: "access" | "refresh") => `yandex-disk:${actor.organizationId}:${id}:${kind}`;

  function configured() {
    if (!settings) throw new DiskError("unconfigured");
    return settings;
  }

  async function lockConnection(tx: DiskTransaction<Driver>) {
    // Serialize operations even while there is no connection row yet.
    await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, actor.organizationId)).for("no key update");
    return (await tx.select().from(yandexDiskConnections).where(filter))[0];
  }

  function encryptedTokens(id: string, tokens: { accessToken: string; refreshToken: string; expiresIn: number }, now: Date) {
    const { key } = configured();
    return {
      expiresAt: new Date(now.getTime() + tokens.expiresIn * 1000),
      accessCiphertext: encryptSecret(key, tokens.accessToken, context(id, "access")),
      refreshCiphertext: encryptSecret(key, tokens.refreshToken, context(id, "refresh")),
    };
  }

  function openToken(row: ConnectionRow, kind: "access" | "refresh") {
    return decryptSecret(configured().key, kind === "access" ? row.accessCiphertext : row.refreshCiphertext, context(row.id, kind));
  }

  function status() {
    return transact(async (tx) => {
      const [row] = await tx.select({
        disconnectPending: yandexDiskConnections.disconnectPending, basePath: yandexDiskConnections.basePath,
        createdAt: yandexDiskConnections.createdAt, refreshedAt: yandexDiskConnections.refreshedAt,
      }).from(yandexDiskConnections).where(filter);
      return row ?? null;
    });
  }

  // Commit blocked credentials first so a failed revoke cannot roll back the retry token.
  async function rejectGrant(id: string): Promise<never> {
    await disconnect(id);
    throw new DiskError("permission_mismatch");
  }

  async function connect(code: string, consent: { verifier: string; deviceId: string }, now = new Date()) {
    const rejectedId = await transact(async (tx) => {
      const config = configured();
      if (await lockConnection(tx)) throw new DiskError("already_connected");
      const tokens = await exchangeDiskCode(config, code, consent);
      const id = randomUUID();
      await tx.insert(yandexDiskConnections).values({
        id, ...encryptedTokens(id, tokens, now), organizationId: actor.organizationId,
        deviceId: consent.deviceId, scopes: [...diskScopes], createdAt: now, disconnectPending: tokens.scopeMismatch,
      });
      if (tokens.scopeMismatch) return id;
      await tx.insert(auditLog).values({ ...actor, action: "disk.connect", objectType: "disk_connection", objectId: id });
    });
    if (rejectedId) await rejectGrant(rejectedId);
  }

  async function disconnect(expectedId?: string) {
    const complete = await transact(async (tx) => {
      const row = await lockConnection(tx);
      if (!row || (expectedId && row.id !== expectedId)) return true;
      const config = configured();
      try {
        await revokeDiskToken(config, openToken(row, "access"));
      } catch {
        await tx.update(yandexDiskConnections).set({ disconnectPending: true }).where(filter);
        return false;
      }
      await tx.delete(yandexDiskConnections).where(filter);
      await tx.insert(auditLog).values({ ...actor, action: "disk.disconnect", objectType: "disk_connection", objectId: row.id });
      return true;
    });
    if (!complete) throw new DiskError("revoke_pending");
  }

  async function access(now: Date) {
    const result = await transact((tx) => acquire(tx, now));
    return typeof result === "string" ? rejectGrant(result) : result;
  }

  async function acquire(tx: DiskTransaction<Driver>, now: Date) {
    const row = await lockConnection(tx);
    if (!row) throw new DiskError("not_connected");
    if (row.disconnectPending) throw new DiskError("revoke_pending");
    const config = configured();
    if (row.expiresAt.getTime() > now.getTime() + 30_000) {
      return { client: new YandexDiskClient(openToken(row, "access")), row };
    }
    const tokens = await refreshDiskToken(config, openToken(row, "refresh"));
    await tx.update(yandexDiskConnections).set({
      ...encryptedTokens(row.id, tokens, now), refreshedAt: now, disconnectPending: tokens.scopeMismatch,
    }).where(filter);
    if (tokens.scopeMismatch) return row.id;
    return { client: new YandexDiskClient(tokens.accessToken), row };
  }

  async function list(path: string, offset = 0, now = new Date()) {
    const safePath = requireDiskPath(path);
    const { client } = await access(now);
    return client.list(safePath, offset);
  }

  async function setBasePath(path: string, now = new Date()) {
    const safePath = requireDiskPath(path);
    const { client, row } = await access(now);
    const result = await client.metadata(safePath);
    if (result.type !== "dir") throw new DiskError("invalid_input");
    await transact(async (tx) => {
      const current = await lockConnection(tx);
      if (!current || current.id !== row.id || current.disconnectPending) throw new DiskError("not_connected");
      await tx.update(yandexDiskConnections).set({ basePath: safePath }).where(filter);
      await tx.insert(auditLog).values({ ...actor, action: "disk.base_update", objectType: "disk_connection", objectId: row.id });
    });
  }

  async function reference(path: string, now = new Date()) {
    const safePath = requireDiskPath(path);
    const { client } = await access(now);
    const entry = await client.metadata(safePath);
    if (entry.type !== "file") throw new DiskError("invalid_input");
    return {
      diskReference: { path: entry.path, resourceId: entry.resourceId },
      externalUrl: client.getOpenUrl(diskParent(entry.path)),
      version: entry.modified,
    };
  }

  async function createTenderFolderStructure(registryNumber: string, lotNumber: string, now = new Date()) {
    const { client, row } = await access(now);
    if (!row.basePath) throw new DiskError("invalid_input");
    return client.createTenderFolderStructure(registryNumber, lotNumber, row.basePath);
  }

  return { status, connect, disconnect: () => disconnect(), list, setBasePath, reference, createTenderFolderStructure };
}
