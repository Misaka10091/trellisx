import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTask, updateTaskStatus } from "../../src/task/index.js";
import {
  extractWorkflowStateBlock, getDeveloper, getProjectContext, resolveEffectiveWorkflow,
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

  it("resolves pinned, personal, team and global workflows in order", () => {
    const task = createTask(root, { title: "Task", description: "Testing", slug: "example", workflow: "pinned" });
    expect(resolveEffectiveWorkflow(root, { taskDir: task.taskDir })).toMatchObject({
      source: "task", id: "pinned", phaseIndex: expect.stringContaining("### Implement"),
    });
    expect(resolveEffectiveWorkflow(root, { taskWorkflow: "../other" })).toMatchObject({
      source: "developer", id: "personal", warnings: [expect.stringContaining("Invalid task workflow")],
    });
    fs.unlinkSync(path.join(root, ".trellis", "workflows", "personal.md"));
    expect(resolveEffectiveWorkflow(root, { taskWorkflow: "missing" })).toMatchObject({
      source: "config", id: "team", warnings: [expect.stringContaining("Task workflow is missing")],
    });
    fs.unlinkSync(path.join(root, ".trellis", "workflows", "team.md"));
    expect(resolveEffectiveWorkflow(root)).toMatchObject({ source: "global", id: null, warnings: [] });
    expect(() => resolveEffectiveWorkflow(root, { taskDir: ".." })).toThrow(/outside Trellis tasks/u);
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
      developer: "env-dev", activeTask: { slug: task.slug }, effectiveWorkflow: { id: "pinned" },
      workflowState: "Run checks.", tasks: [{ slug: task.slug }],
      specPackages: [
        { name: ".", indexPath: ".trellis/spec/index.md", layers: [] },
        { name: "core", indexPath: null, layers: [{ name: "backend", indexPath: ".trellis/spec/core/backend/index.md" }] },
        { name: "guides", indexPath: ".trellis/spec/guides/index.md", layers: [] },
      ],
    });
    expect(getProjectContext(root, { env: { KETTU_MCP_SESSION: "true" }, taskRef: task.dirName, status: "review" }))
      .toMatchObject({ isKettuHost: false, developer: "local", activeTask: { slug: task.slug }, workflowState: null });
    expect(getDeveloper(root, { TRELLIS_DEVELOPER: " " })).toBe("local");
    expect(() => getDeveloper(root, { TRELLIS_DEVELOPER: "../other" })).toThrow(/invalid developer/iu);
  });
});
