/**
 * Integration tests for the layered workflow default resolution
 * (`common/workflow_selection.py`).
 *
 * A task's workflow is resolved through a precedence chain, highest to lowest,
 * each layer mapping an id to `.trellis/workflows/<id>.md` and falling through
 * when unset, invalid, or naming a missing file:
 *   1. Per-task pin  — active task's task.json `workflow`.
 *   2. Personal      — `.developer` `workflow=<id>` (gitignored, per-developer).
 *   3. Team default  — config.yaml `default_workflow` (git-tracked, shared).
 *   4. Global        — `.trellis/workflow.md`.
 *
 * With neither a pin nor the personal/team keys set, resolution is identical to
 * reading the global `.trellis/workflow.md` (the pre-feature behavior).
 *
 * Scripts are stamped into a fresh temp dir and exercised through the real
 * `python3` interpreter (no mocking of file I/O or config parsing).
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findPython } from "../utils/python.js";

const TEMPLATE_SCRIPTS = path.resolve(
  __dirname,
  "../../src/templates/trellis/scripts",
);

const python = findPython();

interface RepoOpts {
  config?: string;
  developer?: string;
  /** task.json `workflow` value; "" writes a task with no field; undefined = no task. */
  taskWorkflow?: string;
  variants?: string[];
}

function setupRepo(
  tmp: string,
  { config, developer, taskWorkflow, variants = ["native", "tdd", "channel"] }: RepoOpts,
): string | null {
  const tr = path.join(tmp, ".trellis");
  fs.mkdirSync(path.join(tr, "scripts"), { recursive: true });
  fs.cpSync(TEMPLATE_SCRIPTS, path.join(tr, "scripts"), { recursive: true });
  fs.mkdirSync(path.join(tr, "workflows"), { recursive: true });
  fs.writeFileSync(path.join(tr, "workflow.md"), "GLOBAL");
  for (const v of variants) {
    fs.writeFileSync(path.join(tr, "workflows", `${v}.md`), v.toUpperCase());
  }
  if (config !== undefined) fs.writeFileSync(path.join(tr, "config.yaml"), config);
  if (developer !== undefined) fs.writeFileSync(path.join(tr, ".developer"), developer);

  if (taskWorkflow === undefined) return null;
  const taskDir = path.join(tr, "tasks", "t1");
  fs.mkdirSync(taskDir, { recursive: true });
  const data: Record<string, string> = { id: "t1", status: "in_progress" };
  if (taskWorkflow) data.workflow = taskWorkflow;
  fs.writeFileSync(path.join(taskDir, "task.json"), JSON.stringify(data));
  return taskDir;
}

const DRIVER = [
  "import sys",
  "from pathlib import Path",
  "repo = sys.argv[1]",
  "task = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] else None",
  "sys.path.insert(0, repo + '/.trellis/scripts')",
  "from common.workflow_selection import workflow_md_for_task",
  "p = workflow_md_for_task(Path(repo), Path(task) if task else None)",
  "print(Path(p).relative_to(repo).as_posix())",
].join("\n");

function cleanWorkflowEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.TRELLIS_WORKFLOW;
  delete env.TRELLIS_HOST_WORKFLOW_ROUTING;
  delete env.KETTU_MCP_SESSION;
  return { ...env, ...extra };
}

function resolveWithEnv(
  tmp: string,
  taskDir: string | null,
  extraEnv: Record<string, string> = {},
): { stdout: string; stderr: string } {
  const r = spawnSync(python ?? "", ["-c", DRIVER, tmp, taskDir ?? ""], {
    cwd: tmp,
    env: cleanWorkflowEnv(extraEnv),
    encoding: "utf-8",
  });
  expect(r.status, r.stderr).toBe(0);
  return { stdout: r.stdout.trim(), stderr: r.stderr };
}

function resolve(
  tmp: string,
  taskDir: string | null,
  extraEnv: Record<string, string> = {},
): string {
  return resolveWithEnv(tmp, taskDir, extraEnv).stdout;
}

