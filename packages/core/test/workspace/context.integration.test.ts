import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { HostAdapter } from "../../src/host/index.js";
import { createTask, updateTaskStatus } from "../../src/task/index.js";
import {
  extractWorkflowStateBlock,
  getDeveloper,
  getProjectContext,
  isHostWorkflowRoutingEnabled,
  readWorkspaceSetting,
  resolveEffectiveWorkflow,
} from "../../src/workspace/index.js";

describe("workspace workflows and project context", () => {
  let root: string;

  function write(relative: string, body: string): void {
    const file = path.join(root, ".trellis", relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  }

  beforeEach(() => {
    root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "trellis-context-")));
    write(".developer", "name=local\nworkflow=personal\n");
    write("config.yaml", "default_workflow: 'team' # active\nother:\n  default_workflow: ignored\n");
    write("workflows/personal.md", "# Personal\n");
    write("workflows/team.md", "# Team\n");
    write("workflows/pinned.md", [
      "# Pinned", "", "## Phase Index", "", "### Implement", "", "[workflow-state:in_progress]",
      "Run checks.", "[/workflow-state:in_progress]", "", "## Another section",
    ].join("\n"));
    write("workflow.md", "[workflow-state:no_task]\nChoose a task.\n[/workflow-state:no_task]\n");
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("resolves pinned, env, personal, team, host and global workflows in order", () => {
    write("workflows/env-wf.md", "# Env\n");
    write("workflows/kettu.md", "# Kettu\n");
    const task = createTask(root, { title: "Task", description: "Testing", slug: "example", workflow: "pinned" });
    expect(resolveEffectiveWorkflow(root, { taskDir: task.taskDir, env: { TRELLIS_WORKFLOW: "env-wf", KETTU_MCP_SESSION: "1" } })).toMatchObject({
      source: "task", id: "pinned", phaseIndex: expect.stringContaining("### Implement"),
    });
    expect(resolveEffectiveWorkflow(root, { taskWorkflow: "../other", env: { TRELLIS_WORKFLOW: "env-wf", KETTU_MCP_SESSION: "1" } })).toMatchObject({
      source: "env", id: "env-wf", warnings: [expect.stringContaining("Invalid task workflow")],
    });
    expect(resolveEffectiveWorkflow(root, { taskWorkflow: "missing", env: { KETTU_MCP_SESSION: "1" } })).toMatchObject({
      source: "developer", id: "personal", warnings: [expect.stringContaining("Task workflow is missing")],
    });
    fs.unlinkSync(path.join(root, ".trellis", "workflows", "personal.md"));
    expect(resolveEffectiveWorkflow(root, { taskWorkflow: "missing", env: { KETTU_MCP_SESSION: "1" } })).toMatchObject({
      source: "config", id: "team", warnings: [expect.stringContaining("Task workflow is missing")],
    });
    fs.unlinkSync(path.join(root, ".trellis", "workflows", "team.md"));
    expect(resolveEffectiveWorkflow(root, { env: { KETTU_MCP_SESSION: "1" } })).toMatchObject({
      source: "host", id: "kettu", path: path.join(root, ".trellis", "workflows", "kettu.md"), warnings: [],
    });
    expect(resolveEffectiveWorkflow(root, { env: {} })).toMatchObject({ source: "global", id: null, warnings: [] });
    expect(() => resolveEffectiveWorkflow(root, { taskDir: ".." })).toThrow(/outside Trellis tasks/u);
  });

  it("suppresses host auto-routing when explicit layers select native without native.md", () => {
    write(".developer", "name=local\n");
    write("config.yaml", "host_workflow_routing: true\n");
    write("workflows/kettu.md", "# Kettu\n");
    const globalPath = path.join(root, ".trellis", "workflow.md");
    const kettuEnv = { KETTU_MCP_SESSION: "1" };

    expect(resolveEffectiveWorkflow(root, { taskWorkflow: "native", env: kettuEnv })).toMatchObject({
      source: "task", id: "native", path: globalPath, warnings: [],
    });
    expect(resolveEffectiveWorkflow(root, { env: { ...kettuEnv, TRELLIS_WORKFLOW: "native" } })).toMatchObject({
      source: "env", id: "native", path: globalPath, warnings: [],
    });
    write(".developer", "name=local\nworkflow=native\n");
    expect(resolveEffectiveWorkflow(root, { env: kettuEnv })).toMatchObject({
      source: "developer", id: "native", path: globalPath, warnings: [],
    });
    write(".developer", "name=local\n");
    write("config.yaml", "default_workflow: native\n");
    expect(resolveEffectiveWorkflow(root, { env: kettuEnv })).toMatchObject({
      source: "config", id: "native", path: globalPath, warnings: [],
    });
  });

  it("honors host_workflow_routing config, env override, fallback content and custom adapters", () => {
    write(".developer", "name=local\n");
    write("config.yaml", "host_workflow_routing: false # disabled\n");
    expect(readWorkspaceSetting(root, "host_workflow_routing")).toBe("false");
    expect(isHostWorkflowRoutingEnabled(root, {})).toBe(false);
    expect(isHostWorkflowRoutingEnabled(root, { TRELLIS_HOST_WORKFLOW_ROUTING: "1" })).toBe(true);
    expect(isHostWorkflowRoutingEnabled(root, { TRELLIS_HOST_WORKFLOW_ROUTING: "yes" })).toBe(true);
    expect(isHostWorkflowRoutingEnabled(root, { TRELLIS_HOST_WORKFLOW_ROUTING: "on" })).toBe(true);
    expect(isHostWorkflowRoutingEnabled(root, { TRELLIS_HOST_WORKFLOW_ROUTING: "0" })).toBe(false);
    expect(isHostWorkflowRoutingEnabled(root, { TRELLIS_HOST_WORKFLOW_ROUTING: "no" })).toBe(false);
    expect(isHostWorkflowRoutingEnabled(root, { TRELLIS_HOST_WORKFLOW_ROUTING: "off" })).toBe(false);

    const kettuEnv = { KETTU_MCP_SESSION: "1" };
    expect(resolveEffectiveWorkflow(root, {
      env: kettuEnv,
      fallbackWorkflowContent: () => "# Bundled Kettu\n",
    })).toMatchObject({ source: "global", id: null });

    expect(resolveEffectiveWorkflow(root, {
      env: { ...kettuEnv, TRELLIS_HOST_WORKFLOW_ROUTING: "true" },
      fallbackWorkflowContent: (id) => (id === "kettu" ? "# Bundled Kettu\n\n## Phase Index\nBundled phase.\n" : null),
    })).toMatchObject({
      source: "host",
      id: "kettu",
      path: "bundled:host/kettu",
      content: expect.stringContaining("# Bundled Kettu"),
      phaseIndex: "Bundled phase.",
    });

    const customAdapter: HostAdapter = {
      id: "acme",
      name: "Acme IDE",
      defaultWorkflowId: "acme",
      detect: (env) => (env.ACME_SESSION === "1" ? { detectedBy: "ACME_SESSION=1" } : null),
      formatSessionHint: (cliBin) => `Host: Acme (${cliBin})`,
    };
    write("workflows/acme.md", "# Acme\n");
    write("config.yaml", "host_workflow_routing: true\n");
    expect(getProjectContext(root, {
      env: { ACME_SESSION: "1" },
      hostAdapters: [customAdapter],
      cliBin: "trellis-custom",
    })).toMatchObject({
      host: {
        id: "acme",
        name: "Acme IDE",
        detectedBy: "ACME_SESSION=1",
        defaultWorkflowId: "acme",
      },
      isKettuHost: false,
      hostHint: "Host: Acme (trellis-custom)",
      effectiveWorkflow: { source: "host", id: "acme" },
    });
  });

  it("falls back to main worktree .trellis/workflows/<id>.md in linked git worktrees", () => {
    const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "trellis-wt-wf-")));
    const main = path.join(tmp, "main");
    const linked = path.join(tmp, "linked");
    try {
      fs.mkdirSync(main);
      const git = (...args: string[]): string => execFileSync("git", [
        "-c", "user.name=Test", "-c", "user.email=test@example.test",
        "-c", "commit.gpgsign=false", ...args,
      ], { cwd: main, stdio: ["ignore", "pipe", "pipe"], encoding: "utf-8" }).trim();
      git("init", "--quiet");
      const seed = git("commit-tree", git("write-tree"), "-m", "seed");
      git("update-ref", "HEAD", seed);
      git("worktree", "add", "--quiet", "--detach", linked, seed);

      const writeAt = (checkout: string, rel: string, content: string): void => {
        const file = path.join(checkout, ".trellis", rel);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content);
      };
      writeAt(main, "workflow.md", "# Main Global\n");
      writeAt(main, "workflows/kettu.md", "# Main Kettu\n");
      writeAt(linked, "workflow.md", "# Linked Global\n");

      expect(resolveEffectiveWorkflow(linked, { env: { KETTU_MCP_SESSION: "1" } })).toMatchObject({
        source: "host",
        id: "kettu",
        path: path.join(main, ".trellis", "workflows", "kettu.md"),
        content: "# Main Kettu\n",
      });

      writeAt(linked, "workflows/kettu.md", "# Linked Kettu\n");
      expect(resolveEffectiveWorkflow(linked, { env: { KETTU_MCP_SESSION: "1" } })).toMatchObject({
        source: "host",
        id: "kettu",
        path: path.join(linked, ".trellis", "workflows", "kettu.md"),
        content: "# Linked Kettu\n",
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("loads the last nonempty workflow-state block for an exact status", () => {
    const markdown = [
      "[workflow-state:review]", "First", "[/workflow-state:review]",
      "[workflow-state:review-extra]", "Other", "[/workflow-state:review-extra]",
      "[workflow-state:review]", "Last", "[/workflow-state:review]",
    ].join("\r\n");
    expect(extractWorkflowStateBlock(markdown, "review")).toBe("Last");
    expect(extractWorkflowStateBlock(markdown, "review-extra")).toBe("Other");
    expect(extractWorkflowStateBlock(markdown, "planning")).toBeNull();
  });

  it("uses explicit and session task context, host env, and the first two spec index levels", () => {
    write("spec/index.md", "# Specs");
    write("spec/guides/index.md", "# Guides");
    write("spec/core/backend/index.md", "# Core backend");
    write("spec/core/backend/deeper/index.md", "# Too deep");
    const task = createTask(root, { title: "Task", description: "Testing", slug: "example", workflow: "pinned" });
    updateTaskStatus(root, task.slug, "in_progress", { contextId: "context-a" });
    expect(getProjectContext(root, { env: {
      KETTU_MCP_SESSION: "1", TRELLIS_DEVELOPER: "env-dev", TRELLIS_CONTEXT_ID: "context-a",
    } })).toMatchObject({
      repoRoot: root, mainWorktreeRoot: null, isLinkedWorktree: false, isKettuHost: true,
      host: {
        id: "kettu",
        name: "Kettu",
        detectedBy: "KETTU_MCP_SESSION=1",
        defaultWorkflowId: "kettu",
      },
      hostHint: expect.stringContaining("Host: Kettu"),
      developer: "env-dev", activeTask: { slug: task.slug }, effectiveWorkflow: { id: "pinned" },
      workflowState: "Run checks.", tasks: [{ slug: task.slug }],
      specPackages: [
        { name: ".", indexPath: ".trellis/spec/index.md", layers: [] },
        { name: "core", indexPath: null, layers: [{ name: "backend", indexPath: ".trellis/spec/core/backend/index.md" }] },
        { name: "guides", indexPath: ".trellis/spec/guides/index.md", layers: [] },
      ],
    });
    expect(getProjectContext(root, { env: { KETTU_MCP_SESSION: "true" }, taskRef: task.dirName, status: "review" }))
      .toMatchObject({
        isKettuHost: false,
        host: { id: "standalone", name: "Standalone", detectedBy: null, defaultWorkflowId: null },
        hostHint: null,
        developer: "local",
        activeTask: { slug: task.slug },
        workflowState: null,
      });
    expect(getDeveloper(root, { TRELLIS_DEVELOPER: " " })).toBe("local");
    expect(() => getDeveloper(root, { TRELLIS_DEVELOPER: "../other" })).toThrow(/invalid developer/iu);
  });

  it("applies strict env boolean matching and YAML scalar parsing for host routing", () => {
    write(".developer", "name=local\n");
    write("workflows/kettu.md", "# Kettu\n");
    write("workflows/native.md", "# Native\n");

    const cases: {
      name: string;
      config: string;
      envValue: string;
      expectedId: string | null;
      expectedSource: string;
    }[] = [
      {
        name: "invalid env falls back to config false",
        config: "host_workflow_routing: false\n",
        envValue: "invalid",
        expectedId: null,
        expectedSource: "global",
      },
      {
        name: "quoted env '0' is invalid and falls back to config true",
        config: "host_workflow_routing: true\n",
        envValue: '"0"',
        expectedId: "kettu",
        expectedSource: "host",
      },
      {
        name: "commented env '0 # off' is invalid and falls back to config true",
        config: "host_workflow_routing: true\n",
        envValue: "0 # off",
        expectedId: "kettu",
        expectedSource: "host",
      },
      {
        name: "mixed-case env YeS overrides config false",
        config: "host_workflow_routing: false\n",
        envValue: "YeS",
        expectedId: "kettu",
        expectedSource: "host",
      },
    ];

    for (const c of cases) {
      write("config.yaml", c.config);
      const res = getProjectContext(root, {
        env: {
          KETTU_MCP_SESSION: "1",
          TRELLIS_HOST_WORKFLOW_ROUTING: c.envValue,
        },
      });
      expect(res.effectiveWorkflow.id, c.name).toBe(c.expectedId);
      expect(res.effectiveWorkflow.source, c.name).toBe(c.expectedSource);
    }

    write("config.yaml", 'default_workflow : " native " # pinned default\n');
    expect(
      getProjectContext(root, { env: { KETTU_MCP_SESSION: "1" } }).effectiveWorkflow,
    ).toMatchObject({ id: "native", source: "config" });
  });
});
