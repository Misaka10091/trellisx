import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findPython } from "../utils/python.js";
import {
  SHARED_HOOKS_BY_PLATFORM,
  getSharedHookScripts,
  getSharedHookScriptsForPlatform,
  type SharedHookName,
  type SharedHookPlatform,
} from "../../src/templates/shared-hooks/index.js";
import {
  collectPlatformTemplates,
  resolveCliFlag,
} from "../../src/configurators/index.js";

const ALL_HOOK_FILES = [
  "session-start.py",
  "inject-shell-session-context.py",
  "inject-workflow-state.py",
  "inject-subagent-context.py",
  "inject-spec-context.py",
] as const;

const EMPTY_EXCEPT_PASS_RE = /except[^\n]*:\n\s*pass\s*$/m;

const templates = fileURLToPath(new URL("../../src/templates/", import.meta.url));
const python = findPython();

describe.skipIf(!python)("Kettu hook execution", () => {
  let root: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-kettu-hook-"));
    const trellis = path.join(root, ".trellis");
    fs.cpSync(path.join(templates, "trellis", "scripts"), path.join(trellis, "scripts"), { recursive: true });
    fs.copyFileSync(path.join(templates, "trellis", "workflows", "kettu.md"), path.join(trellis, "workflow.md"));
    fs.mkdirSync(path.join(trellis, "spec"));
    fs.writeFileSync(path.join(trellis, "spec", "fixture.md"), "---\npaths: [src/app.ts]\n---\nFixture Kettu spec body.\n");
    const reserved = new Set([
      "TRELLIS_HOOKS", "TRELLIS_DISABLE_HOOKS", "TRELLIS_DISABLE_WORKFLOW_STATE",
      "TRELLIS_WORKFLOW_STATE", "TRELLIS_CONTEXT_ID", "TRELLIS_TASK_ROOT", "KETTU_MCP_SESSION", "CLAUDE_ENV_FILE",
    ]);
    env = {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !reserved.has(key) && !key.endsWith("_PROJECT_DIR"))),
      TRELLIS_SPEC_STATE_DIR: path.join(root, "spec-state"),
      PYTHONDONTWRITEBYTECODE: "1",
    };
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function hook(file: string, payload: object, overrides: NodeJS.ProcessEnv = {}): string {
    const result = spawnSync(python ?? "", ["-X", "utf8", path.join(templates, file)], {
      cwd: root, env: { ...env, ...overrides }, input: JSON.stringify({ cwd: root, ...payload }), encoding: "utf-8",
      timeout: 15_000,
    });
    expect(result.status, result.stderr || result.error?.message).toBe(0);
    return result.stdout;
  }

  it.each([
    { TRELLIS_DISABLE_WORKFLOW_STATE: "1" },
    { TRELLIS_WORKFLOW_STATE: "0" },
  ])("opts out of workflow-state only with %o", (overrides) => {
    const workflowHook = "shared-hooks/inject-workflow-state.py";
    const workflowInput = { hook_event_name: "UserPromptSubmit", prompt: "Please check the task", session_id: "hook-fixture" };
    expect(hook(workflowHook, workflowInput)).toContain("<workflow-state>");
    expect(hook(workflowHook, workflowInput, overrides)).toBe("");
    expect(hook(workflowHook, { ...workflowInput, prompt: "no-trellis\nPlease check the task" })).toBe("");

    const specHook = "shared-hooks/inject-spec-context.py";
    const readInput = {
      hook_event_name: "PostToolUse", session_id: "spec-fixture",
      tool_name: "Read", tool_input: { file_path: "src/app.ts" },
    };
    expect(hook(specHook, readInput, overrides)).toContain("Fixture Kettu spec body.");
    expect(hook(specHook, readInput, { TRELLIS_HOOKS: "0" })).toBe("");
    expect(hook(workflowHook, workflowInput, { TRELLIS_DISABLE_HOOKS: "1" })).toBe("");
  });

  it.each(["shared-hooks", "codex/hooks", "copilot/hooks"])("adds host guidance in %s only for KETTU_MCP_SESSION=1", (folder) => {
    const file = `${folder}/session-start.py`;
    const input = { hook_event_name: "SessionStart", session_id: "kettu-fixture" };
    expect(hook(file, input, { KETTU_MCP_SESSION: "1" })).toContain("Host: Kettu (prefer native trellisx CLI with --json");
    expect(hook(file, input, { KETTU_MCP_SESSION: "true" })).not.toContain("Host: Kettu");
  });

  it.each(["shared-hooks", "codex/hooks", "copilot/hooks"])(
    "reports resolved workflow path in Full guide: for %s (global, variant, main-worktree fallback)",
    (folder) => {
      const file = `${folder}/session-start.py`;
      const input = { hook_event_name: "SessionStart", session_id: "guide-fixture" };

      // Global workflow.md
      expect(hook(file, input)).toContain("Full guide: .trellis/workflow.md.");

      // Local variant .trellis/workflows/kettu.md via host auto-routing
      const wfDir = path.join(root, ".trellis", "workflows");
      fs.mkdirSync(wfDir, { recursive: true });
      fs.copyFileSync(path.join(templates, "trellis", "workflows", "kettu.md"), path.join(wfDir, "kettu.md"));
      expect(hook(file, input, { KETTU_MCP_SESSION: "1" })).toContain(
        "Full guide: .trellis/workflows/kettu.md.",
      );

      // Main-worktree fallback path via real git worktree
      const wtParent = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-hook-wt-"));
      const wtRoot = path.join(wtParent, "wt");
      try {
        const git = (cwd: string, ...args: string[]) => {
          const r = spawnSync("git", args, { cwd, encoding: "utf-8" });
          expect(r.status, r.stderr).toBe(0);
        };
        git(root, "init", "-q", "-b", "main");
        git(root, "config", "user.email", "t@example.com");
        git(root, "config", "user.name", "Test");
        fs.writeFileSync(path.join(root, "README.md"), "init\n");
        git(root, "add", "README.md");
        git(root, "commit", "-q", "-m", "init");
        git(root, "worktree", "add", "-q", "-b", "wt", wtRoot);

        fs.cpSync(path.join(templates, "trellis", "scripts"), path.join(wtRoot, ".trellis", "scripts"), { recursive: true });
        fs.copyFileSync(path.join(templates, "trellis", "workflows", "kettu.md"), path.join(wtRoot, ".trellis", "workflow.md"));

        const result = spawnSync(python ?? "", ["-X", "utf8", path.join(templates, file)], {
          cwd: wtRoot,
          env: { ...env, KETTU_MCP_SESSION: "1" },
          input: JSON.stringify({ cwd: wtRoot, ...input }),
          encoding: "utf-8",
          timeout: 15_000,
        });
        expect(result.status, result.stderr || result.error?.message).toBe(0);
        const expectedMainGuide = path.join(fs.realpathSync(root), ".trellis", "workflows", "kettu.md").replace(/\\/g, "/");
        expect(result.stdout).toContain(`Full guide: ${expectedMainGuide}.`);
      } finally {
        spawnSync("git", ["worktree", "remove", "--force", wtRoot], { cwd: root });
        fs.rmSync(wtParent, { recursive: true, force: true });
      }
    },
  );
});

