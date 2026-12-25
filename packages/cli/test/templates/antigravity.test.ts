import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { collectAntigravityTemplates } from "../../src/configurators/antigravity.js";
import { collectCodexTemplates } from "../../src/configurators/codex.js";
import { getConfiguredPlatforms } from "../../src/configurators/index.js";
import {
  resetResolvedPythonCommand,
  writeTemplateMap,
} from "../../src/configurators/shared.js";
import {
  getAllAgents,
  getHooksConfig,
  getPluginManifest,
} from "../../src/templates/antigravity/index.js";
import { findPython } from "../utils/python.js";

const templatesRoot = fileURLToPath(
  new URL("../../src/templates/", import.meta.url),
);
const python = findPython();

function baseEnv(specStateDir: string): NodeJS.ProcessEnv {
  const reserved = new Set([
    "TRELLIS_HOOKS",
    "TRELLIS_DISABLE_HOOKS",
    "TRELLIS_DISABLE_WORKFLOW_STATE",
    "TRELLIS_WORKFLOW_STATE",
    "TRELLIS_CONTEXT_ID",
    "TRELLIS_TASK_ROOT",
    "CLAUDE_ENV_FILE",
    "ANTIGRAVITY_CONVERSATION_ID",
    "ANTIGRAVITY_ROOT_CONVERSATION_ID",
    "ANTIGRAVITY_NON_INTERACTIVE",
    "CODEX_THREAD_ID",
    "CLAUDE_CODE_SESSION_ID",
    "DSH_SESSION_ID",
    "DSH_SHELL",
    "DSH_TRELLIS_CONTEXT_ID",
    "SNOW_SESSION_ID",
    "CURSOR_CONVERSATION_ID",
    "CURSOR_CONVERSATIONID",
    "KIRO_SESSION_ID",
    "COPILOT_SESSION_ID",
    "COPILOT_SESSIONID",
    "GEMINI_SESSION_ID",
    "QODER_SESSION_ID",
  ]);
  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !reserved.has(key) && !key.endsWith("_PROJECT_DIR"),
      ),
    ),
    TRELLIS_SPEC_STATE_DIR: specStateDir,
    PYTHONDONTWRITEBYTECODE: "1",
  };
}

