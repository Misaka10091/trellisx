import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

export function lstatIfPresent(file: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
}

export function isWithin(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function assertSafeSegment(value: string, kind: string): void {
  if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/u.test(value) || value.endsWith(".") ||
      /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/iu.test(value)) {
    throw new Error(`Invalid ${kind}: ${JSON.stringify(value)}`);
  }
}

/** Resolve a managed path and refuse symlinks at every existing component. */
export function managedPath(root: string, ...segments: string[]): string {
  const target = path.resolve(root, ...segments);
  if (!isWithin(root, target)) throw new Error(`Path escapes ${root}: ${target}`);
  let cursor = root;
  for (const segment of path.relative(root, target).split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, segment);
    const stat = lstatIfPresent(cursor);
    if (stat?.isSymbolicLink()) throw new Error(`Symbolic link is not allowed: ${cursor}`);
    if (!stat) break;
  }
  return target;
}

export function readOptionalText(file: string): string | null {
  if (!lstatIfPresent(file)?.isFile()) return null;
  return fs.readFileSync(file, "utf8").replace(/^\uFEFF/u, "");
}

export function directoryEntries(dir: string): fs.Dirent[] {
  if (!lstatIfPresent(dir)?.isDirectory()) return [];
  return fs.readdirSync(dir, { withFileTypes: true });
}

export function writeTextAtomic(file: string, content: string): void {
  const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);
  const handle = fs.openSync(temporary, "wx", lstatIfPresent(file)?.mode);
  try {
    try {
      fs.writeFileSync(handle, content, "utf8");
    } finally {
      fs.closeSync(handle);
    }
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

export interface DirectoryLockOptions {
  timeoutMs?: number;
  staleMs?: number;
}

export const DEFAULT_LOCK_TIMEOUT_MS = 3_000;
export const DEFAULT_LOCK_STALE_MS = 30_000;
const LOCK_RETRY_START_MS = 10;
const LOCK_RETRY_MAX_MS = 100;
const LOCK_OWNER_FILE = "owner.json";
const LOCK_SLEEP = new Int32Array(new SharedArrayBuffer(4));

interface LockOwnerInfo {
  raw: string;
  pid?: number;
  createdAtMs?: number;
}

type StaleLockCheck =
  | { stale: true; ownerRaw: string | null }
  | { stale: false };

function readLockOwner(lockPath: string): LockOwnerInfo | null {
  const file = path.join(lockPath, LOCK_OWNER_FILE);
  try {
    const raw = fs.readFileSync(file, "utf8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { raw };
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { raw };
    }
    const record = parsed as Record<string, unknown>;
    const pid = typeof record.pid === "number" && Number.isInteger(record.pid) && record.pid > 0
      ? record.pid
      : undefined;
    let createdAtMs: number | undefined;
    if (typeof record.createdAt === "number" && Number.isFinite(record.createdAt)) {
      createdAtMs = record.createdAt;
    } else if (typeof record.createdAt === "string") {
      const parsedTime = Date.parse(record.createdAt);
      if (Number.isFinite(parsedTime)) createdAtMs = parsedTime;
    }
    return {
      raw,
      ...(pid === undefined ? {} : { pid }),
      ...(createdAtMs === undefined ? {} : { createdAtMs }),
    };
  } catch {
    return null;
  }
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function lockIsStale(lockPath: string, staleMs: number, now: number): StaleLockCheck {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(lockPath);
  } catch (error) {
    if (isMissing(error)) return { stale: false };
    throw error;
  }
  const owner = readLockOwner(lockPath);
  const ownerRaw = owner?.raw ?? null;
  if (owner?.pid !== undefined && !processIsAlive(owner.pid)) {
    return { stale: true, ownerRaw };
  }
  const createdAt = owner?.createdAtMs ?? stat.mtimeMs;
  return now - createdAt > staleMs
    ? { stale: true, ownerRaw }
    : { stale: false };
}

function removeStaleLock(lockPath: string, expectedOwnerRaw: string | null): boolean {
  const ownerFile = path.join(lockPath, LOCK_OWNER_FILE);
  let currentRaw: string | null = null;
  try {
    currentRaw = fs.readFileSync(ownerFile, "utf8");
  } catch {
    currentRaw = null;
  }
  if (currentRaw !== expectedOwnerRaw) return false;
  const tombstone = `${lockPath}.stale-${process.pid}-${randomUUID()}`;
  try {
    fs.renameSync(lockPath, tombstone);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "EPERM" || code === "EACCES" || code === "EBUSY") {
      return false;
    }
    throw error;
  }
  fs.rmSync(tombstone, { recursive: true, force: true });
  return true;
}

function releaseDirectoryLock(lockPath: string): void {
  fs.rmSync(path.join(lockPath, LOCK_OWNER_FILE), { force: true });
  try {
    fs.rmdirSync(lockPath);
  } catch (error) {
    if (!isMissing(error)) fs.rmSync(lockPath, { recursive: true, force: true });
  }
}

/**
 * Serialize cooperating read-modify-write operations on a store.
 *
 * The lock directory lives under the caller's runtime lock root, carries an
 * owner.json with pid/createdAt, retries with bounded backoff, and reclaims
 * stale locks left by crashed processes or expired TTLs.
 */
export function withDirectoryLock<T>(
  lockRoot: string,
  lockName: string,
  operation: () => T,
  options: DirectoryLockOptions = {},
): T {
  assertSafeSegment(lockName, "lock name");
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
  const staleMs = options.staleMs ?? DEFAULT_LOCK_STALE_MS;
  const lockPath = path.join(lockRoot, `${lockName}.lock`);
  fs.mkdirSync(lockRoot, { recursive: true });
  const deadline = Date.now() + Math.max(0, timeoutMs);
  let delay = LOCK_RETRY_START_MS;
  for (;;) {
    try {
      fs.mkdirSync(lockPath);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const now = Date.now();
      const staleCheck = lockIsStale(lockPath, staleMs, now);
      if (staleCheck.stale && removeStaleLock(lockPath, staleCheck.ownerRaw)) {
        continue;
      }
      if (now >= deadline) {
        throw new Error(`Timed out waiting for Trellis write lock: ${lockPath}`);
      }
      const waitMs = Math.min(delay, Math.max(0, deadline - now));
      if (waitMs > 0) Atomics.wait(LOCK_SLEEP, 0, 0, waitMs);
      delay = Math.min(delay * 2, LOCK_RETRY_MAX_MS);
    }
  }
  try {
    fs.writeFileSync(
      path.join(lockPath, LOCK_OWNER_FILE),
      JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }),
      { encoding: "utf8", flag: "wx" },
    );
  } catch (error) {
    fs.rmSync(lockPath, { recursive: true, force: true });
    throw error;
  }
  try {
    return operation();
  } finally {
    releaseDirectoryLock(lockPath);
  }
}