describe("shared-hooks capability table", () => {
  it("every capability-table entry names a real shared-hook file", () => {
    const realFiles = new Set(getSharedHookScripts().map((h) => h.name));
    for (const [platform, hooks] of Object.entries(SHARED_HOOKS_BY_PLATFORM)) {
      for (const hook of hooks) {
        expect(
          realFiles.has(hook),
          `${platform} declares ${hook} but no such file exists under shared-hooks/`,
        ).toBe(true);
      }
    }
  });

  it("every shared-hook file is distributed to at least one platform", () => {
    const distributed = new Set<string>();
    for (const hooks of Object.values(SHARED_HOOKS_BY_PLATFORM)) {
      for (const h of hooks) distributed.add(h);
    }
    for (const hook of getSharedHookScripts()) {
      expect(
        distributed.has(hook.name),
        `${hook.name} exists under shared-hooks/ but no platform installs it — dead template`,
      ).toBe(true);
    }
  });

  it("statusline.py is not distributed by default", () => {
    const realFiles = new Set(getSharedHookScripts().map((h) => h.name));
    expect(realFiles.has("statusline.py")).toBe(false);
    for (const [platform, hooks] of Object.entries(SHARED_HOOKS_BY_PLATFORM)) {
      expect(
        (hooks as readonly string[]).includes("statusline.py"),
        `${platform} must not install the generated statusline.py hook by default`,
      ).toBe(false);
    }
  });

  it("inject-subagent-context.py is restricted to platforms with native sub-agent context delivery", () => {
    // Codex uses SubagentStart.additionalContext; these remaining platforms
    // are class-2 and load their context from an agent-definition prelude.
    const class2 = new Set(["copilot", "gemini", "qoder", "trae"]);
    for (const [platform, hooks] of Object.entries(SHARED_HOOKS_BY_PLATFORM)) {
      const has = hooks.includes("inject-subagent-context.py");
      if (class2.has(platform))
        expect(
          has,
          `${platform} is class-2 pull-based and must not ship inject-subagent-context.py`,
        ).toBe(false);
    }

    expect(SHARED_HOOKS_BY_PLATFORM.codex).toContain(
      "inject-subagent-context.py",
    );
  });

  it("inject-spec-context.py is distributed to Antigravity, Claude Code, Codex, and OpenCode", () => {
    const providers = Object.entries(SHARED_HOOKS_BY_PLATFORM)
      .filter(([, hooks]) => hooks.includes("inject-spec-context.py"))
      .map(([platform]) => platform)
      .sort();

    expect(providers).toEqual(["antigravity", "claude", "codex", "opencode"]);
  });

  it("codex + copilot do not take the shared session-start.py (they bundle their own)", () => {
    expect(SHARED_HOOKS_BY_PLATFORM.codex).not.toContain("session-start.py");
    expect(SHARED_HOOKS_BY_PLATFORM.copilot).not.toContain("session-start.py");
  });

  // A shared hook script only does something if the platform's own hook config
  // invokes it, and those configs are per-vendor files with different event
  // names (`beforeShellExecution`, `PreToolUse`, `BeforeTool`) that cannot be
  // derived. Both sides of this test ARE derived — from
  // SHARED_HOOKS_BY_PLATFORM and from each platform's collectTemplates() — so
  // adding platform #8 to the table without wiring its config fails the build
  // instead of silently shipping a script nothing calls. Never hard-code the
  // platform list here; that is the failure mode this test exists to prevent.
  describe("shared hooks are registered in each platform's own hook config", () => {
    function registrationsOf(
      platform: string,
      hook: SharedHookName,
    ): string[] {
      const tool = resolveCliFlag(platform);
      if (!tool) {
        throw new Error(
          `${platform} in SHARED_HOOKS_BY_PLATFORM matches no AI_TOOLS cliFlag`,
        );
      }
      const files = collectPlatformTemplates(tool);
      if (!files) {
        throw new Error(
          `${platform} collects no templates, so its hook config cannot be checked`,
        );
      }
      // Registration means a config invokes the script by path
      // (`.gemini/hooks/<hook>`), which is what distinguishes it from the
      // reference docs that merely name the file in a table. Hook configs are
      // never markdown on any platform.
      return [...files]
        .filter(
          ([filePath, content]) =>
            !filePath.endsWith(hook) &&
            !filePath.endsWith(".md") &&
            content.includes(`hooks/${hook}`),
        )
        .map(([filePath]) => filePath);
    }

    const SHELL_HOOK: SharedHookName = "inject-shell-session-context.py";

    it("every platform declaring the shell-session hook invokes it from its config", () => {
      const declaring = Object.entries(SHARED_HOOKS_BY_PLATFORM).filter(
        ([, hooks]) => hooks.includes(SHELL_HOOK),
      );
      // Cursor has shipped this since 0.5.0; an empty list means the filter
      // above silently stopped matching and every assertion below is vacuous.
      expect(declaring.length).toBeGreaterThan(0);

      for (const [platform] of declaring) {
        expect(
          registrationsOf(platform, SHELL_HOOK),
          `${platform} declares ${SHELL_HOOK} but no ${platform} config template invokes it — the script would be installed and never run`,
        ).not.toHaveLength(0);
      }
    });

    it("no platform invokes the shell-session hook without declaring it", () => {
      for (const [platform, hooks] of Object.entries(
        SHARED_HOOKS_BY_PLATFORM,
      )) {
        if (hooks.includes(SHELL_HOOK)) continue;
        expect(
          registrationsOf(platform, SHELL_HOOK),
          `${platform} invokes ${SHELL_HOOK} from its config but does not declare it — the config points at a script that is never installed`,
        ).toHaveLength(0);
      }
    });
  });

  it("kiro registers session-start, workflow-state, and subagent-context hooks", () => {
    // Kiro wires per-turn + spawn hooks on both surfaces (CLI agent
    // userPromptSubmit/agentSpawn + IDE .kiro.hook promptSubmit), so it ships
    // the same trio as other agent-capable push-based platforms.
    expect([...SHARED_HOOKS_BY_PLATFORM.kiro].sort()).toEqual(
      [
        "inject-subagent-context.py",
        "inject-workflow-state.py",
        "session-start.py",
      ].sort(),
    );
  });

  it("zcode registers session-start, workflow-state, subagent-context, and shell-session hooks", () => {
    // ZCode 3.x ships a workspace hook config (.zcode/config.json) covering
    // SessionStart + UserPromptSubmit + PreToolUse Agent/Task + PreToolUse
    // Bash. ZCode is the platform with no verified session env var name at all,
    // so the PreToolUse Bash ticket is its only route to session identity.
    expect([...SHARED_HOOKS_BY_PLATFORM.zcode].sort()).toEqual(
      [
        "inject-shell-session-context.py",
        "inject-subagent-context.py",
        "inject-workflow-state.py",
        "session-start.py",
      ].sort(),
    );
  });

  it("getSharedHookScriptsForPlatform returns exactly the declared set per platform", () => {
    for (const platform of Object.keys(
      SHARED_HOOKS_BY_PLATFORM,
    ) as SharedHookPlatform[]) {
      const names = getSharedHookScriptsForPlatform(platform)
        .map((h) => h.name)
        .sort();
      const expected = [...SHARED_HOOKS_BY_PLATFORM[platform]].sort();
      expect(names).toEqual(expected);
    }
  });

  it("shared-hooks directory only contains files enumerated by ALL_HOOK_FILES", () => {
    // Guards against a new shared hook being added without the capability
    // table being updated.
    const actual = new Set(getSharedHookScripts().map((h) => h.name));
    const expected = new Set(ALL_HOOK_FILES);
    expect(actual).toEqual(expected);
  });

  it("shared hooks do not read legacy .current-task state", () => {
    for (const hook of getSharedHookScripts()) {
      expect(
        hook.content,
        `${hook.name} must use the session-scoped active task resolver`,
      ).not.toContain(".current-task");
      expect(hook.content).not.toContain("global fallback");
    }
  });

  it("shared session-start.py injects compact task artifact guidance", () => {
    const sessionStart = getSharedHookScripts().find(
      (h) => h.name === "session-start.py",
    );
    expect(
      sessionStart,
      "session-start.py is missing from shared-hooks/",
    ).toBeDefined();
    const content = sessionStart ? sessionStart.content : "";
    expect(content).toContain("<trellis-workflow>");
    expect(content).toContain("Task context order");
    expect(content).toContain("jsonl entries -> `prd.md`");
    expect(content).toContain(
      "Lightweight task can request start review with PRD-only",
    );
    expect(content).toContain("complex task must add");
    expect(content).not.toContain("Status: READY");
    expect(content).not.toContain("<workflow>");
  });

  it("generated session and workflow-state hooks document fail-open exception suppression", () => {
    for (const name of ["session-start.py", "inject-workflow-state.py"]) {
      const hook = getSharedHookScripts().find((h) => h.name === name);
      expect(hook, `${name} is missing from shared-hooks/`).toBeDefined();
      const content = hook?.content ?? "";

      expect(content).not.toContain("BaseException");
      expect(content).not.toMatch(EMPTY_EXCEPT_PASS_RE);
    }
  });
});
