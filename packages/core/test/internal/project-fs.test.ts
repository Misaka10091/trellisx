import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { withDirectoryLock } from "../../src/internal/project-fs.js";

describe("withDirectoryLock", () => {
  let root: string;
  let lockRoot: string;

  beforeEach(() => {
    root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "trellis-lock-")));
    lockRoot = path.join(root, ".trellis", ".runtime", "locks");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  function taskLock(): string {
    return path.join(lockRoot, "tasks.lock");
  }

  function ownerFile(): string {
    return path.join(taskLock(), "owner.json");
  }

  it("writes owner metadata, runs the operation, and releases owner.json and the lock directory", () => {
    let observed: { pid?: number; createdAt?: string } | undefined;
    expect(withDirectoryLock(lockRoot, "tasks", () => {
      observed = JSON.parse(fs.readFileSync(ownerFile(), "utf8")) as { pid?: number; createdAt?: string };
      expect(fs.existsSync(taskLock())).toBe(true);
      return 42;
    })).toBe(42);
    expect(observed?.pid).toBe(process.pid);
    expect(Date.parse(observed?.createdAt ?? "")).not.toBeNaN();
    expect(fs.existsSync(taskLock())).toBe(false);
    expect(fs.existsSync(ownerFile())).toBe(false);
  });

  it("releases the lock when the operation throws", () => {
    expect(() => withDirectoryLock(lockRoot, "tasks", () => {
      throw new Error("operation failed");
    })).toThrow(/operation failed/u);
    expect(fs.existsSync(taskLock())).toBe(false);
  });

  it("recovers a stale lock whose recorded pid is dead", async () => {
    const child = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
    await new Promise<void>((resolve, reject) => {
      child.on("error", reject);
      child.on("exit", () => resolve());
    });
    const deadPid = child.pid;
    expect(deadPid).toBeGreaterThan(0);
    fs.mkdirSync(taskLock(), { recursive: true });
    fs.writeFileSync(ownerFile(), JSON.stringify({
      pid: deadPid,
      createdAt: new Date().toISOString(),
    }));
    expect(withDirectoryLock(lockRoot, "tasks", () => "recovered")).toBe("recovered");
    expect(fs.existsSync(taskLock())).toBe(false);
  });

  it("recovers an expired lock even when its recorded pid is alive", () => {
    fs.mkdirSync(taskLock(), { recursive: true });
    fs.writeFileSync(ownerFile(), JSON.stringify({
      pid: process.pid,
      createdAt: new Date(Date.now() - 60_000).toISOString(),
    }));
    expect(withDirectoryLock(lockRoot, "tasks", () => "recovered")).toBe("recovered");
    expect(fs.existsSync(taskLock())).toBe(false);
  });

  it("recovers an old lock with malformed owner metadata using its directory mtime", () => {
    fs.mkdirSync(taskLock(), { recursive: true });
    fs.writeFileSync(ownerFile(), "{broken");
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(taskLock(), old, old);
    expect(withDirectoryLock(lockRoot, "tasks", () => "recovered")).toBe("recovered");
    expect(fs.existsSync(taskLock())).toBe(false);
  });

  it("times out on a fresh live lock without deleting it", () => {
    fs.mkdirSync(taskLock(), { recursive: true });
    const owner = JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() });
    fs.writeFileSync(ownerFile(), owner);
    expect(() => withDirectoryLock(lockRoot, "tasks", () => "never", {
      timeoutMs: 60,
      staleMs: 30_000,
    })).toThrow(/Timed out waiting for Trellis write lock/u);
    expect(fs.existsSync(taskLock())).toBe(true);
    expect(fs.readFileSync(ownerFile(), "utf8")).toBe(owner);
  });

  it("does not delete a lock whose owner changes between stale detection and cleanup", () => {
    fs.mkdirSync(taskLock(), { recursive: true });
    const staleOwner = JSON.stringify({
      pid: process.pid,
      createdAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const replacementOwner = JSON.stringify({
      pid: process.pid,
      createdAt: new Date().toISOString(),
    });
    fs.writeFileSync(ownerFile(), staleOwner);
    let ownerReads = 0;
    const readFileSync = fs.readFileSync;
    vi.spyOn(fs, "readFileSync").mockImplementation((file, ...args) => {
      if (String(file) === ownerFile()) {
        ownerReads += 1;
        if (ownerReads === 2) fs.writeFileSync(ownerFile(), replacementOwner);
      }
      return readFileSync(file, ...args);
    });
    expect(() => withDirectoryLock(lockRoot, "tasks", () => "unexpected", {
      timeoutMs: 80,
      staleMs: 30_000,
    })).toThrow(/Timed out waiting for Trellis write lock/u);
    expect(ownerReads).toBeGreaterThanOrEqual(2);
    expect(fs.existsSync(taskLock())).toBe(true);
    expect(fs.readFileSync(ownerFile(), "utf8")).toBe(replacementOwner);
  });

  it("retries with backoff until another process releases a live lock", async () => {
    fs.mkdirSync(taskLock(), { recursive: true });
    fs.writeFileSync(ownerFile(), JSON.stringify({
      pid: process.pid,
      createdAt: new Date().toISOString(),
    }));
    const script = "const fs=require('node:fs'); setTimeout(()=>fs.rmSync(process.argv[1],{recursive:true,force:true}), 180);";
    const child = spawn(process.execPath, ["-e", script, taskLock()], { stdio: "ignore" });
    const done = new Promise<void>((resolve, reject) => {
      child.on("error", reject);
      child.on("exit", code => code === 0 ? resolve() : reject(new Error(`child exited ${code}`)));
    });
    expect(withDirectoryLock(lockRoot, "tasks", () => "waited", {
      timeoutMs: 2_000,
      staleMs: 30_000,
    })).toBe("waited");
    await done;
    expect(fs.existsSync(taskLock())).toBe(false);
  });
});
