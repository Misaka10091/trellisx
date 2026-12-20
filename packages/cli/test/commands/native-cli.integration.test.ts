/**
 * End-to-end tests for the native Node/TS Trellis CLI subcommands:
 *   trellis context
 *   trellis spec match
 *   trellis task list|get|create|start|finish|pause|archive
 *   trellis journal add
 *
 * Spawns the built CLI (`dist/cli/index.js`) so command registration,
 * `--json` purity, exit codes, and linked git worktree resolution are
 * exercised without any Python dependency.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const CLI_BIN = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../dist/cli/index.js",
);

interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

interface TaskSummaryJson {
  slug: string;
  dirName: string;
  relativePath: string;
  source: string;
  archived: boolean;
  status: string;
  title: string;
  description: string;
  taskDir: string;
  record: Record<string, unknown>;
}

interface TaskDetailsJson extends TaskSummaryJson {
  docs: Record<string, { path: string; exists: boolean; content?: string }>;
}

interface ProjectContextJson {
  repoRoot: string;
  mainWorktreeRoot: string | null;
  isLinkedWorktree: boolean;
  host: {
    id: string;
    name: string;
    detectedBy: string | null;
    defaultWorkflowId: string | null;
  };
  isKettuHost: boolean;
  hostHint: string | null;
  developer: string | null;
  effectiveWorkflow: {
    id: string | null;
    source: string;
    path: string;
    content: string | null;
    phaseIndex: string | null;
    warnings: string[];
  };
  workflowState: string | null;
  activeTask: TaskDetailsJson | null;
  tasks: TaskSummaryJson[];
  specPackages: {
    name: string;
    indexPath: string | null;
    layers: { name: string; indexPath: string }[];
  }[];
}

interface SpecMatchJson {
  specPath: string;
  relPath: string;
  description: string | null;
  content?: string;
  truncated?: boolean;
}

interface SpecResultJson {
  matches: SpecMatchJson[];
  warnings: string[];
}

interface JournalResultJson {
  developer: string;
  journalPath: string;
  indexPath: string;
  session: number;
  rotated: boolean;
}

const tempRoots: string[] = [];

function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (
      key.startsWith("TRELLIS_") ||
      key.startsWith("GIT_CONFIG_KEY_") ||
      key.startsWith("GIT_CONFIG_VALUE_") ||
      key === "GIT_CONFIG_COUNT" ||
      key === "KETTU_MCP_SESSION" ||
      key === "DEBUG"
    ) {
      continue;
    }
    env[key] = value;
  }
  return { ...env, ...extra };
}

function makeTempRoot(prefix: string): string {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), prefix)),
  );
  tempRoots.push(root);
  return root;
}

function writeFixtureFile(root: string, relative: string, content: string): void {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf-8");
}

function runCli(
  cwd: string,
  args: string[],
  extraEnv: Record<string, string> = {},
): CliResult {
  const result = spawnSync(process.execPath, [CLI_BIN, ...args], {
    cwd,
    env: cleanEnv(extraEnv),
    encoding: "utf-8",
    timeout: 20_000,
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function parseJson<T>(stdout: string): T {
  return JSON.parse(stdout) as T;
}

function runGit(cwd: string, args: string[]): string {
  const result = spawnSync(
    "git",
    [
      "-c",
      "user.name=Fixture User",
      "-c",
      "user.email=fixture@example.test",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    {
      cwd,
      env: cleanEnv(),
      encoding: "utf-8",
      timeout: 20_000,
    },
  );
  if (result.status !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed: ${result.stderr || result.error?.message || String(result.status)}`,
    );
  }
  return result.stdout.trim();
}

const WORKFLOW_MD = [
  "# Fixture Workflow",
  "",
  "## Phase Index",
  "",
  "### Plan",
  "Plan the change.",
  "",
  "[workflow-state:no_task]",
  "Global no-task guidance.",
  "[/workflow-state:no_task]",
  "",
  "[workflow-state:planning]",
  "Global planning guidance.",
  "[/workflow-state:planning]",
  "",
  "[workflow-state:in_progress]",
  "Global in-progress guidance.",
  "[/workflow-state:in_progress]",
  "",
  "[workflow-state:completed]",
  "Global completed guidance.",
  "[/workflow-state:completed]",
  "",
].join("\n");

const KETTU_WORKFLOW_MD = [
  "# Kettu Fixture",
  "",
  "## Phase Index",
  "",
  "### Kettu plan",
  "Kettu plan overview.",
  "",
  "[workflow-state:planning]",
  "Kettu planning guidance.",
  "[/workflow-state:planning]",
  "",
  "[workflow-state:in_progress]",
  "Kettu in-progress guidance.",
  "[/workflow-state:in_progress]",
  "",
  "[workflow-state:review]",
  "Kettu review guidance.",
  "[/workflow-state:review]",
  "",
  "[workflow-state:completed]",
  "Kettu completed guidance.",
  "[/workflow-state:completed]",
  "",
  "[workflow-state:task_error]",
  "Kettu task-error guidance.",
  "[/workflow-state:task_error]",
  "",
].join("\n");

function createProjectFixture(): string {
  const root = makeTempRoot("trellis-native-cli-");
  writeFixtureFile(root, ".trellis/.developer", "name=fixture-dev\n");
  writeFixtureFile(root, ".trellis/config.yaml", "max_journal_lines: 2000\n");
  writeFixtureFile(root, ".trellis/workflow.md", WORKFLOW_MD);
  writeFixtureFile(root, ".trellis/workflows/kettu.md", KETTU_WORKFLOW_MD);
  writeFixtureFile(root, ".trellis/spec/index.md", "# Specs\n");
  writeFixtureFile(root, ".trellis/spec/guides/index.md", "# Guides\n");
  writeFixtureFile(root, ".trellis/spec/core/backend/index.md", "# Core backend\n");
  writeFixtureFile(
    root,
    ".trellis/spec/api/exact.md",
    [
      "---",
      "name: exact-router",
      "description: Exact router rules",
      "paths:",
      "  - packages/api/src/router.ts",
      "---",
      "# Exact Router Rules",
      "",
      "Exact router body.",
      "",
    ].join("\n"),
  );
  writeFixtureFile(
    root,
    ".trellis/spec/api/api.md",
    [
      "---",
      "name: api-package",
      "description: API package rules",
      "paths:",
      "  - packages/api/**",
      "---",
      "# API Rules",
      "",
      "API body.",
      "",
    ].join("\n"),
  );
  writeFixtureFile(
    root,
    ".trellis/spec/api/wide.md",
    [
      "---",
      "description: Wide package rules",
      "paths:",
      "  - packages/**",
      "---",
      "# Wide Rules",
      "",
      "Wide body.",
      "",
    ].join("\n"),
  );
  writeFixtureFile(
    root,
    ".trellis/spec/api/bad.md",
    [
      "---",
      "description: Invalid glob sample",
      "paths:",
      "  - ../escape",
      "---",
      "# Invalid Glob",
      "",
    ].join("\n"),
  );
  return root;
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

describe("native TS CLI", () => {
  it("registers the new commands without breaking --help", () => {
    const root = createProjectFixture();
    const result = runCli(root, ["--help"]);
    expect(result.status, result.stderr).toBe(0);
    for (const command of ["context", "spec", "task", "journal", "mem", "workflow"]) {
      expect(result.stdout).toContain(command);
    }
  });

  it("context reports project context, workflow-state guidance and Kettu host detection", () => {
    const root = createProjectFixture();

    const jsonResult = runCli(root, ["context", "--json"]);
    expect(jsonResult.status, jsonResult.stderr).toBe(0);
    expect(jsonResult.stdout.trimStart().startsWith("{")).toBe(true);
    const context = parseJson<ProjectContextJson>(jsonResult.stdout);
    expect(context.repoRoot).toBe(root);
    expect(context.mainWorktreeRoot).toBeNull();
    expect(context.isLinkedWorktree).toBe(false);
    expect(context.host).toEqual({
      id: "standalone",
      name: "Standalone",
      detectedBy: null,
      defaultWorkflowId: null,
    });
    expect(context.isKettuHost).toBe(false);
    expect(context.hostHint).toBeNull();
    expect(context.developer).toBe("fixture-dev");
    expect(context.effectiveWorkflow).toMatchObject({
      id: null,
      source: "global",
      path: path.join(root, ".trellis", "workflow.md"),
    });
    expect(context.effectiveWorkflow.content).toContain("# Fixture Workflow");
    expect(context.workflowState).toBe("Global no-task guidance.");
    expect(context.activeTask).toBeNull();
    expect(context.tasks).toEqual([]);
    expect(context.specPackages).toMatchObject([
      { name: ".", indexPath: ".trellis/spec/index.md", layers: [] },
      {
        name: "core",
        indexPath: null,
        layers: [
          { name: "backend", indexPath: ".trellis/spec/core/backend/index.md" },
        ],
      },
      { name: "guides", indexPath: ".trellis/spec/guides/index.md", layers: [] },
    ]);

    const human = runCli(root, ["context"]);
    expect(human.status, human.stderr).toBe(0);
    expect(human.stdout).toContain("Developer: fixture-dev");
    expect(human.stdout).toContain("Worktree: main");
    expect(human.stdout).toContain("Host: Standalone");
    expect(human.stdout).not.toContain("Host: Kettu");
    expect(human.stdout).toContain(
      "Workflow: (default) (global) -> .trellis/workflow.md",
    );
    expect(human.stdout).toContain("Global no-task guidance.");
    expect(human.stdout).toContain("guides");
    expect(human.stdout).toContain("core");

    const kettuJson = parseJson<ProjectContextJson>(
      runCli(root, ["context", "--json"], { KETTU_MCP_SESSION: "1" }).stdout,
    );
    expect(kettuJson.isKettuHost).toBe(true);
    expect(kettuJson.host).toEqual({
      id: "kettu",
      name: "Kettu",
      detectedBy: "KETTU_MCP_SESSION=1",
      defaultWorkflowId: "kettu",
    });
    expect(kettuJson.hostHint).toContain("Host: Kettu");
    expect(kettuJson.effectiveWorkflow).toMatchObject({
      id: "kettu",
      source: "host",
      path: path.join(root, ".trellis", "workflows", "kettu.md"),
    });
    const kettuHuman = runCli(root, ["context"], { KETTU_MCP_SESSION: "1" });
    expect(kettuHuman.status, kettuHuman.stderr).toBe(0);
    expect(kettuHuman.stdout).toContain("Host: Kettu (KETTU_MCP_SESSION=1)");
    expect(kettuHuman.stdout).toContain("Workflow: kettu (host) -> .trellis/workflows/kettu.md");

    const suppressedJson = parseJson<ProjectContextJson>(
      runCli(root, ["context", "--json"], {
        KETTU_MCP_SESSION: "1",
        TRELLIS_WORKFLOW: "native",
      }).stdout,
    );
    expect(suppressedJson.effectiveWorkflow).toMatchObject({
      id: "native",
      source: "env",
      path: path.join(root, ".trellis", "workflow.md"),
    });

    // Legacy project without `.trellis/workflows/kettu.md` falls back to bundled host template.
    fs.unlinkSync(path.join(root, ".trellis", "workflows", "kettu.md"));
    const fallbackJson = parseJson<ProjectContextJson>(
      runCli(root, ["context", "--json"], { KETTU_MCP_SESSION: "1" }).stdout,
    );
    expect(fallbackJson.effectiveWorkflow).toMatchObject({
      id: "kettu",
      source: "host",
      path: "bundled:host/kettu",
    });
    expect(fallbackJson.effectiveWorkflow.content).toContain("# Trellis Workflow for Kettu");
    const fallbackHuman = runCli(root, ["context"], { KETTU_MCP_SESSION: "1" });
    expect(fallbackHuman.status, fallbackHuman.stderr).toBe(0);
    expect(fallbackHuman.stdout).toContain("Workflow: kettu (host) -> bundled:host/kettu");

    const fromOutside = runCli(os.tmpdir(), [
      "context",
      "--cwd",
      root,
      "--json",
    ]);
    expect(fromOutside.status, fromOutside.stderr).toBe(0);
    expect(parseJson<ProjectContextJson>(fromOutside.stdout).developer).toBe(
      "fixture-dev",
    );

    const emptyDir = makeTempRoot("trellis-native-empty-");
    const missing = runCli(emptyDir, ["context", "--json"]);
    expect(missing.status).not.toBe(0);
    expect(missing.stdout).toBe("");
    expect(missing.stderr).toContain("Trellis project not found");
  }, 30_000);

  it("context resolves task-pinned workflow, session active task and status guidance", () => {
    const root = createProjectFixture();
    const create = runCli(root, [
      "task",
      "create",
      "Fixture Task",
      "--description",
      "Exercise context",
      "--slug",
      "fixture-task",
      "--workflow",
      "kettu",
      "--context-id",
      "ctx-1",
      "--json",
    ]);
    expect(create.status, create.stderr).toBe(0);

    const pinned = runCli(root, [
      "context",
      "--task",
      "fixture-task",
      "--json",
    ]);
    expect(pinned.status, pinned.stderr).toBe(0);
    const pinnedContext = parseJson<ProjectContextJson>(pinned.stdout);
    expect(pinnedContext.effectiveWorkflow).toMatchObject({
      id: "kettu",
      source: "task",
      path: path.join(root, ".trellis", "workflows", "kettu.md"),
      phaseIndex: expect.stringContaining("### Kettu plan"),
    });
    expect(pinnedContext.activeTask).toMatchObject({
      slug: "fixture-task",
      status: "planning",
    });
    expect(pinnedContext.workflowState).toBe("Kettu planning guidance.");

    const overridden = parseJson<ProjectContextJson>(
      runCli(root, [
        "context",
        "--task",
        "fixture-task",
        "--status",
        "in_progress",
        "--json",
      ]).stdout,
    );
    expect(overridden.workflowState).toBe("Kettu in-progress guidance.");

    const byContext = parseJson<ProjectContextJson>(
      runCli(root, ["context", "--context-id", "ctx-1", "--json"]).stdout,
    );
    expect(byContext.activeTask?.slug).toBe("fixture-task");
    expect(byContext.workflowState).toBe("Kettu planning guidance.");

    const human = runCli(root, ["context", "--task", "fixture-task"]);
    expect(human.status, human.stderr).toBe(0);
    expect(human.stdout).toContain("Active task: fixture-task [planning]");
    expect(human.stdout).toContain(
      "Workflow: kettu (task) -> .trellis/workflows/kettu.md",
    );
    expect(human.stdout).toContain("Kettu planning guidance.");
  }, 30_000);

  it("spec match orders specs by specificity, budgets content and routes warnings", () => {
    const root = createProjectFixture();

    const jsonResult = runCli(root, [
      "spec",
      "match",
      "packages/api/src/router.ts",
      "--json",
    ]);
    expect(jsonResult.status, jsonResult.stderr).toBe(0);
    expect(jsonResult.stdout.trimStart().startsWith("{")).toBe(true);
    const parsed = parseJson<SpecResultJson>(jsonResult.stdout);
    expect(parsed.matches.map((match) => match.relPath)).toEqual([
      ".trellis/spec/api/exact.md",
      ".trellis/spec/api/api.md",
      ".trellis/spec/api/wide.md",
    ]);
    expect(parsed.matches[0]).toMatchObject({
      description: "Exact router rules",
    });
    expect(parsed.matches[0]?.content).toBeUndefined();
    expect(parsed.warnings.some((w) => w.includes("invalid glob"))).toBe(true);

    const contentResult = runCli(root, [
      "spec",
      "match",
      "packages/api/src/router.ts",
      "--content",
      "--max-chars",
      "12",
      "--json",
    ]);
    expect(contentResult.status, contentResult.stderr).toBe(0);
    const content = parseJson<SpecResultJson>(contentResult.stdout);
    for (const match of content.matches) {
      expect(match.truncated).toBe(true);
      expect(Array.from(match.content ?? "")).toHaveLength(12);
    }

    const fullContent = parseJson<SpecResultJson>(
      runCli(root, [
        "spec",
        "match",
        "packages/api/src/router.ts",
        "--content",
        "--json",
      ]).stdout,
    );
    expect(fullContent.matches[0]).toMatchObject({
      truncated: false,
      content: expect.stringContaining("Exact router body."),
    });
    expect(fullContent.matches[1]?.content).toContain("API body.");
    expect(fullContent.matches[2]?.content).toContain("Wide body.");

    const absoluteInput = path.join(
      root,
      "packages",
      "api",
      "src",
      "router.ts",
    );
    const absolute = parseJson<SpecResultJson>(
      runCli(root, ["spec", "match", absoluteInput, "--json"]).stdout,
    );
    expect(absolute.matches.map((match) => match.relPath)).toEqual(
      content.matches.map((match) => match.relPath),
    );

    const human = runCli(root, [
      "spec",
      "match",
      "packages/api/src/router.ts",
      "--content",
    ]);
    expect(human.status).toBe(0);
    expect(human.stdout).toContain(
      ".trellis/spec/api/exact.md — Exact router rules",
    );
    expect(human.stdout).toContain("Exact router body.");
    expect(human.stderr).toContain("warning: invalid glob");
    expect(human.stdout).not.toContain("invalid glob");

    const truncatedHuman = runCli(root, [
      "spec",
      "match",
      "packages/api/src/router.ts",
      "--content",
      "--max-chars",
      "12",
    ]);
    expect(truncatedHuman.status).toBe(0);
    expect(truncatedHuman.stdout).toContain(
      ".trellis/spec/api/exact.md — Exact router rules (truncated)",
    );
    expect(truncatedHuman.stdout).not.toContain("Exact router body.");

    const noMatches = runCli(root, ["spec", "match", "docs/readme.md"]);
    expect(noMatches.status, noMatches.stderr).toBe(0);
    expect(noMatches.stdout).toContain("No spec files match");

    const badMax = runCli(root, [
      "spec",
      "match",
      "packages/api/src/router.ts",
      "--max-chars",
      "0",
    ]);
    expect(badMax.status).not.toBe(0);
    expect(badMax.stdout).toBe("");
    expect(badMax.stderr).toContain("positive integer");

    const badMaxText = runCli(root, [
      "spec",
      "match",
      "packages/api/src/router.ts",
      "--max-chars",
      "abc",
    ]);
    expect(badMaxText.status).not.toBe(0);
    expect(badMaxText.stderr).toContain("positive integer");

    const missingFiles = runCli(root, ["spec", "match"]);
    expect(missingFiles.status).not.toBe(0);
    expect(missingFiles.stderr).not.toBe("");

    const traversal = runCli(root, ["spec", "match", "../outside.ts"]);
    expect(traversal.status).not.toBe(0);
    expect(traversal.stdout).toBe("");
    expect(traversal.stderr).toContain("escapes the repository");
  }, 30_000);

  it("task lifecycle create -> list -> get -> start -> pause -> finish -> archive", () => {
    const root = createProjectFixture();

    const createdResult = runCli(root, [
      "task",
      "create",
      "Native CLI Fixture",
      "--description",
      "Exercise the native task lifecycle",
      "--slug",
      "native-cli-fixture",
      "--workflow",
      "kettu",
      "--package",
      "cli",
      "--priority",
      "P1",
      "--assignee",
      "alice",
      "--context-id",
      "ctx-1",
      "--json",
    ]);
    expect(createdResult.status, createdResult.stderr).toBe(0);
    const created = parseJson<TaskDetailsJson>(createdResult.stdout);
    expect(created).toMatchObject({
      slug: "native-cli-fixture",
      title: "Native CLI Fixture",
      description: "Exercise the native task lifecycle",
      status: "planning",
      source: "local",
      archived: false,
    });
    expect(created.dirName).toMatch(/^\d{2}-\d{2}-native-cli-fixture$/u);
    expect(created.record).toMatchObject({
      id: "native-cli-fixture",
      title: "Native CLI Fixture",
      status: "planning",
      priority: "P1",
      package: "cli",
      assignee: "alice",
      creator: "fixture-dev",
      workflow: "kettu",
    });
    expect(created.docs["prd.md"]?.exists).toBe(true);
    expect(created.docs["prd.md"]?.path).toBe(path.join(created.taskDir, "prd.md"));
    expect(fs.readFileSync(path.join(created.taskDir, "prd.md"), "utf-8")).toContain(
      "Exercise the native task lifecycle",
    );
    const sessionFile = path.join(
      root,
      ".trellis",
      ".runtime",
      "sessions",
      "ctx-1.json",
    );
    expect(parseJson<Record<string, unknown>>(fs.readFileSync(sessionFile, "utf-8")).current_task).toBe(
      created.relativePath,
    );

    const listJson = runCli(root, ["task", "list", "--json"]);
    expect(listJson.status, listJson.stderr).toBe(0);
    expect(listJson.stdout.trimStart().startsWith("[")).toBe(true);
    const listed = parseJson<TaskSummaryJson[]>(listJson.stdout);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      slug: "native-cli-fixture",
      status: "planning",
      source: "local",
    });
    const byStatus = parseJson<TaskSummaryJson[]>(
      runCli(root, ["task", "list", "--status", "in_progress", "--json"]).stdout,
    );
    expect(byStatus).toEqual([]);
    const humanList = runCli(root, ["task", "list"]);
    expect(humanList.status, humanList.stderr).toBe(0);
    expect(humanList.stdout).toContain(
      "native-cli-fixture [planning] (local) — Native CLI Fixture",
    );

    fs.writeFileSync(
      path.join(created.taskDir, "design.md"),
      "# Design\n\nDesign details.\n",
      "utf-8",
    );
    const got = runCli(root, [
      "task",
      "get",
      "native-cli-fixture",
      "--docs",
      "--json",
    ]);
    expect(got.status, got.stderr).toBe(0);
    const details = parseJson<TaskDetailsJson>(got.stdout);
    expect(details.docs["prd.md"]?.content).toContain("Exercise the native task lifecycle");
    expect(details.docs["design.md"]).toMatchObject({
      exists: true,
      content: "# Design\n\nDesign details.\n",
    });
    expect(details.docs["implement.md"]?.exists).toBe(false);
    const gotWithoutDocs = parseJson<TaskDetailsJson>(
      runCli(root, ["task", "get", "native-cli-fixture", "--json"]).stdout,
    );
    expect(gotWithoutDocs.docs["prd.md"]?.exists).toBe(true);
    expect(gotWithoutDocs.docs["prd.md"]?.content).toBeUndefined();
    const humanGet = runCli(root, ["task", "get", "native-cli-fixture"]);
    expect(humanGet.status, humanGet.stderr).toBe(0);
    expect(humanGet.stdout).toContain("Task: native-cli-fixture");
    expect(humanGet.stdout).toContain("Status: planning");
    expect(humanGet.stdout).toContain("prd.md: present");

    const started = runCli(root, [
      "task",
      "start",
      "native-cli-fixture",
      "--context-id",
      "ctx-1",
      "--json",
    ]);
    expect(started.status, started.stderr).toBe(0);
    expect(parseJson<TaskSummaryJson>(started.stdout).status).toBe("in_progress");
    expect(
      parseJson<Record<string, unknown>>(
        fs.readFileSync(path.join(created.taskDir, "task.json"), "utf-8"),
      ).status,
    ).toBe("in_progress");

    const pausedHuman = runCli(root, [
      "task",
      "pause",
      "native-cli-fixture",
      "--context-id",
      "ctx-1",
    ]);
    expect(pausedHuman.status, pausedHuman.stderr).toBe(0);
    expect(pausedHuman.stdout).toContain("paused; status: in_progress");
    const ctx1Session = parseJson<Record<string, unknown>>(
      fs.readFileSync(
        sessionFile,
        "utf-8",
      ),
    );
    expect(ctx1Session.current_task).toBeNull();
    expect(
      parseJson<Record<string, unknown>>(
        fs.readFileSync(path.join(created.taskDir, "task.json"), "utf-8"),
      ).status,
    ).toBe("in_progress");

    const resumedHuman = runCli(root, ["task", "start", "native-cli-fixture"]);
    expect(resumedHuman.status, resumedHuman.stderr).toBe(0);
    expect(resumedHuman.stdout).toContain("started; status: in_progress");
    expect(
      parseJson<Record<string, unknown>>(fs.readFileSync(sessionFile, "utf-8")).current_task,
    ).toBeNull();

    const startForFinish = runCli(root, [
      "task",
      "start",
      "native-cli-fixture",
      "--context-id",
      "ctx-2",
      "--json",
    ]);
    expect(startForFinish.status, startForFinish.stderr).toBe(0);
    expect(parseJson<TaskSummaryJson>(startForFinish.stdout).status).toBe("in_progress");
    const ctx2SessionFile = path.join(
      root,
      ".trellis",
      ".runtime",
      "sessions",
      "ctx-2.json",
    );
    expect(
      parseJson<Record<string, unknown>>(fs.readFileSync(ctx2SessionFile, "utf-8")).current_task,
    ).toBe(created.relativePath);

    const finished = runCli(root, [
      "task",
      "finish",
      "native-cli-fixture",
      "--context-id",
      "ctx-2",
      "--json",
    ]);
    expect(finished.status, finished.stderr).toBe(0);
    const finishedTask = parseJson<TaskSummaryJson>(finished.stdout);
    expect(finishedTask.status).toBe("in_progress");
    expect(finishedTask.record.completedAt).toBeNull();
    expect(
      parseJson<Record<string, unknown>>(fs.readFileSync(ctx2SessionFile, "utf-8")).current_task,
    ).toBeNull();
    expect(
      parseJson<Record<string, unknown>>(
        fs.readFileSync(path.join(created.taskDir, "task.json"), "utf-8"),
      ),
    ).toMatchObject({ status: "in_progress", completedAt: null });

    const journal = runCli(root, [
      "journal",
      "add",
      "--title",
      "Native CLI shipped",
      "--summary",
      "Lifecycle passed.",
      "--task",
      "native-cli-fixture",
      "--json",
    ]);
    expect(journal.status, journal.stderr).toBe(0);

    const archivedHuman = runCli(root, ["task", "archive", "native-cli-fixture"]);
    expect(archivedHuman.status, archivedHuman.stderr).toBe(0);
    expect(archivedHuman.stdout).toContain("Archived task native-cli-fixture");
    expect(fs.existsSync(created.taskDir)).toBe(false);
    expect(fs.existsSync(path.join(root, ".git"))).toBe(false);

    const activeAfterArchive = parseJson<TaskSummaryJson[]>(
      runCli(root, ["task", "list", "--json"]).stdout,
    );
    expect(activeAfterArchive).toEqual([]);
    const archivedJson = runCli(root, ["task", "list", "--archived", "--json"]);
    expect(archivedJson.status, archivedJson.stderr).toBe(0);
    const archived = parseJson<TaskSummaryJson[]>(archivedJson.stdout);
    expect(archived).toHaveLength(1);
    expect(archived[0]).toMatchObject({
      slug: "native-cli-fixture",
      archived: true,
      status: "completed",
      source: "local",
      record: { completedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/u) },
    });
    expect(archived[0]?.relativePath).toMatch(
      /^\.trellis\/tasks\/archive\/\d{4}-\d{2}\/\d{2}-\d{2}-native-cli-fixture$/u,
    );
    const archivedHumanList = runCli(root, ["task", "list", "--archived"]);
    expect(archivedHumanList.status, archivedHumanList.stderr).toBe(0);
    expect(archivedHumanList.stdout).toContain(
      "native-cli-fixture [completed] (local) [archived]",
    );
    expect(
      parseJson<Record<string, unknown>>(
        fs.readFileSync(sessionFile, "utf-8"),
      ).current_task,
    ).toBeNull();
  }, 30_000);

  it("uses TRELLIS_CONTEXT_ID for create/start/pause/finish and preserves non-planning status", () => {
    const root = createProjectFixture();
    const env = { TRELLIS_CONTEXT_ID: "env-ctx" };
    const createResult = runCli(root, [
      "task",
      "create",
      "Env Context Task",
      "--description",
      "Uses environment context fallback",
      "--slug",
      "env-context",
      "--json",
    ], env);
    expect(createResult.status, createResult.stderr).toBe(0);
    const created = parseJson<TaskDetailsJson>(createResult.stdout);
    const sessionFile = path.join(
      root,
      ".trellis",
      ".runtime",
      "sessions",
      "env-ctx.json",
    );
    expect(
      parseJson<Record<string, unknown>>(fs.readFileSync(sessionFile, "utf-8")).current_task,
    ).toBe(created.relativePath);

    const started = runCli(root, [
      "task",
      "start",
      "env-context",
      "--json",
    ], env);
    expect(started.status, started.stderr).toBe(0);
    expect(parseJson<TaskSummaryJson>(started.stdout).status).toBe("in_progress");
    expect(
      parseJson<Record<string, unknown>>(fs.readFileSync(sessionFile, "utf-8")).current_task,
    ).toBe(created.relativePath);

    const taskFile = path.join(created.taskDir, "task.json");
    const record = parseJson<Record<string, unknown>>(fs.readFileSync(taskFile, "utf-8"));
    fs.writeFileSync(
      taskFile,
      JSON.stringify({ ...record, status: "review" }, null, 2) + "\n",
      "utf-8",
    );
    const reviewRaw = fs.readFileSync(taskFile, "utf-8");
    const restarted = runCli(root, [
      "task",
      "start",
      "env-context",
      "--json",
    ], env);
    expect(restarted.status, restarted.stderr).toBe(0);
    expect(parseJson<TaskSummaryJson>(restarted.stdout).status).toBe("review");
    expect(fs.readFileSync(taskFile, "utf-8")).toBe(reviewRaw);
    expect(
      parseJson<Record<string, unknown>>(fs.readFileSync(sessionFile, "utf-8")).current_task,
    ).toBe(created.relativePath);

    const finished = runCli(root, [
      "task",
      "finish",
      "env-context",
      "--json",
    ], env);
    expect(finished.status, finished.stderr).toBe(0);
    expect(parseJson<TaskSummaryJson>(finished.stdout).status).toBe("review");
    expect(
      parseJson<Record<string, unknown>>(fs.readFileSync(sessionFile, "utf-8")).current_task,
    ).toBeNull();

    const paused = runCli(root, [
      "task",
      "pause",
      "env-context",
      "--json",
    ], env);
    expect(paused.status, paused.stderr).toBe(0);
    expect(parseJson<TaskSummaryJson>(paused.stdout).status).toBe("review");
    expect(
      parseJson<Record<string, unknown>>(fs.readFileSync(sessionFile, "utf-8")).current_task,
    ).toBeNull();
    expect(fs.readFileSync(taskFile, "utf-8")).toBe(reviewRaw);
  }, 30_000);

  it("keeps --json output pure when a newer CLI update notice exists", () => {
    const root = createProjectFixture();
    writeFixtureFile(root, ".trellis/.version", "0.0.1\n");

    const contextResult = runCli(root, ["context", "--json"]);
    expect(contextResult.status, contextResult.stderr).toBe(0);
    expect(contextResult.stdout).not.toContain("Trellis update available");
    expect(() => parseJson<ProjectContextJson>(contextResult.stdout)).not.toThrow();

    const specResult = runCli(root, [
      "spec",
      "match",
      "packages/api/src/router.ts",
      "--json",
    ]);
    expect(specResult.status, specResult.stderr).toBe(0);
    expect(specResult.stdout).not.toContain("Trellis update available");
    expect(parseJson<SpecResultJson>(specResult.stdout).matches).toHaveLength(3);

    const listResult = runCli(root, ["task", "list", "--json"]);
    expect(listResult.status, listResult.stderr).toBe(0);
    expect(listResult.stdout).not.toContain("Trellis update available");
    expect(parseJson<TaskSummaryJson[]>(listResult.stdout)).toEqual([]);

    const human = runCli(root, ["context"]);
    expect(human.status, human.stderr).toBe(0);
    expect(human.stdout).not.toContain("Trellis update available");
    expect(human.stderr).toContain("Trellis update available");
  }, 30_000);

  it("accepts spec match paths through a symlinked repository alias", () => {
    const root = createProjectFixture();
    const aliasParent = makeTempRoot("trellis-spec-alias-");
    const alias = path.join(aliasParent, "repo-alias");
    fs.symlinkSync(root, alias, process.platform === "win32" ? "junction" : "dir");
    const logicalFile = path.join(alias, "packages", "api", "src", "router.ts");
    const result = runCli(alias, [
      "spec",
      "match",
      logicalFile,
      "--json",
    ]);
    expect(result.status, result.stderr).toBe(0);
    expect(parseJson<SpecResultJson>(result.stdout).matches.map((match) => match.relPath)).toEqual([
      ".trellis/spec/api/exact.md",
      ".trellis/spec/api/api.md",
      ".trellis/spec/api/wide.md",
    ]);
    const escape = runCli(alias, ["spec", "match", "../outside.ts"]);
    expect(escape.status).not.toBe(0);
    expect(escape.stderr).toContain("escapes the repository");
  }, 30_000);

  it("task human create output and error exit codes for invalid or missing tasks", () => {
    const root = createProjectFixture();
    const humanCreate = runCli(root, [
      "task",
      "create",
      "Human Created Task",
      "--description",
      "Created without --json",
      "--slug",
      "human-created",
    ]);
    expect(humanCreate.status, humanCreate.stderr).toBe(0);
    expect(humanCreate.stdout).toContain("Created task human-created");
    const listed = parseJson<TaskSummaryJson[]>(
      runCli(root, ["task", "list", "--json"]).stdout,
    );
    expect(listed.map((task) => task.slug)).toEqual(["human-created"]);

    const missing = runCli(root, ["task", "get", "does-not-exist"]);
    expect(missing.status).not.toBe(0);
    expect(missing.stdout).toBe("");
    expect(missing.stderr).toContain("Task not found: does-not-exist");

    const traversalGet = runCli(root, ["task", "get", "../escape"]);
    expect(traversalGet.status).not.toBe(0);
    expect(traversalGet.stderr).toContain("Invalid task reference");

    const traversalCreate = runCli(root, [
      "task",
      "create",
      "Bad Slug",
      "--description",
      "x",
      "--slug",
      "../bad",
    ]);
    expect(traversalCreate.status).not.toBe(0);
    expect(traversalCreate.stderr).toContain("Invalid task slug");

    const missingSlug = runCli(root, [
      "task",
      "create",
      "Missing Slug",
      "--description",
      "x",
    ]);
    expect(missingSlug.status).not.toBe(0);
    expect(missingSlug.stderr).toContain("--slug");

    const duplicate = runCli(root, [
      "task",
      "create",
      "Duplicate",
      "--description",
      "x",
      "--slug",
      "human-created",
    ]);
    expect(duplicate.status).not.toBe(0);
    expect(duplicate.stderr).toContain("already exists");

    const missingStart = runCli(root, ["task", "start", "does-not-exist"]);
    expect(missingStart.status).not.toBe(0);
    expect(missingStart.stderr).toContain("Task not found");

    const missingArchive = runCli(root, ["task", "archive", "does-not-exist"]);
    expect(missingArchive.status).not.toBe(0);
    expect(missingArchive.stderr).toContain("Task not found");

    const invalidContext = runCli(root, [
      "task",
      "start",
      "human-created",
      "--context-id",
      "../escape",
    ]);
    expect(invalidContext.status).not.toBe(0);
    expect(invalidContext.stderr).toContain("Invalid context ID");
  }, 30_000);

  it("journal add appends entries, updates index.md and validates inputs", () => {
    const root = createProjectFixture();
    const jsonResult = runCli(root, [
      "journal",
      "add",
      "--title",
      "Ship | fixture",
      "--summary",
      "Added native CLI coverage.",
      "--commits",
      "abc123, def456",
      "--task",
      "native-cli-fixture",
      "--json",
    ]);
    expect(jsonResult.status, jsonResult.stderr).toBe(0);
    const entry = parseJson<JournalResultJson>(jsonResult.stdout);
    expect(entry).toMatchObject({
      developer: "fixture-dev",
      session: 1,
      rotated: false,
    });
    expect(entry.journalPath).toBe(
      path.join(root, ".trellis", "workspace", "fixture-dev", "journal-1.md"),
    );
    expect(entry.indexPath).toBe(
      path.join(root, ".trellis", "workspace", "fixture-dev", "index.md"),
    );
    const journal = fs.readFileSync(entry.journalPath, "utf-8");
    expect(journal).toContain("## Session 1: Ship | fixture");
    expect(journal).toContain("**Task**: native-cli-fixture");
    expect(journal).toContain("abc123, def456");
    expect(journal).toContain("Added native CLI coverage.");
    const index = fs.readFileSync(entry.indexPath, "utf-8");
    expect(index).toContain("**Total Sessions**: 1");
    expect(index).toContain("journal-1.md");
    expect(index).toContain("Ship \\| fixture");
    expect(index).toContain("abc123, def456");

    const human = runCli(root, [
      "journal",
      "add",
      "--title",
      "Second entry",
      "--summary",
      "More work.",
    ]);
    expect(human.status, human.stderr).toBe(0);
    expect(human.stdout).toContain("Recorded session 2 for fixture-dev");
    expect(human.stdout).toContain(".trellis/workspace/fixture-dev/journal-1.md");
    expect(human.stdout).toContain(".trellis/workspace/fixture-dev/index.md");
    const updatedIndex = fs.readFileSync(entry.indexPath, "utf-8");
    expect(updatedIndex).toContain("**Total Sessions**: 2");
    expect(updatedIndex).toContain("Second entry");

    const otherDev = runCli(root, [
      "journal",
      "add",
      "--title",
      "Other dev entry",
      "--summary",
      "Separate workspace.",
      "--developer",
      "second-dev",
    ]);
    expect(otherDev.status, otherDev.stderr).toBe(0);
    expect(otherDev.stdout).toContain("Recorded session 1 for second-dev");
    expect(
      fs.existsSync(
        path.join(root, ".trellis", "workspace", "second-dev", "index.md"),
      ),
    ).toBe(true);

    const missingTitle = runCli(root, ["journal", "add", "--summary", "x"]);
    expect(missingTitle.status).not.toBe(0);
    expect(missingTitle.stderr).toContain("--title");

    const emptySummary = runCli(root, [
      "journal",
      "add",
      "--title",
      "Empty summary",
      "--summary",
      "   ",
    ]);
    expect(emptySummary.status).not.toBe(0);
    expect(emptySummary.stdout).toBe("");
    expect(emptySummary.stderr).toContain("required");

    const badDeveloper = runCli(root, [
      "journal",
      "add",
      "--title",
      "Bad developer",
      "--summary",
      "x",
      "--developer",
      "../escape",
    ]);
    expect(badDeveloper.status).not.toBe(0);
    expect(badDeveloper.stderr).toContain("Invalid developer");

    const badTask = runCli(root, [
      "journal",
      "add",
      "--title",
      "Bad task",
      "--summary",
      "x",
      "--task",
      "../escape",
    ]);
    expect(badTask.status).not.toBe(0);
    expect(badTask.stderr).toContain("Invalid task reference");
  }, 30_000);

  it("reads main-worktree tasks and developer config from a linked git worktree", () => {
    const base = makeTempRoot("trellis-native-worktree-");
    const main = path.join(base, "main");
    const linked = path.join(base, "linked");
    fs.mkdirSync(main);

    writeFixtureFile(main, ".trellis/workflow.md", WORKFLOW_MD);
    writeFixtureFile(main, ".trellis/workflows/kettu.md", KETTU_WORKFLOW_MD);
    writeFixtureFile(main, ".trellis/spec/index.md", "# Specs\n");
    writeFixtureFile(main, ".trellis/spec/guides/index.md", "# Guides\n");
    writeFixtureFile(
      main,
      ".trellis/spec/api/rules.md",
      [
        "---",
        "description: API rules",
        "paths:",
        "  - packages/api/**",
        "---",
        "# API Rules",
        "",
        "Committed spec body.",
        "",
      ].join("\n"),
    );
    runGit(main, ["init", "--quiet"]);
    runGit(main, ["add", "-A"]);
    runGit(main, ["commit", "--quiet", "-m", "seed"]);
    runGit(main, ["worktree", "add", "--quiet", "--detach", linked, "HEAD"]);

    // Uncommitted developer config and task live only in the main checkout.
    writeFixtureFile(
      main,
      ".trellis/.developer",
      "name=main-dev\nworkflow=kettu\n",
    );
    const create = runCli(main, [
      "task",
      "create",
      "Worktree Task",
      "--description",
      "Lives only in the main checkout",
      "--slug",
      "worktree-task",
      "--json",
    ]);
    expect(create.status, create.stderr).toBe(0);
    const created = parseJson<TaskDetailsJson>(create.stdout);
    expect(fs.existsSync(path.join(linked, ".trellis", "tasks", created.dirName))).toBe(
      false,
    );

    const contextJson = runCli(linked, ["context", "--json"]);
    expect(contextJson.status, contextJson.stderr).toBe(0);
    const context = parseJson<ProjectContextJson>(contextJson.stdout);
    expect(context.repoRoot).toBe(linked);
    expect(context.mainWorktreeRoot).toBe(main);
    expect(context.isLinkedWorktree).toBe(true);
    expect(context.developer).toBe("main-dev");
    expect(context.effectiveWorkflow).toMatchObject({
      id: "kettu",
      source: "developer",
      path: path.join(linked, ".trellis", "workflows", "kettu.md"),
    });
    expect(context.tasks).toMatchObject([
      {
        slug: "worktree-task",
        title: "Worktree Task",
        status: "planning",
        source: "main-worktree",
      },
    ]);
    expect(context.specPackages.map((specPackage) => specPackage.name)).toEqual([
      ".",
      "guides",
    ]);

    const taskContextResult = runCli(linked, [
      "context",
      "--task",
      "worktree-task",
      "--status",
      "in_progress",
      "--json",
    ]);
    expect(taskContextResult.status, taskContextResult.stderr).toBe(0);
    const taskContext = parseJson<ProjectContextJson>(taskContextResult.stdout);
    expect(taskContext.activeTask).toMatchObject({
      slug: "worktree-task",
      status: "planning",
      source: "main-worktree",
    });
    expect(taskContext.workflowState).toBe("Kettu in-progress guidance.");

    const listJson = runCli(linked, ["task", "list", "--json"]);
    expect(listJson.status, listJson.stderr).toBe(0);
    const listed = parseJson<TaskSummaryJson[]>(listJson.stdout);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      slug: "worktree-task",
      source: "main-worktree",
      status: "planning",
    });

    const got = runCli(linked, [
      "task",
      "get",
      "worktree-task",
      "--docs",
      "--json",
    ]);
    expect(got.status, got.stderr).toBe(0);
    const details = parseJson<TaskDetailsJson>(got.stdout);
    expect(details.source).toBe("main-worktree");
    expect(details.taskDir).toBe(path.join(main, ".trellis", "tasks", created.dirName));
    expect(details.docs["prd.md"]?.content).toContain(
      "Lives only in the main checkout",
    );

    const started = runCli(linked, [
      "task",
      "start",
      "worktree-task",
      "--context-id",
      "wt-ctx",
      "--json",
    ]);
    expect(started.status, started.stderr).toBe(0);
    expect(parseJson<TaskSummaryJson>(started.stdout).status).toBe("in_progress");
    const session = parseJson<Record<string, unknown>>(
      fs.readFileSync(
        path.join(linked, ".trellis", ".runtime", "sessions", "wt-ctx.json"),
        "utf-8",
      ),
    );
    expect(session.current_task).toBe(created.relativePath);
    const byContext = parseJson<ProjectContextJson>(
      runCli(linked, ["context", "--context-id", "wt-ctx", "--json"]).stdout,
    );
    expect(byContext.activeTask).toMatchObject({
      slug: "worktree-task",
      status: "in_progress",
    });
    expect(byContext.workflowState).toBe("Kettu in-progress guidance.");
  }, 30_000);
});