describe("antigravity plugin templates", () => {
  afterEach(() => {
    resetResolvedPythonCommand();
  });

  it("emits valid plugin manifest and hooks.json structure", () => {
    const manifest = JSON.parse(getPluginManifest()) as {
      name?: string;
      version?: string;
    };
    expect(manifest.name).toBe("trellis");
    expect(typeof manifest.version).toBe("string");
    expect(manifest.version?.length).toBeGreaterThan(0);

    const hooksConfig = getHooksConfig();
    expect(hooksConfig.targetPath).toBe("hooks.json");
    const parsed = JSON.parse(hooksConfig.content) as {
      trellis: {
        SessionStart: { type: string; command: string }[];
        PreInvocation: { type: string; command: string }[];
        PreToolUse: {
          matcher: string;
          hooks: { type: string; command: string }[];
        }[];
      };
    };

    expect(parsed.trellis.SessionStart[0]?.command).toContain(
      "./hooks/session-start.py",
    );
    expect(parsed.trellis.PreInvocation[0]?.command).toContain(
      "./hooks/inject-workflow-state.py",
    );

    const matchers = new Map(
      parsed.trellis.PreToolUse.map((g) => [g.matcher, g.hooks]),
    );
    expect(matchers.get("invoke_subagent")?.[0]?.command).toContain(
      "./hooks/inject-subagent-context.py",
    );
    expect(
      matchers.get(
        "read_file|edit_file|write_file|view_file|replace_file_content|multi_replace_file_content|write_to_file",
      )?.[0]?.command,
    ).toContain("./hooks/inject-spec-context.py");
    expect(matchers.get("run_command")?.[0]?.command).toContain(
      "./hooks/inject-shell-session-context.py",
    );
  });

  it("ships class-1 agents without tools frontmatter or pull-based prelude", () => {
    const agents = getAllAgents();
    expect(agents.map((a) => a.name).sort()).toEqual([
      "trellis-check",
      "trellis-implement",
      "trellis-research",
    ]);

    for (const agent of agents) {
      expect(agent.content).toMatch(/^---\r?\nname: trellis-/);
      expect(agent.content).toContain("description:");
      expect(agent.content).not.toMatch(/^tools:/m);
      expect(agent.content).not.toContain("Required: Load Trellis Context First");
    }

    const implement = agents.find((a) => a.name === "trellis-implement");
    const check = agents.find((a) => a.name === "trellis-check");
    expect(implement?.content).toContain("Recursion Guard");
    expect(implement?.content).toContain("<!-- trellis-hook-injected -->");
    expect(check?.content).toContain("Recursion Guard");
    expect(check?.content).toContain("<!-- trellis-hook-injected -->");
  });

  it("places shared skills neutrally in .agents/skills and command skills in plugin root", () => {
    const agyFiles = collectAntigravityTemplates();
    const codexFiles = collectCodexTemplates();

    // Shared workflow skill must be byte-identical to Codex's write.
    expect(agyFiles.get(".agents/skills/trellis-check/SKILL.md")).toBe(
      codexFiles.get(".agents/skills/trellis-check/SKILL.md"),
    );
    // Bundled multi-file skill + named reference file.
    expect(agyFiles.has(".agents/skills/trellis-meta/SKILL.md")).toBe(true);
    expect(
      agyFiles.has(
        ".agents/skills/trellis-meta/references/customize-local/change-hooks.md",
      ),
    ).toBe(true);
    expect(
      agyFiles.has(
        ".agents/skills/trellis-meta/references/local-architecture/overview.md",
      ),
    ).toBe(true);

    // Command entrypoints live in plugin root; start is filtered out.
    expect(
      agyFiles.has(".agents/plugins/trellis/skills/trellis-continue/SKILL.md"),
    ).toBe(true);
    expect(
      agyFiles.has(
        ".agents/plugins/trellis/skills/trellis-finish-work/SKILL.md",
      ),
    ).toBe(true);
    expect(
      agyFiles.has(".agents/plugins/trellis/skills/trellis-start/SKILL.md"),
    ).toBe(false);
    expect(agyFiles.has(".agents/skills/trellis-start/SKILL.md")).toBe(false);

    // No unresolved placeholders in plugin hooks.json and no legacy paths emitted.
    expect(agyFiles.get(".agents/plugins/trellis/hooks.json")).not.toContain(
      "{{",
    );
    for (const filePath of agyFiles.keys()) {
      expect(filePath.startsWith(".agent/")).toBe(false);
    }
  });

  it("detects legacy .agent/ hash entries in getConfiguredPlatforms()", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-agy-legacy-"));
    try {
      fs.mkdirSync(path.join(tmp, ".trellis"), { recursive: true });
      fs.writeFileSync(
        path.join(tmp, ".trellis", ".template-hashes.json"),
        JSON.stringify({
          __version: 2,
          hashes: { ".agent/workflows/start.md": "abc123" },
        }),
      );
      expect(getConfiguredPlatforms(tmp).has("antigravity")).toBe(true);

      fs.writeFileSync(
        path.join(tmp, ".trellis", ".template-hashes.json"),
        JSON.stringify({
          __version: 2,
          hashes: { ".agent/skills/trellis-check/SKILL.md": "def456" },
        }),
      );
      expect(getConfiguredPlatforms(tmp).has("antigravity")).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!python)("antigravity hook execution and runtime", () => {
  let root: string;
  let pluginDir: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(async () => {
    resetResolvedPythonCommand();
    root = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-agy-hook-"));
    fs.mkdirSync(path.join(root, ".git"), { recursive: true });
    const trellisDir = path.join(root, ".trellis");
    fs.cpSync(
      path.join(templatesRoot, "trellis", "scripts"),
      path.join(trellisDir, "scripts"),
      { recursive: true },
    );
    fs.copyFileSync(
      path.join(templatesRoot, "trellis", "workflow.md"),
      path.join(trellisDir, "workflow.md"),
    );
    fs.mkdirSync(path.join(trellisDir, "spec"), { recursive: true });
    fs.writeFileSync(
      path.join(trellisDir, "spec", "demo.md"),
      "---\npaths: [src/demo.ts]\n---\nGoverning demo spec rule.\n",
    );
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.writeFileSync(path.join(root, "src", "demo.ts"), "export const x = 1;\n");

    const taskDir = path.join(trellisDir, "tasks", "12-25-demo");
    fs.mkdirSync(taskDir, { recursive: true });
    fs.writeFileSync(
      path.join(taskDir, "task.json"),
      JSON.stringify({ id: "demo", status: "in_progress", title: "Demo Task" }),
    );
    fs.writeFileSync(
      path.join(taskDir, "prd.md"),
      "# Demo Task PRD\n\nImplement the demo feature.\n",
    );
    fs.writeFileSync(path.join(taskDir, "implement.jsonl"), "");

    await writeTemplateMap(root, collectAntigravityTemplates());
    pluginDir = path.join(root, ".agents", "plugins", "trellis");
    env = baseEnv(path.join(root, "spec-state"));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function runHook(
    hookName: string,
    payload: object,
    overrides: NodeJS.ProcessEnv = {},
    opts: { cwd?: string; relativeScript?: boolean } = {},
  ): string {
    const scriptArg = opts.relativeScript
      ? `./hooks/${hookName}`
      : path.join(pluginDir, "hooks", hookName);
    const result = spawnSync(python ?? "", ["-X", "utf8", scriptArg], {
      cwd: opts.cwd ?? pluginDir,
      env: { ...env, ...overrides },
      input: JSON.stringify(payload),
      encoding: "utf-8",
      timeout: 15_000,
    });
    expect(result.status, result.stderr || result.error?.message).toBe(0);
    return result.stdout;
  }

  function setSessionTask(cid: string, relTaskPath = ".trellis/tasks/12-25-demo") {
    const sessionsDir = path.join(root, ".trellis", ".runtime", "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionsDir, `antigravity_${cid}.json`),
      JSON.stringify({
        platform: "antigravity",
        current_task: relTaskPath,
      }),
    );
  }

  it("SessionStart emits strict protojson for main session and skips subagents/non-interactive", () => {
    const mainOut = runHook("session-start.py", {
      cwd: root,
      conversationId: "conv-main",
      rootConversationId: "conv-main",
      artifactDirectoryPath: path.join(root, "artifacts"),
      hookEventName: "SessionStart",
    });
    const parsedMain = JSON.parse(mainOut) as Record<string, unknown>;
    expect(Object.keys(parsedMain)).toEqual(["injectSteps"]);
    const steps = parsedMain.injectSteps as {
      systemMessage: { systemMessage: string };
    }[];
    expect(steps[0]?.systemMessage.systemMessage).toContain(
      "<trellis-workflow>",
    );

    const subOut = runHook("session-start.py", {
      cwd: root,
      conversationId: "conv-child",
      rootConversationId: "conv-main",
      hookEventName: "SessionStart",
    });
    expect(JSON.parse(subOut)).toEqual({});

    const nonInteractiveOut = runHook(
      "session-start.py",
      {
        cwd: root,
        conversationId: "conv-main",
        rootConversationId: "conv-main",
        hookEventName: "SessionStart",
      },
      { ANTIGRAVITY_NON_INTERACTIVE: "1" },
    );
    expect(nonInteractiveOut).toBe("");

    // Ambient ANTIGRAVITY_CONVERSATION_ID must not hijack a Claude hook payload.
    const claudeScript = path.join(
      templatesRoot,
      "shared-hooks",
      "session-start.py",
    );
    const claudeResult = spawnSync(python ?? "", ["-X", "utf8", claudeScript], {
      cwd: root,
      env: {
        ...env,
        CLAUDE_PROJECT_DIR: root,
        ANTIGRAVITY_CONVERSATION_ID: "ambient-agy-id",
      },
      input: JSON.stringify({
        cwd: root,
        session_id: "claude-sess-1",
        hook_event_name: "SessionStart",
      }),
      encoding: "utf-8",
      timeout: 15_000,
    });
    expect(claudeResult.status, claudeResult.stderr).toBe(0);
    const parsedClaude = JSON.parse(claudeResult.stdout) as Record<
      string,
      unknown
    >;
    expect(parsedClaude).toHaveProperty("hookSpecificOutput");
    expect(parsedClaude).not.toHaveProperty("injectSteps");
  });

  it("PreInvocation emits breadcrumb only on invocationNum == 0 for main session without skip keyword", () => {
    setSessionTask("conv-wf");
    const firstCall = runHook("inject-workflow-state.py", {
      cwd: root,
      conversationId: "conv-wf",
      rootConversationId: "conv-wf",
      invocationNum: 0,
      lastUserInput: "Continue implementing",
      hookEventName: "PreInvocation",
    });
    const parsed = JSON.parse(firstCall) as Record<string, unknown>;
    expect(Object.keys(parsed)).toEqual(["injectSteps"]);
    const steps = parsed.injectSteps as {
      systemMessage: { systemMessage: string };
    }[];
    expect(steps[0]?.systemMessage.systemMessage).toContain("<workflow-state>");
    expect(steps[0]?.systemMessage.systemMessage).toContain("demo");

    const followUp = runHook("inject-workflow-state.py", {
      cwd: root,
      conversationId: "conv-wf",
      rootConversationId: "conv-wf",
      invocationNum: 2,
      lastUserInput: "Continue implementing",
      hookEventName: "PreInvocation",
    });
    expect(JSON.parse(followUp)).toEqual({});

    const subagent = runHook("inject-workflow-state.py", {
      cwd: root,
      conversationId: "conv-sub",
      rootConversationId: "conv-wf",
      invocationNum: 0,
      lastUserInput: "Subtask",
      hookEventName: "PreInvocation",
    });
    expect(JSON.parse(subagent)).toEqual({});

    const skipped = runHook("inject-workflow-state.py", {
      cwd: root,
      conversationId: "conv-wf",
      rootConversationId: "conv-wf",
      invocationNum: 0,
      lastUserInput: "no-trellis quick answer",
      hookEventName: "PreInvocation",
    });
    expect(JSON.parse(skipped)).toEqual({});
  });

  it("PreToolUse invoke_subagent returns strict protojson overwrite.Prompt", () => {
    setSessionTask("conv-subagent");
    const out = runHook("inject-subagent-context.py", {
      cwd: root,
      conversationId: "conv-subagent",
      rootConversationId: "conv-subagent",
      hookEventName: "PreToolUse",
      toolCall: {
        id: "call-1",
        name: "invoke_subagent",
        args: {
          TypeName: "trellis-implement",
          Prompt: "Implement the demo feature",
          Role: "Demo Implementer",
        },
      },
    });
    const parsed = JSON.parse(out) as {
      decision: string;
      overwrite: { Prompt: string };
    };
    expect(Object.keys(parsed).sort()).toEqual(["decision", "overwrite"]);
    expect(parsed.decision).toBe("allow");
    expect(parsed.overwrite.Prompt).toContain("<!-- trellis-hook-injected -->");
    expect(parsed.overwrite.Prompt).toContain("Demo Task PRD");
    expect(parsed.overwrite.Prompt).toContain("Implement the demo feature");
  });

  it("PreToolUse read_file/view_file denies once with governing spec and allows retry", () => {
    const readPayload = {
      cwd: root,
      conversationId: "conv-spec-1",
      rootConversationId: "conv-spec-1",
      hookEventName: "PreToolUse",
      toolCall: {
        id: "call-read-1",
        name: "read_file",
        args: { Path: path.join(root, "src", "demo.ts") },
      },
    };
    const first = runHook("inject-spec-context.py", readPayload);
    const parsedFirst = JSON.parse(first) as {
      decision: string;
      reason: string;
    };
    expect(Object.keys(parsedFirst).sort()).toEqual(["decision", "reason"]);
    expect(parsedFirst.decision).toBe("deny");
    expect(parsedFirst.reason).toContain("Trellis injected governing specs.");
    expect(parsedFirst.reason).toContain("Governing demo spec rule.");

    // Retry with same conversationId is silent (allowed).
    expect(runHook("inject-spec-context.py", readPayload)).toBe("");

    // view_file with AbsolutePath works on another conversation.
    const viewOut = runHook("inject-spec-context.py", {
      cwd: root,
      conversationId: "conv-spec-2",
      rootConversationId: "conv-spec-2",
      hookEventName: "PreToolUse",
      toolCall: {
        id: "call-view-1",
        name: "view_file",
        args: { AbsolutePath: path.join(root, "src", "demo.ts") },
      },
    });
    const parsedView = JSON.parse(viewOut) as {
      decision: string;
      reason: string;
    };
    expect(parsedView.decision).toBe("deny");
    expect(parsedView.reason).toContain("Governing demo spec rule.");
  });

  it("PreToolUse run_command writes shell ticket keyed as antigravity_<id> even via ./hooks/", () => {
    const out = runHook(
      "inject-shell-session-context.py",
      {
        cwd: root,
        conversationId: "conv-shell-1",
        rootConversationId: "conv-shell-1",
        hookEventName: "PreToolUse",
        toolCall: {
          id: "call-cmd-1",
          name: "run_command",
          args: {
            CommandLine: "python3 .trellis/scripts/task.py start 12-25-demo",
          },
        },
      },
      {},
      { cwd: pluginDir, relativeScript: true },
    );
    expect(out).toBe("");

    const ticketDir = path.join(root, ".trellis", ".runtime", "shell-tickets");
    const files = fs.readdirSync(ticketDir).filter((f) => f.endsWith(".json"));
    expect(files).toHaveLength(1);
    const firstTicket = files[0];
    if (!firstTicket) {
      throw new Error("expected a shell ticket file");
    }
    const ticket = JSON.parse(
      fs.readFileSync(path.join(ticketDir, firstTicket), "utf-8"),
    ) as { platform: string; context_key: string };
    expect(ticket.platform).toBe("antigravity");
    expect(ticket.context_key).toBe("antigravity_conv-shell-1");
  });

  it("PreToolUse run_command writes shell ticket for task.py create and preserves Antigravity identity over CODEX_THREAD_ID", () => {
    const out = runHook(
      "inject-shell-session-context.py",
      {
        cwd: root,
        conversationId: "conv-create-1",
        rootConversationId: "conv-create-1",
        hookEventName: "PreToolUse",
        toolCall: {
          id: "call-create-1",
          name: "run_command",
          args: {
            CommandLine:
              'python3 .trellis/scripts/task.py create "Nested Task" --slug nested-task',
          },
        },
      },
      { CODEX_THREAD_ID: "codex-outer" },
      { cwd: pluginDir, relativeScript: true },
    );
    expect(out).toBe("");

    const ticketDir = path.join(root, ".trellis", ".runtime", "shell-tickets");
    const files = fs.readdirSync(ticketDir).filter((f) => f.endsWith(".json"));
    expect(files).toHaveLength(1);
    const firstTicket = files[0];
    if (!firstTicket) {
      throw new Error("expected a shell ticket file for task.py create");
    }
    const ticket = JSON.parse(
      fs.readFileSync(path.join(ticketDir, firstTicket), "utf-8"),
    ) as {
      platform: string;
      context_key: string;
      subcommands: { name: string }[];
    };
    expect(ticket.platform).toBe("antigravity");
    expect(ticket.context_key).toBe("antigravity_conv-create-1");
    expect(ticket.subcommands).toEqual([{ name: "create" }]);

    const scriptsDir = path.join(root, ".trellis", "scripts");
    const probe = [
      "import json, sys",
      `sys.path.insert(0, ${JSON.stringify(scriptsDir)})`,
      "from common.active_task import resolve_context_key",
      "sys.argv = ['task.py', 'create', 'Nested Task', '--slug', 'nested-task']",
      "print(json.dumps(resolve_context_key()))",
    ].join("\n");
    const res = spawnSync(python ?? "", ["-c", probe], {
      cwd: root,
      env: {
        ...env,
        CODEX_THREAD_ID: "codex-outer",
        ANTIGRAVITY_CONVERSATION_ID: "conv-create-1",
      },
      encoding: "utf-8",
      timeout: 15_000,
    });
    expect(res.status, res.stderr).toBe(0);
    expect(JSON.parse(res.stdout)).toBe("antigravity_conv-create-1");
  });

  it("active_task, task_store, and cli_adapter recognize modernized Antigravity", () => {
    const scriptsDir = path.join(root, ".trellis", "scripts");
    const probe = [
      "import json, sys",
      "from pathlib import Path",
      `sys.path.insert(0, ${JSON.stringify(scriptsDir)})`,
      "from common.active_task import resolve_context_key",
      "from common.cli_adapter import CLIAdapter, detect_platform",
      "from common.task_store import _SUBAGENT_CONFIG_DIRS",
      "root = Path(sys.argv[1])",
      "a = CLIAdapter('antigravity')",
      "legacy = root / 'legacy'",
      "(legacy / '.agent' / 'workflows').mkdir(parents=True)",
      "print(json.dumps({",
      "  'env_key': resolve_context_key(),",
      "  'subagent_dir': '.agents/plugins/trellis' in _SUBAGENT_CONFIG_DIRS,",
      "  'config_dir': a.config_dir_name,",
      "  'cmd_path': a.get_trellis_command_path('finish-work'),",
      "  'non_interactive': a.get_non_interactive_env(),",
      "  'run_cmd': a.build_run_command('trellis-implement', 'hi'),",
      "  'resume_cmd': a.build_resume_command('s-1'),",
      "  'supports_cli': a.supports_cli_agents,",
      "  'detect_plugin': detect_platform(root),",
      "  'detect_legacy': detect_platform(legacy),",
      "}))",
    ].join("\n");

    const res = spawnSync(python ?? "", ["-c", probe, root], {
      cwd: root,
      env: { ...env, ANTIGRAVITY_CONVERSATION_ID: "env-conv-9" },
      encoding: "utf-8",
      timeout: 15_000,
    });
    expect(res.status, res.stderr).toBe(0);
    const data = JSON.parse(res.stdout) as Record<string, unknown>;
    expect(data).toEqual({
      env_key: "antigravity_env-conv-9",
      subagent_dir: true,
      config_dir: ".agents/plugins/trellis",
      cmd_path: ".agents/plugins/trellis/skills/trellis-finish-work/SKILL.md",
      non_interactive: { ANTIGRAVITY_NON_INTERACTIVE: "1" },
      run_cmd: [
        "agy",
        "-p",
        "hi",
        "--agent",
        "trellis-implement",
        "--dangerously-skip-permissions",
        "--output-format",
        "stream-json",
      ],
      resume_cmd: ["agy", "--resume", "s-1"],
      supports_cli: true,
      detect_plugin: "antigravity",
      detect_legacy: "antigravity",
    });
  });

  it("resolves nested shell session identities bidirectionally with shell tickets", () => {
    const scriptsDir = path.join(root, ".trellis", "scripts");
    const ticketDir = path.join(root, ".trellis", ".runtime", "shell-tickets");
    fs.mkdirSync(ticketDir, { recursive: true });
    const now = Date.now() / 1000;

    function writeTicket(name: string, platform: string, contextKey: string) {
      for (const existing of fs.readdirSync(ticketDir)) {
        fs.unlinkSync(path.join(ticketDir, existing));
      }
      fs.writeFileSync(
        path.join(ticketDir, `${name}.json`),
        JSON.stringify({
          platform,
          context_key: contextKey,
          cwd: root,
          command: "python3 .trellis/scripts/task.py start 12-25-demo",
          subcommands: [{ name: "start", task_ref: "12-25-demo" }],
          created_at_epoch: now,
          expires_at_epoch: now + 30,
        }),
      );
    }

    function probeKey(overrides: NodeJS.ProcessEnv): string | null {
      const probe = [
        "import json, sys",
        `sys.path.insert(0, ${JSON.stringify(scriptsDir)})`,
        "from common.active_task import resolve_context_key",
        "sys.argv = ['task.py', 'start', '12-25-demo']",
        "print(json.dumps(resolve_context_key()))",
      ].join("\n");
      const res = spawnSync(python ?? "", ["-c", probe], {
        cwd: root,
        env: { ...env, ...overrides },
        encoding: "utf-8",
        timeout: 15_000,
      });
      expect(res.status, res.stderr).toBe(0);
      return JSON.parse(res.stdout) as string | null;
    }

    // (a) Antigravity outer env + inner Cursor / Gemini shell ticket -> inner ticket wins.
    writeTicket("cursor", "cursor", "cursor_cur-inner");
    expect(probeKey({ ANTIGRAVITY_CONVERSATION_ID: "agy-outer" })).toBe(
      "cursor_cur-inner",
    );
    writeTicket("gemini", "gemini", "gemini_gem-inner");
    expect(probeKey({ ANTIGRAVITY_CONVERSATION_ID: "agy-outer" })).toBe(
      "gemini_gem-inner",
    );

    // (b) Codex outer env + inner Antigravity env with exact matching ticket -> Antigravity wins.
    writeTicket("agy", "antigravity", "antigravity_agy-inner");
    expect(
      probeKey({
        CODEX_THREAD_ID: "codex-outer",
        ANTIGRAVITY_CONVERSATION_ID: "agy-inner",
      }),
    ).toBe("antigravity_agy-inner");

    // Control: Codex without Antigravity keeps Codex identity.
    for (const existing of fs.readdirSync(ticketDir)) {
      fs.unlinkSync(path.join(ticketDir, existing));
    }
    expect(probeKey({ CODEX_THREAD_ID: "codex-outer" })).toBe(
      "codex_codex-outer",
    );
  });

  it("PreToolUse invoke_subagent isolates session B from session A's sole active task", () => {
    setSessionTask("conv-a");
    const out = runHook("inject-subagent-context.py", {
      cwd: root,
      conversationId: "conv-b",
      rootConversationId: "conv-b",
      hookEventName: "PreToolUse",
      toolCall: {
        id: "call-iso",
        name: "invoke_subagent",
        args: {
          TypeName: "trellis-implement",
          Prompt: "Implement in session B",
          Role: "Implementer",
        },
      },
    });
    expect(out).toBe("");
  });

  it("SessionStart walks upward from plugin cwd or subdirectory and handles missing .trellis", () => {
    // Process cwd is .agents/plugins/trellis and payload omits cwd.
    const fromPluginCwd = runHook(
      "session-start.py",
      {
        conversationId: "conv-up-1",
        rootConversationId: "conv-up-1",
        hookEventName: "SessionStart",
      },
      {},
      { cwd: pluginDir, relativeScript: true },
    );
    const parsedPlugin = JSON.parse(fromPluginCwd) as {
      injectSteps: { systemMessage: { systemMessage: string } }[];
    };
    expect(parsedPlugin.injectSteps[0]?.systemMessage.systemMessage).toContain(
      "<session-context>",
    );

    // Payload cwd points at a nested subdirectory.
    const fromSubdir = runHook("session-start.py", {
      cwd: path.join(root, "src"),
      conversationId: "conv-up-2",
      rootConversationId: "conv-up-2",
      hookEventName: "SessionStart",
    });
    const parsedSubdir = JSON.parse(fromSubdir) as {
      injectSteps: { systemMessage: { systemMessage: string } }[];
    };
    expect(parsedSubdir.injectSteps[0]?.systemMessage.systemMessage).toContain(
      "<session-context>",
    );

    // No .trellis ancestor anywhere -> exits 0 with {} (no ModuleNotFoundError).
    const orphanDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-orphan-"));
    try {
      const noTrellisOut = runHook(
        "session-start.py",
        {
          cwd: orphanDir,
          conversationId: "conv-up-3",
          rootConversationId: "conv-up-3",
          hookEventName: "SessionStart",
        },
        {},
        { cwd: orphanDir },
      );
      expect(JSON.parse(noTrellisOut)).toEqual({});
    } finally {
      fs.rmSync(orphanDir, { recursive: true, force: true });
    }
  });

  it("trellis-research receives active task path and allows persisting research files", () => {
    const researchAgent = getAllAgents().find(
      (a) => a.name === "trellis-research",
    );
    expect(researchAgent?.content).toContain("Active task: <path>");
    expect(researchAgent?.content.indexOf("Active task: <path>")).toBeLessThan(
      researchAgent?.content.indexOf("task.py current --source") ?? Infinity,
    );

    setSessionTask("conv-res");
    const out = runHook("inject-subagent-context.py", {
      cwd: root,
      conversationId: "conv-res",
      rootConversationId: "conv-res",
      hookEventName: "PreToolUse",
      toolCall: {
        id: "call-res",
        name: "invoke_subagent",
        args: {
          TypeName: "trellis-research",
          Prompt: "Research auth flow",
          Role: "Researcher",
        },
      },
    });
    const parsed = JSON.parse(out) as {
      decision: string;
      overwrite: { Prompt: string };
    };
    expect(parsed.decision).toBe("allow");
    expect(parsed.overwrite.Prompt).toContain(
      "Active task: `.trellis/tasks/12-25-demo`",
    );
    expect(parsed.overwrite.Prompt).toContain("research/");
    expect(parsed.overwrite.Prompt).not.toContain("- Modify any files");
  });
});