describe.skipIf(!python)("layered workflow default resolution", () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "wf-layered-"));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("no config, no task -> global (byte-identical pre-feature behavior)", () => {
    setupRepo(tmp, {});
    expect(resolve(tmp, null)).toBe(".trellis/workflow.md");
  });

  it("team default only -> team variant", () => {
    setupRepo(tmp, { config: 'default_workflow: "tdd"  # team default\n' });
    expect(resolve(tmp, null)).toBe(".trellis/workflows/tdd.md");
  });

  it("personal override outranks team default", () => {
    const taskDir = setupRepo(tmp, {
      config: "default_workflow: tdd\n",
      developer: "name=x\nworkflow=native\n",
      taskWorkflow: "",
    });
    expect(resolve(tmp, taskDir)).toBe(".trellis/workflows/native.md");
  });

  it("per-task pin outranks personal and team", () => {
    const taskDir = setupRepo(tmp, {
      config: "default_workflow: tdd\n",
      developer: "name=x\nworkflow=native\n",
      taskWorkflow: "channel",
    });
    expect(resolve(tmp, taskDir)).toBe(".trellis/workflows/channel.md");
  });

  it("team default naming a missing file falls through to global", () => {
    setupRepo(tmp, { config: "default_workflow: nope\n" });
    expect(resolve(tmp, null)).toBe(".trellis/workflow.md");
  });

  it("commented default_workflow is ignored -> global", () => {
    setupRepo(tmp, { config: "# default_workflow: tdd\n" });
    expect(resolve(tmp, null)).toBe(".trellis/workflow.md");
  });

  it("personal override naming a missing file falls back to team", () => {
    setupRepo(tmp, {
      config: "default_workflow: tdd\n",
      developer: "name=x\nworkflow=nope\n",
    });
    expect(resolve(tmp, null)).toBe(".trellis/workflows/tdd.md");
  });

  it("per-task pin naming a missing file falls through to personal", () => {
    const taskDir = setupRepo(tmp, {
      developer: "name=x\nworkflow=native\n",
      taskWorkflow: "ghost",
    });
    expect(resolve(tmp, taskDir)).toBe(".trellis/workflows/native.md");
  });

  it(".developer with only name= is backward-safe (no personal override)", () => {
    setupRepo(tmp, { developer: "name=tommy\n" });
    expect(resolve(tmp, null)).toBe(".trellis/workflow.md");
  });

  it("task with no workflow field uses the default chain", () => {
    const taskDir = setupRepo(tmp, {
      config: "default_workflow: tdd\n",
      taskWorkflow: "",
    });
    expect(resolve(tmp, taskDir)).toBe(".trellis/workflows/tdd.md");
  });

  it("invalid per-task id (path traversal) warns and falls through", () => {
    const taskDir = setupRepo(tmp, {
      config: "default_workflow: tdd\n",
      taskWorkflow: "../../etc/passwd",
    });
    const r = spawnSync(python ?? "", ["-c", DRIVER, tmp, taskDir ?? ""], {
      cwd: tmp,
      env: cleanWorkflowEnv(),
      encoding: "utf-8",
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe(".trellis/workflows/tdd.md");
    expect(r.stderr).toContain("invalid workflow id");
  });

  it("task commands create, change, and clear a per-task workflow", () => {
    setupRepo(tmp, {
      config: "default_workflow: tdd\n",
      developer: "name=x\nworkflow=native\n",
    });

    const env = cleanWorkflowEnv({ TRELLIS_CONTEXT_ID: "workflow-command-test" });
    const taskScript = path.join(tmp, ".trellis", "scripts", "task.py");
    const create = spawnSync(
      python ?? "",
      [
        taskScript,
        "create",
        "Workflow command",
        "--description",
        "per-task workflow flag",
        "--slug",
        "workflow-command",
        "--workflow",
        "channel",
      ],
      { cwd: tmp, encoding: "utf-8", env },
    );
    expect(create.status, create.stderr).toBe(0);

    const tasksDir = path.join(tmp, ".trellis", "tasks");
    const taskNames = fs
      .readdirSync(tasksDir)
      .filter((name) => fs.existsSync(path.join(tasksDir, name, "task.json")));
    expect(taskNames).toHaveLength(1);
    const taskJson = path.join(tasksDir, taskNames[0], "task.json");
    expect(JSON.parse(fs.readFileSync(taskJson, "utf-8")).workflow).toBe(
      "channel",
    );

    const change = spawnSync(python ?? "", [taskScript, "workflow", "tdd"], {
      cwd: tmp,
      encoding: "utf-8",
      env,
    });
    expect(change.status, change.stderr).toBe(0);
    expect(JSON.parse(fs.readFileSync(taskJson, "utf-8")).workflow).toBe("tdd");

    const clear = spawnSync(python ?? "", [taskScript, "workflow", "--clear"], {
      cwd: tmp,
      encoding: "utf-8",
      env,
    });
    expect(clear.status, clear.stderr).toBe(0);
    expect(
      JSON.parse(fs.readFileSync(taskJson, "utf-8")).workflow,
    ).toBeUndefined();
    expect(clear.stdout).toContain(
      "Effective workflow: .trellis/workflows/native.md",
    );
  });

  it("supports 6-layer host auto-routing, TRELLIS_WORKFLOW, routing switch and native suppression", () => {
    const taskDir = setupRepo(tmp, {
      variants: ["kettu", "tdd", "envwf", "pinned"],
      taskWorkflow: "pinned",
    });

    // 1. task > env > host
    expect(
      resolve(tmp, taskDir, {
        TRELLIS_WORKFLOW: "envwf",
        KETTU_MCP_SESSION: "1",
      }),
    ).toBe(".trellis/workflows/pinned.md");

    // 2. env > developer > config > host
    setupRepo(tmp, {
      config: "default_workflow: tdd\n",
      developer: "name=x\nworkflow=tdd\n",
      variants: ["kettu", "tdd", "envwf"],
    });
    expect(
      resolve(tmp, null, {
        TRELLIS_WORKFLOW: "envwf",
        KETTU_MCP_SESSION: "1",
      }),
    ).toBe(".trellis/workflows/envwf.md");

    // 3. host auto-routing when explicit layers are absent
    fs.writeFileSync(path.join(tmp, ".trellis", "config.yaml"), "");
    fs.writeFileSync(path.join(tmp, ".trellis", ".developer"), "name=x\n");
    expect(resolve(tmp, null, { KETTU_MCP_SESSION: "1" })).toBe(
      ".trellis/workflows/kettu.md",
    );
    expect(resolve(tmp, null, { KETTU_MCP_SESSION: "true" })).toBe(
      ".trellis/workflow.md",
    );

    // 4. host_workflow_routing config and TRELLIS_HOST_WORKFLOW_ROUTING env override
    fs.writeFileSync(
      path.join(tmp, ".trellis", "config.yaml"),
      "host_workflow_routing: false\n",
    );
    expect(resolve(tmp, null, { KETTU_MCP_SESSION: "1" })).toBe(
      ".trellis/workflow.md",
    );
    expect(
      resolve(tmp, null, {
        KETTU_MCP_SESSION: "1",
        TRELLIS_HOST_WORKFLOW_ROUTING: "yes",
      }),
    ).toBe(".trellis/workflows/kettu.md");
    fs.writeFileSync(
      path.join(tmp, ".trellis", "config.yaml"),
      "host_workflow_routing: true\n",
    );
    expect(
      resolve(tmp, null, {
        KETTU_MCP_SESSION: "1",
        TRELLIS_HOST_WORKFLOW_ROUTING: "0",
      }),
    ).toBe(".trellis/workflow.md");

    // 5. native explicit suppression across task, env, developer, config without native.md
    fs.writeFileSync(
      path.join(tmp, ".trellis", "tasks", "t1", "task.json"),
      JSON.stringify({ id: "t1", status: "in_progress", workflow: "native" }),
    );
    const taskNative = resolveWithEnv(tmp, taskDir, { KETTU_MCP_SESSION: "1" });
    expect(taskNative.stdout).toBe(".trellis/workflow.md");
    expect(taskNative.stderr).toBe("");

    expect(
      resolve(tmp, null, {
        KETTU_MCP_SESSION: "1",
        TRELLIS_WORKFLOW: "native",
      }),
    ).toBe(".trellis/workflow.md");

    fs.writeFileSync(
      path.join(tmp, ".trellis", ".developer"),
      "name=x\nworkflow=native\n",
    );
    expect(resolve(tmp, null, { KETTU_MCP_SESSION: "1" })).toBe(
      ".trellis/workflow.md",
    );

    fs.writeFileSync(path.join(tmp, ".trellis", ".developer"), "name=x\n");
    fs.writeFileSync(
      path.join(tmp, ".trellis", "config.yaml"),
      "default_workflow: native\n",
    );
    expect(resolve(tmp, null, { KETTU_MCP_SESSION: "1" })).toBe(
      ".trellis/workflow.md",
    );
  });

  it("matches strict env boolean tokens and quoted YAML scalars", () => {
    setupRepo(tmp, { variants: ["kettu", "native"] });
    const matrix: {
      config: string;
      envValue: string;
      expected: string;
    }[] = [
      { config: "host_workflow_routing: false\n", envValue: "invalid", expected: ".trellis/workflow.md" },
      { config: "host_workflow_routing: true\n", envValue: '"0"', expected: ".trellis/workflows/kettu.md" },
      { config: "host_workflow_routing: true\n", envValue: "0 # off", expected: ".trellis/workflows/kettu.md" },
      { config: "host_workflow_routing: false\n", envValue: "YeS", expected: ".trellis/workflows/kettu.md" },
    ];
    for (const row of matrix) {
      fs.writeFileSync(path.join(tmp, ".trellis", "config.yaml"), row.config);
      expect(
        resolve(tmp, null, {
          KETTU_MCP_SESSION: "1",
          TRELLIS_HOST_WORKFLOW_ROUTING: row.envValue,
        }),
        `${row.config.trim()} + ${row.envValue}`,
      ).toBe(row.expected);
    }

    fs.writeFileSync(
      path.join(tmp, ".trellis", "config.yaml"),
      'default_workflow : " native " # spaced key\n',
    );
    expect(resolve(tmp, null, { KETTU_MCP_SESSION: "1" })).toBe(
      ".trellis/workflows/native.md",
    );
  });

  it("rejects symlinked workflows dirs, variant files, dangling links, and main-worktree links", () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-outside-"));
    const mainDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-main-"));
    const wtParent = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-wt-"));
    const wtDir = path.join(wtParent, "wt");
    const trySymlinkFile = (target: string, linkPath: string): boolean => {
      try {
        fs.symlinkSync(target, linkPath, "file");
        return true;
      } catch (err) {
        if (["EPERM", "EACCES"].includes((err as NodeJS.ErrnoException).code ?? "")) {
          return false;
        }
        throw err;
      }
    };
    const dirLinkType = process.platform === "win32" ? "junction" : "dir";
    try {
      const outsideWfDir = path.join(outside, "wfs");
      fs.mkdirSync(outsideWfDir, { recursive: true });
      fs.writeFileSync(path.join(outsideWfDir, "kettu.md"), "EXTERNAL DIR");
      const outsideFile = path.join(outside, "kettu.md");
      fs.writeFileSync(outsideFile, "EXTERNAL FILE");

      // 1. Symlinked/junctioned .trellis/workflows directory
      setupRepo(tmp, {});
      const wfDir = path.join(tmp, ".trellis", "workflows");
      fs.rmSync(wfDir, { recursive: true, force: true });
      fs.symlinkSync(outsideWfDir, wfDir, dirLinkType);
      expect(resolve(tmp, null, { KETTU_MCP_SESSION: "1" })).toBe(".trellis/workflow.md");

      // 2. Symlinked .trellis/workflows/kettu.md file
      fs.rmSync(wfDir, { recursive: true, force: true });
      fs.mkdirSync(wfDir, { recursive: true });
      if (trySymlinkFile(outsideFile, path.join(wfDir, "kettu.md"))) {
        expect(resolve(tmp, null, { KETTU_MCP_SESSION: "1" })).toBe(".trellis/workflow.md");
      }

      // 3. Dangling symlink
      fs.rmSync(path.join(wfDir, "kettu.md"), { force: true });
      if (trySymlinkFile(path.join(outside, "missing.md"), path.join(wfDir, "kettu.md"))) {
        expect(resolve(tmp, null, { KETTU_MCP_SESSION: "1" })).toBe(".trellis/workflow.md");
      }

      // 4. Linked git worktree where main worktree holds symlinked/junctioned workflows dir (and file)
      const git = (cwd: string, ...args: string[]) => {
        const r = spawnSync("git", args, { cwd, encoding: "utf-8" });
        expect(r.status, r.stderr).toBe(0);
      };
      git(mainDir, "init", "-q", "-b", "main");
      git(mainDir, "config", "user.email", "t@example.com");
      git(mainDir, "config", "user.name", "Test");
      fs.writeFileSync(path.join(mainDir, "README.md"), "init\n");
      git(mainDir, "add", "README.md");
      git(mainDir, "commit", "-q", "-m", "init");
      git(mainDir, "worktree", "add", "-q", "-b", "wt", wtDir);

      setupRepo(mainDir, {});
      setupRepo(wtDir, {});
      const mainWfDir = path.join(mainDir, ".trellis", "workflows");
      fs.rmSync(mainWfDir, { recursive: true, force: true });
      fs.symlinkSync(outsideWfDir, mainWfDir, dirLinkType);
      expect(resolve(wtDir, null, { KETTU_MCP_SESSION: "1" })).toBe(".trellis/workflow.md");

      fs.rmSync(mainWfDir, { recursive: true, force: true });
      fs.mkdirSync(mainWfDir, { recursive: true });
      if (trySymlinkFile(outsideFile, path.join(mainWfDir, "kettu.md"))) {
        expect(resolve(wtDir, null, { KETTU_MCP_SESSION: "1" })).toBe(".trellis/workflow.md");
      }
    } finally {
      spawnSync("git", ["worktree", "remove", "--force", wtDir], { cwd: mainDir });
      fs.rmSync(outside, { recursive: true, force: true });
      fs.rmSync(mainDir, { recursive: true, force: true });
      fs.rmSync(wtParent, { recursive: true, force: true });
    }
  });
});
