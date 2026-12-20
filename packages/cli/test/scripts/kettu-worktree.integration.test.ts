import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findPython } from "../utils/python.js";

const templates = fileURLToPath(new URL("../../src/templates/", import.meta.url));
const python = findPython();
const ref = ".trellis/tasks/01-01-local";

describe.skipIf(!python)("Kettu linked worktree task resolution", () => {
  let tmp: string;
  let main: string;
  let linked: string;
  let override: string;
  let env: NodeJS.ProcessEnv;

  function fixture(checkout: string, name: string, content: string): string {
    const file = path.join(checkout, ".trellis", name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    return file;
  }

  function run(args: string[], cwd = linked, extraEnv: NodeJS.ProcessEnv = {}): string {
    const result = spawnSync(python ?? "", ["-B", "-X", "utf8", ...args], {
      cwd, env: { ...env, ...extraEnv }, encoding: "utf-8", timeout: 15_000,
    });
    expect(result.status, result.stderr || result.error?.message).toBe(0);
    return result.stdout;
  }

  function probe(lines: string[], extraEnv: NodeJS.ProcessEnv = {}): string {
    return run(["-c", [
      "import json, sys",
      "from pathlib import Path",
      "root = Path.cwd().resolve()",
      "sys.path.insert(0, str(root / '.trellis/scripts'))",
      "from common.active_task import resolve_active_task, resolve_task_ref",
      "from common.paths import get_current_task, get_developer_workflow, resolve_task_root",
      ...lines,
    ].join("\n")], linked, extraEnv).trim();
  }

  beforeEach(() => {
    tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "trellis-kettu-wt-")));
    main = path.join(tmp, "main");
    linked = path.join(tmp, "linked");
    override = path.join(linked, "explicit");
    fs.mkdirSync(main);
    const git = (...args: string[]): string => execFileSync("git", [
      "-c", "user.name=Test", "-c", "user.email=test@example.test",
      "-c", "commit.gpgsign=false", ...args,
    ], { cwd: main, stdio: ["ignore", "pipe", "pipe"], encoding: "utf-8" }).trim();
    git("init", "--quiet");
    const seed = git("commit-tree", git("write-tree"), "-m", "Fixture seed");
    git("update-ref", "HEAD", seed);
    git("worktree", "add", "--quiet", "--detach", linked, seed);

    fixture(main, ".developer", "name=main-dev\nworkflow=personal\n");
    fixture(main, "tasks/01-01-local/task.json", '{"id":"from-main","status":"in_progress","workflow":"kettu"}');
    fixture(main, ".runtime/sessions/other.json", JSON.stringify({ current_task: ref }));
    fixture(linked, ".developer", "name=local-dev\n");
    fixture(linked, "config.yaml", "");
    fs.cpSync(path.join(templates, "trellis", "scripts"), path.join(linked, ".trellis", "scripts"), { recursive: true });
    fs.mkdirSync(path.join(linked, ".trellis", "workflows"));
    fs.copyFileSync(path.join(templates, "trellis", "workflows", "kettu.md"), path.join(linked, ".trellis", "workflows", "kettu.md"));
    // Ignore context inputs provided to this test runner by its own host.
    env = {
      ...process.env, TRELLIS_CONTEXT_ID: "local", TRELLIS_TASK_ROOT: "", KETTU_MCP_SESSION: "",
      DSH_TRELLIS_CONTEXT_ID: "", DSH_SHELL: "", DSH_SESSION_ID: "", TRELLIS_DEVELOPER: "",
    };
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("recovers a personal workflow and reaches the main task from only the matching local session", () => {
    expect(probe(["print(get_developer_workflow(root))"])).toBe("personal");
    expect(probe(["print(resolve_active_task(root, allow_single_session_fallback=True).task_path)"])).toBe("None");
    fixture(linked, ".runtime/sessions/local.json", JSON.stringify({ current_task: ref }));
    const expected = path.join(main, ref);
    expect(JSON.parse(probe([
      "from common.workflow_selection import resolve_workflow_md",
      "active = resolve_active_task(root)",
      "print(json.dumps([active.task_path, active.stale, get_current_task(root), resolve_workflow_md(root).name]))",
    ]))).toEqual([expected, false, expected, "kettu.md"]);
    fixture(linked, ".developer", "name=local-dev\nworkflow=local-pref\n");
    expect(probe(["print(get_developer_workflow(root))"])).toBe("local-pref");
  });

  it("prefers local directories over the explicit root and uses the main root on a miss", () => {
    fixture(linked, ".runtime/sessions/local.json", JSON.stringify({ current_task: ref }));
    fixture(override, "tasks/01-01-local/task.json", '{"id":"from-override"}');
    const read = [
      `print((resolve_task_ref(${JSON.stringify(ref)}, root) / 'task.json').read_text())`,
      "print(resolve_active_task(root).task_path)",
    ];
    expect(probe(read, { TRELLIS_TASK_ROOT: "explicit" }).split(/\r?\n/)).toEqual([
      '{"id":"from-override"}', path.join(override, ref),
    ]);
    fixture(linked, "tasks/01-01-local/task.json", '{"id":"from-local"}');
    expect(probe(read, { TRELLIS_TASK_ROOT: override }).split(/\r?\n/)).toEqual([
      '{"id":"from-local"}', ref,
    ]);
    expect(probe(["print(resolve_task_root(root))"], { TRELLIS_TASK_ROOT: "./explicit/../explicit" })).toBe(linked);
    expect(probe(["print(resolve_task_root(root))"], { TRELLIS_TASK_ROOT: path.join(tmp, "missing") })).toBe(linked);
    expect(probe(["print(resolve_task_root(root))"], { TRELLIS_TASK_ROOT: tmp })).toBe(linked);
  });

  it("refuses traversal, arbitrary absolute targets and task directories linked outside the fallback root", () => {
    const other = path.join(tmp, "unrelated");
    const outsideFile = fixture(other, "tasks/01-01-alias/task.json", '{"id":"outside"}');
    fs.symlinkSync(path.dirname(outsideFile), path.join(main, ".trellis", "tasks", "01-01-alias"), "junction");
    fixture(linked, ".runtime/sessions/local.json", '{"current_task": ".trellis/tasks/../tasks/01-01-local"}');
    const inputs = [
      ".trellis/tasks/../tasks/01-01-local", "tasks\\..\\tasks\\01-01-local",
      "  .trellis/../.trellis/tasks/01-01-local  ", path.dirname(outsideFile),
    ];
    expect(JSON.parse(probe([
      `refs = ${JSON.stringify(inputs)}`,
      "alias = resolve_task_ref('01-01-alias', root)",
      "print(json.dumps([resolve_task_ref(ref, root) is None for ref in refs] + [alias is None or not alias.exists(), get_current_task(root) is None]))",
    ]))).toEqual([true, true, true, true, true, true]);
  });

  it("supports a top-level .trellis/tasks symlink and rejects escaping task-directory symlinks", () => {
    const storeTasks = path.join(tmp, "task-store", "tasks");
    const linkedTask = path.join(storeTasks, "01-01-linked-task");
    fs.mkdirSync(linkedTask, { recursive: true });
    fs.writeFileSync(path.join(linkedTask, "task.json"), '{"id":"linked-task"}');
    const linkType = process.platform === "win32" ? "junction" : "dir";
    fs.symlinkSync(storeTasks, path.join(linked, ".trellis", "tasks"), linkType);
    fixture(linked, ".runtime/sessions/local.json", JSON.stringify({
      current_task: ".trellis/tasks/01-01-linked-task",
    }));
    expect(JSON.parse(probe([
      "p = resolve_task_ref('.trellis/tasks/01-01-linked-task', root)",
      "active = resolve_active_task(root)",
      "print(json.dumps([p is not None and (p / 'task.json').is_file(), p.relative_to(root).as_posix() if p else None, active.task_path, active.stale]))",
    ]))).toEqual([
      true,
      ".trellis/tasks/01-01-linked-task",
      ".trellis/tasks/01-01-linked-task",
      false,
    ]);

    const outside = path.join(tmp, "outside-task");
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, "task.json"), '{"id":"outside"}');
    fs.symlinkSync(outside, path.join(storeTasks, "01-01-escape-task"), linkType);
    expect(probe([
      "print(resolve_task_ref('.trellis/tasks/01-01-escape-task', root) is None)",
    ])).toBe("True");
  });

  it("resolves an absolute main-checkout task path through a symlink alias", () => {
    const linkType = process.platform === "win32" ? "junction" : "dir";
    const mainAlias = path.join(tmp, "main-alias");
    fs.symlinkSync(main, mainAlias, linkType);
    const absoluteTask = path.join(mainAlias, ".trellis", "tasks", "01-01-local");
    expect(JSON.parse(probe([
      `p = resolve_task_ref(${JSON.stringify(absoluteTask)}, root)`,
      "print(json.dumps([p is not None, p.name if p else None, json.loads((p / 'task.json').read_text())['id'] if p else None]))",
    ]))).toEqual([true, "01-01-local", "from-main"]);
  });

  it("adds the Kettu host to context output with valid JSON and a compact text hint", () => {
    const script = path.join(".trellis", "scripts", "get_context.py");
    expect(JSON.parse(run([script, "--json"], linked, { KETTU_MCP_SESSION: "1" }))).toMatchObject({ host: "Kettu" });
    expect(JSON.parse(run([script, "--json"]))).not.toHaveProperty("host");
    expect(run([script, "--mode", "record"], linked, { KETTU_MCP_SESSION: "1" })).toContain("Host: Kettu (prefer native trellisx CLI with --json");
  });

  it("falls back to main worktree .trellis/workflows/<id>.md for host auto-routing", () => {
    fs.unlinkSync(path.join(linked, ".trellis", "workflows", "kettu.md"));
    fixture(linked, ".developer", "name=local-dev\n");
    fixture(main, "workflows/kettu.md", "# Main Kettu\n");
    const resolved = probe([
      "from common.workflow_selection import workflow_md_for_task",
      "print(workflow_md_for_task(root, None))",
    ], { KETTU_MCP_SESSION: "1", TRELLIS_WORKFLOW: "", TRELLIS_HOST_WORKFLOW_ROUTING: "" });
    expect(resolved).toBe(path.join(main, ".trellis", "workflows", "kettu.md"));
  });
});
