import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  archiveTask, createTask, finishTask, getSessionActiveTask, getTask, listTasks,
  pauseTask, setSessionActiveTask, startTask, updateTaskStatus, type TaskStatus,
} from "../../src/task/index.js";

describe("task store", () => {
  let root: string;
  const input = { title: "Read task", description: "Load docs", slug: "read-task", assignee: "tester" };

  beforeEach(() => {
    root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "trellis-task-")));
    fs.mkdirSync(path.join(root, ".trellis"));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("creates canonical records, links parents and exposes document status and optional content", () => {
    const parent = createTask(root, { ...input, slug: "parent" });
    const created = createTask(root, { ...input, parent: "parent", workflow: "native", package: "core", priority: "P1" });
    expect(created.dirName).toMatch(/^\d{2}-\d{2}-read-task$/u);
    expect(created.record).toMatchObject({
      id: "read-task", parent: parent.dirName, package: "core", workflow: "native", priority: "P1", status: "planning",
    });
    expect(getTask(root, parent.dirName)?.record.children).toEqual([created.dirName]);
    expect(getTask(root, created.dirName)?.docs["prd.md"]).toEqual({
      path: path.join(created.taskDir, "prd.md"), exists: true,
    });
    const docs = getTask(root, "read-task", { includeDocs: true })?.docs;
    expect(docs?.["prd.md"].content).toContain("## Goal\n\nLoad docs");
    expect(docs?.["implement.jsonl"]).toMatchObject({ exists: true, content: "" });
    expect(docs?.["check.jsonl"]).toMatchObject({ exists: true, content: "" });
    expect(docs?.["design.md"].exists).toBe(false);
    expect(docs?.["implement.md"].exists).toBe(false);
    expect(() => createTask(root, input)).toThrow(/already exists/u);
  });

  it("updates old records in place and preserves unknown fields and unrelated session state", () => {
    const task = createTask(root, input);
    const taskFile = path.join(task.taskDir, "task.json");
    fs.writeFileSync(taskFile, JSON.stringify({
      id: "read-task", title: input.title, description: input.description, custom: { value: 17 },
    }));
    const sessionDir = path.join(root, ".trellis", ".runtime", "sessions");
    fs.mkdirSync(sessionDir, { recursive: true });
    const sessionFile = path.join(sessionDir, "agent-a.json");
    fs.writeFileSync(sessionFile, '{"platform":"codex","session_id":"abc"}');
    expect(updateTaskStatus(root, "read-task", "in_progress", { contextId: "agent-a" }).status).toBe("in_progress");
    expect(JSON.parse(fs.readFileSync(taskFile, "utf8"))).toEqual({
      id: "read-task", title: input.title, description: input.description, custom: { value: 17 },
      status: "in_progress", completedAt: null, updatedAt: expect.stringMatching(/^\d{4}-/u),
    });
    expect(getSessionActiveTask(root, "agent-a")).toBe(task.relativePath);
    expect(JSON.parse(fs.readFileSync(sessionFile, "utf8"))).toMatchObject({ platform: "codex", session_id: "abc" });
    updateTaskStatus(root, "read-task", "review", { contextId: "agent-b", setActive: false });
    expect(fs.existsSync(path.join(sessionDir, "agent-b.json"))).toBe(false);
    setSessionActiveTask(root, "agent-a", null);
    expect(getSessionActiveTask(root, "agent-a")).toBeNull();
  });

  it("starts only planning tasks, preserves review, and clears only matching pointers", () => {
    const task = createTask(root, input);
    const file = path.join(task.taskDir, "task.json");
    expect(startTask(root, task.slug, { contextId: "agent-a" }).status).toBe("in_progress");
    expect(getSessionActiveTask(root, "agent-a")).toBe(task.relativePath);

    const startedRaw = fs.readFileSync(file, "utf8");
    expect(startTask(root, task.slug).status).toBe("in_progress");
    expect(fs.readFileSync(file, "utf8")).toBe(startedRaw);

    expect(updateTaskStatus(root, task.slug, "review", { contextId: "agent-a" }).status).toBe("review");
    const reviewRaw = fs.readFileSync(file, "utf8");
    expect(startTask(root, task.slug).status).toBe("review");
    expect(fs.readFileSync(file, "utf8")).toBe(reviewRaw);

    expect(finishTask(root, task.slug, { contextId: "agent-a" }).status).toBe("review");
    expect(getSessionActiveTask(root, "agent-a")).toBeNull();
    expect(fs.readFileSync(file, "utf8")).toBe(reviewRaw);

    expect(startTask(root, task.slug, { contextId: "agent-b" }).status).toBe("review");
    expect(getSessionActiveTask(root, "agent-b")).toBe(task.relativePath);
    expect(pauseTask(root, task.slug, { contextId: "agent-b" }).status).toBe("review");
    expect(getSessionActiveTask(root, "agent-b")).toBeNull();
    expect(fs.readFileSync(file, "utf8")).toBe(reviewRaw);

    const other = createTask(root, { ...input, slug: "other-lifecycle" });
    setSessionActiveTask(root, "agent-b", other.relativePath);
    expect(finishTask(root, task.slug, { contextId: "agent-b" }).status).toBe("review");
    expect(getSessionActiveTask(root, "agent-b")).toBe(other.relativePath);
    const sessionsDir = path.join(root, ".trellis", ".runtime", "sessions");
    const before = fs.readdirSync(sessionsDir).sort();
    expect(pauseTask(root, task.slug).status).toBe("review");
    expect(fs.readdirSync(sessionsDir).sort()).toEqual(before);
    expect(getSessionActiveTask(root, "agent-missing")).toBeNull();
  });

  it("honors clearActive and setActive false without writing unintended pointers", () => {
    const task = createTask(root, input);
    startTask(root, task.slug, { contextId: "agent-a" });
    const cleared = updateTaskStatus(root, task.slug, "review", {
      contextId: "agent-a",
      clearActive: true,
    });
    expect(cleared.status).toBe("review");
    expect(getSessionActiveTask(root, "agent-a")).toBeNull();

    setSessionActiveTask(root, "agent-a", task.relativePath);
    updateTaskStatus(root, task.slug, "in_progress", {
      contextId: "agent-b",
      setActive: false,
    });
    const sessionsDir = path.join(root, ".trellis", ".runtime", "sessions");
    expect(fs.existsSync(path.join(sessionsDir, "agent-b.json"))).toBe(false);
    expect(getSessionActiveTask(root, "agent-a")).toBe(task.relativePath);

    updateTaskStatus(root, task.slug, "review", {
      contextId: "agent-a",
      setActive: false,
      clearActive: true,
    });
    expect(getSessionActiveTask(root, "agent-a")).toBeNull();
  });

  it("archives tasks, clears only matching sessions, and blocks all archived slug collisions", () => {
    const task = createTask(root, input);
    const other = createTask(root, { ...input, slug: "other-task" });
    setSessionActiveTask(root, "agent-a", task.relativePath);
    setSessionActiveTask(root, "agent-b", other.dirName);
    const archived = archiveTask(root, task.slug);
    expect(archived.status).toBe("completed");
    expect(archived.relativePath).toMatch(/\.trellis\/tasks\/archive\/\d{4}-\d{2}\/\d{2}-\d{2}-read-task$/u);
    expect(archived.record.completedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
    expect(fs.existsSync(task.taskDir)).toBe(false);
    expect(getTask(root, task.dirName)?.archived).toBe(true);
    expect(getSessionActiveTask(root, "agent-a")).toBeNull();
    expect(getSessionActiveTask(root, "agent-b")).toBe(other.relativePath);
    expect(listTasks(root).map(entry => entry.slug)).toEqual(["other-task"]);
    expect(listTasks(root, { includeArchived: true, status: "completed" }).map(entry => entry.slug)).toEqual(["read-task"]);
    expect(() => createTask(root, input)).toThrow(/already exists/u);
  });

  it("skips corrupt session files while archiving and clears only valid matching pointers", () => {
    const task = createTask(root, input);
    const other = createTask(root, { ...input, slug: "other-session" });
    setSessionActiveTask(root, "tester", task.relativePath);
    setSessionActiveTask(root, "other", other.relativePath);
    const sessionsDir = path.join(root, ".trellis", ".runtime", "sessions");
    const corrupt: Record<string, string> = {
      "array.json": "[]",
      "broken.json": "{not json",
      "null.json": "null",
      "number.json": "7",
      "string.json": '"value"',
    };
    for (const [name, content] of Object.entries(corrupt)) {
      fs.writeFileSync(path.join(sessionsDir, name), content);
    }
    const archived = archiveTask(root, task.slug);
    expect(archived).toMatchObject({ archived: true, status: "completed" });
    expect(getSessionActiveTask(root, "tester")).toBeNull();
    expect(getSessionActiveTask(root, "other")).toBe(other.relativePath);
    for (const [name, content] of Object.entries(corrupt)) {
      expect(fs.readFileSync(path.join(sessionsDir, name), "utf8")).toBe(content);
    }
  });

  it("preflights required fields and archive collisions before moving or clearing sessions", () => {
    const task = createTask(root, input);
    setSessionActiveTask(root, "agent-a", task.slug);
    const record = path.join(task.taskDir, "task.json");
    fs.writeFileSync(record, JSON.stringify({ ...task.record, description: "" }));
    expect(() => archiveTask(root, task.slug)).toThrow(/description is required/u);
    fs.writeFileSync(record, JSON.stringify(task.record));
    const now = new Date();
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    fs.mkdirSync(path.join(root, ".trellis", "tasks", "archive", month, task.dirName), { recursive: true });
    expect(() => archiveTask(root, task.slug)).toThrow(/destination already exists/u);
    expect(getSessionActiveTask(root, "agent-a")).toBe(task.relativePath);
    expect(getTask(root, task.slug)?.status).toBe("planning");
  });

  it("rolls back status and removes temporary files when the session rename fails", () => {
    const task = createTask(root, input);
    const target = path.join(task.taskDir, "task.json");
    const original = fs.readFileSync(target, "utf8");
    const rename = fs.renameSync;
    const commits: string[] = [];
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      const source = String(from);
      const destination = String(to);
      expect(path.dirname(source)).toBe(path.dirname(destination));
      commits.push(path.basename(destination));
      if (destination.endsWith("agent-a.json")) throw new Error("simulated rename failure");
      rename(from, to);
    });
    expect(() => updateTaskStatus(root, task.slug, "review", { contextId: "agent-a" })).toThrow(/simulated/u);
    expect(commits).toEqual(["task.json", "agent-a.json", "task.json"]);
    expect(fs.readFileSync(target, "utf8")).toBe(original);
    expect(fs.readdirSync(path.join(root, ".trellis", ".runtime", "sessions"))).toEqual([]);
    expect(fs.readdirSync(task.taskDir).some(name => name.endsWith(".tmp"))).toBe(false);
  });

  it("rejects unsafe identifiers and symlinked task or runtime paths", () => {
    const task = createTask(root, input);
    for (const ref of ["..", "../read-task", "..\\read-task", task.taskDir, "read\0task"]) {
      expect(() => getTask(root, ref)).toThrow(/invalid task reference/iu);
      expect(() => createTask(root, { ...input, slug: ref })).toThrow(/invalid task slug/iu);
    }
    for (const contextId of ["..", "a/b", "a\\b", "C:stream", "NUL", "a.", "a\0b"]) {
      expect(() => getSessionActiveTask(root, contextId)).toThrow(/invalid context ID/iu);
      expect(() => updateTaskStatus(root, task.slug, "review", { contextId })).toThrow(/invalid context ID/iu);
    }
    expect(() => createTask(root, { ...input, slug: "blank", title: " " })).toThrow(/title is required/u);
    expect(() => updateTaskStatus(root, task.slug, "unknown" as TaskStatus)).toThrow(/invalid task status/iu);
    fs.symlinkSync(task.taskDir, path.join(root, ".trellis", "tasks", "01-01-link"), "junction");
    expect(() => getTask(root, "link")).toThrow(/symbolic link/iu);
    fs.rmSync(path.join(root, ".trellis", ".runtime"), { recursive: true, force: true });
    fs.symlinkSync(task.taskDir, path.join(root, ".trellis", ".runtime"), "junction");
    expect(() => setSessionActiveTask(root, "agent-a", task.slug)).toThrow(/symbolic link/iu);
    expect(getTask(root, task.slug)?.status).toBe("planning");
  });
});
