import { z } from "zod";

export const diskScopes = ["cloud_api:disk.read", "cloud_api:disk.write"] as const;
export const diskRoot = "disk:/";
const forbidden = /[\\\p{Cc}]/u;
const validSegment = (segment: string) => segment.length > 0 && segment.length <= 255 &&
  segment !== "." && segment !== ".." && !forbidden.test(segment);

export const diskPath = z.string().max(1024).refine((path) =>
  path === diskRoot || (path.startsWith(diskRoot) && path.slice(diskRoot.length).split("/").every(validSegment)));
export const diskResourceId = z.string().min(1).max(255).refine((value) => !forbidden.test(value));
export const diskReference = z.object({ path: diskPath, resourceId: diskResourceId.nullable() });

export const diskErrorCodes = [
  "invalid_input", "unconfigured", "consent_invalid", "permission_mismatch", "not_connected", "already_connected",
  "unauthorized", "not_found", "path_conflict", "provider_unavailable", "revoke_pending",
] as const;
export class DiskError extends Error {
  constructor(readonly code: (typeof diskErrorCodes)[number]) {
    super("Unable to complete the Disk operation");
    this.name = "DiskError";
  }
}

export interface DiskSettings {
  appUrl: string;
  clientId: string;
  clientSecret: string;
  key: string;
}

export function requireDiskPath(path: string) {
  const result = diskPath.safeParse(path);
  if (!result.success) throw new DiskError("invalid_input");
  return result.data;
}

export function diskChild(parent: string, name: string) {
  if (!validSegment(name) || name.includes("/")) throw new DiskError("invalid_input");
  return requireDiskPath(`${parent}${parent === diskRoot ? "" : "/"}${name}`);
}

export function diskParent(path: string) {
  return requireDiskPath(path).slice(0, Math.max(diskRoot.length, path.lastIndexOf("/")));
}
