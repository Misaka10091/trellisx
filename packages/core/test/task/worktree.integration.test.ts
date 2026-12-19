import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  archiveTask, createTask, getSessionActiveTask, getTask, listTasks, resolveTrellisRoot,
  setSessionActiveTask, startTask,
} from "../../src/task/index.js";
import { getDeveloper, getDeveloperWorkflow } from "../../src/workspace/index.js";

describe("linked git worktree", () => {
  let root: string;
  let main: string;
  let linked: string;
  const task = { title: "Task", description: "Worktree fixture", slug: "shared", assignee: "tester" };

  beforeEach(() => {
    root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "trellis-worktree-")));
    main = path.join(root, "main");
    linked = path.join(root, "linked");
    fs.mkdirSync(main);
    const git = (...args: string[]): string => execFileSync("git", [
      "-c", "user.name=Test", "-c", "user.email=test@example.test", "-c", "commit.gpgsign=false", ...args,
    ], { cwd: main, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    git("init", "--quiet");
    const tree = git("write-tree");
    const seed = git("commit-tree", tree, "-m", "Fixture seed");
    git("update-ref", "HEAD", seed);
    git("worktree", "add", "--quiet", "--detach", linked, seed);
    fs.mkdirSync(path.join(main, ".trellis"));
    fs.writeFileSync(path.join(main, ".trellis", ".developer"), "name=main-dev\nworkflow=personal\n");
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("finds a real uninitialized linked checkout and merges the main store with local precedence", () => {
    const nested = path.join(linked, "some", "dir");
    fs.mkdirSync(nested, { recursive: true });
    expect(resolveTrellisRoot(nested)).toEqual({ repoRoot: linked, mainWorktreeRoot: main, isLinkedWorktree: true });
    expect(resolveTrellisRoot(main)).toEqual({ repoRoot: main, mainWorktreeRoot: null, isLinkedWorktree: false });
    expect(resolveTrellisRoot(root)).toBeNull();
    expect(getDeveloper(linked, {})).toBe("main-dev");
    expect(getDeveloperWorkflow(linked)).toBe("personal");
    const shared = createTask(main, task);
    const shadowed = createTask(main, { ...task, slug: "shadowed" });
    expect(getTask(linked, shared.dirName)).toMatchObject({ taskDir: shared.taskDir, source: "main-worktree" });
    fs.mkdirSync(path.join(linked, ".trellis", "tasks"), { recursive: true });
    fs.writeFileSync(path.join(linked, ".trellis", ".developer"), "name=local-dev\n");
    expect(getDeveloper(linked, {})).toBe("local-dev");
    expect(getDeveloperWorkflow(linked)).toBe("personal");
    const shadow = path.join(linked, shadowed.relativePath);
    fs.cpSync(shadowed.taskDir, shadow, { recursive: true });
    fs.writeFileSync(path.join(shadow, "task.json"), JSON.stringify({ ...shadowed.record, status: "review" }));
    const local = createTask(linked, { ...task, slug: "local-only" });
    expect(listTasks(linked).map(entry => [entry.slug, entry.source])).toEqual([
      [local.slug, "local"], [shadowed.slug, "local"], [shared.slug, "main-worktree"],
    ]);
    expect(listTasks(linked, { status: "planning" }).map(entry => entry.slug)).toEqual([local.slug, shared.slug]);
    expect(() => createTask(linked, task)).toThrow(/already exists/u);
    expect(() => getTask(linked, shared.taskDir)).toThrow(/invalid task reference/iu);
    setSessionActiveTask(main, "main-session", shared.slug);
    setSessionActiveTask(linked, "linked-session", shared.slug);
    expect(archiveTask(linked, shared.slug)).toMatchObject({ source: "main-worktree", archived: true });
    expect(getSessionActiveTask(main, "main-session")).toBeNull();
    expect(getSessionActiveTask(linked, "linked-session")).toBeNull();
    for (const [checkout, id] of [[main, "main-session"], [linked, "linked-session"]]) {
      const file = path.join(checkout, ".trellis", ".runtime", "sessions", `${id}.json`);
      expect(JSON.parse(fs.readFileSync(file, "utf8")).current_task).toBeNull();
    }
  });

  it("does not trust a copied gitdir pointer with the wrong reverse link", () => {
    const fake = path.join(root, "fake");
    fs.mkdirSync(path.join(fake, ".trellis"), { recursive: true });
    fs.copyFileSync(path.join(linked, ".git"), path.join(fake, ".git"));
    createTask(main, task);
    expect(resolveTrellisRoot(fake)).toEqual({ repoRoot: fake, mainWorktreeRoot: null, isLinkedWorktree: false });
    expect(listTasks(fake)).toEqual([]);
  });

  it("resolves commondir and gitdir through symlinked path aliases", () => {
    const linkType = process.platform === "win32" ? "junction" : "dir";
    const linkedAlias = path.join(root, "linked-alias");
    const gitAlias = path.join(root, "git-alias");
    fs.symlinkSync(linked, linkedAlias, linkType);
    fs.symlinkSync(path.join(main, ".git"), gitAlias, linkType);
    const gitFile = /^gitdir: (.+)$/u.exec(fs.readFileSync(path.join(linked, ".git"), "utf8").trim())?.[1];
    expect(gitFile).toBeTruthy();
    const admin = path.resolve(linked, gitFile ?? "");
    fs.writeFileSync(path.join(admin, "commondir"), gitAlias);
    fs.writeFileSync(path.join(admin, "gitdir"), path.join(linkedAlias, ".git"));
    expect(resolveTrellisRoot(linked)).toEqual({
      repoRoot: linked,
      mainWorktreeRoot: main,
      isLinkedWorktree: true,
    });
  });

  it("does not create a local .trellis directory to lock main-worktree tasks", () => {
    const shared = createTask(main, task);
    expect(fs.existsSync(path.join(linked, ".trellis"))).toBe(false);
    expect(startTask(linked, shared.slug).status).toBe("in_progress");
    expect(fs.existsSync(path.join(linked, ".trellis"))).toBe(false);
    expect(fs.existsSync(path.join(main, ".trellis", ".runtime", "locks", "tasks.lock"))).toBe(false);
    expect(archiveTask(linked, shared.slug).status).toBe("completed");
    expect(fs.existsSync(path.join(linked, ".trellis"))).toBe(false);
  });
});
