/**
 * Hermetic unit & public-API tests for the Antigravity (`agy`) mem adapter.
 *
 * Every test points `TRELLIS_MEM_ANTIGRAVITY_DIRS` at a per-test tmpdir so real
 * `~/.gemini/` directories are never touched.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const openSyncHook = vi.hoisted(() => ({
  handler: null as
    | ((
        actualOpenSync: typeof fs.openSync,
        ...args: Parameters<typeof fs.openSync>
      ) => ReturnType<typeof fs.openSync>)
    | null,
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    openSync: (...args: Parameters<typeof actual.openSync>) =>
      openSyncHook.handler
        ? openSyncHook.handler(actual.openSync, ...args)
        : actual.openSync(...args),
  };
});

import {
  antigravityExtractDialogue,
  antigravityListSessions,
  antigravitySearch,
  collectAntigravityTurnsAndEvents,
} from "../../src/mem/adapters/antigravity.js";
import {
  extractMemDialogue,
  listMemProjects,
  listMemSessions,
  searchMemSessions,
} from "../../src/mem/index.js";
import { antigravityBrainDirs } from "../../src/mem/internal/paths.js";
import type { MemFilter } from "../../src/mem/types.js";

function mkFilter(overrides: Partial<MemFilter> = {}): MemFilter {
  return { platform: "all", limit: 50, cwd: undefined, ...overrides };
}

function writeTranscriptLines(file: string, lines: readonly string[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.join("\n") + "\n", "utf8");
}

function writeTranscript(file: string, events: readonly unknown[]): void {
  writeTranscriptLines(
    file,
    events.map((event) => JSON.stringify(event)),
  );
}

function transcriptPath(
  brainDir: string,
  conversationId: string,
  fileName: "transcript.jsonl" | "transcript_full.jsonl" = "transcript.jsonl",
): string {
  return path.join(
    brainDir,
    conversationId,
    ".system_generated",
    "logs",
    fileName,
  );
}

describe("antigravity adapter", () => {
  const savedEnv = process.env.TRELLIS_MEM_ANTIGRAVITY_DIRS;
  const savedAliasEnv = process.env.ANTIGRAVITY_MEM_DIRS;
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-mem-agy-"));
    process.env.TRELLIS_MEM_ANTIGRAVITY_DIRS = "";
    delete process.env.ANTIGRAVITY_MEM_DIRS;
  });

  afterEach(() => {
    if (savedEnv === undefined) delete process.env.TRELLIS_MEM_ANTIGRAVITY_DIRS;
    else process.env.TRELLIS_MEM_ANTIGRAVITY_DIRS = savedEnv;
    if (savedAliasEnv === undefined) delete process.env.ANTIGRAVITY_MEM_DIRS;
    else process.env.ANTIGRAVITY_MEM_DIRS = savedAliasEnv;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("returns empty roots and sessions when override is empty or missing", () => {
    expect(antigravityBrainDirs()).toEqual([]);
    expect(antigravityListSessions(mkFilter())).toEqual([]);

    // Fallback alias ANTIGRAVITY_MEM_DIRS with explicit empty string must not
    // fall back to real ~/.gemini/ defaults.
    delete process.env.TRELLIS_MEM_ANTIGRAVITY_DIRS;
    process.env.ANTIGRAVITY_MEM_DIRS = "";
    expect(antigravityBrainDirs()).toEqual([]);
    expect(antigravityListSessions(mkFilter())).toEqual([]);

    process.env.ANTIGRAVITY_MEM_DIRS = "   ";
    expect(antigravityBrainDirs()).toEqual([]);

    // Primary env var takes precedence even when empty.
    const brain = path.join(tmpRoot, "brain");
    process.env.ANTIGRAVITY_MEM_DIRS = brain;
    process.env.TRELLIS_MEM_ANTIGRAVITY_DIRS = "";
    expect(antigravityBrainDirs()).toEqual([]);

    // Relative override path resolves to an absolute MemSessionInfo.filePath.
    delete process.env.TRELLIS_MEM_ANTIGRAVITY_DIRS;
    const relFile = transcriptPath(brain, "conv-rel");
    writeTranscript(relFile, [
      {
        type: "USER_INPUT",
        created_at: "2026-12-25T10:00:00Z",
        content: "<USER_REQUEST>\nrel\n</USER_REQUEST>",
      },
    ]);
    const relBrain = path.relative(process.cwd(), brain);
    process.env.ANTIGRAVITY_MEM_DIRS = relBrain;
    expect(antigravityBrainDirs()).toEqual([path.resolve(relBrain)]);
    const [relSession] = antigravityListSessions(mkFilter());
    expect(relSession?.filePath).toBe(path.resolve(relFile));
    expect(path.isAbsolute(relSession?.filePath ?? "")).toBe(true);

    process.env.TRELLIS_MEM_ANTIGRAVITY_DIRS = path.join(
      tmpRoot,
      "does-not-exist",
    );
    expect(antigravityListSessions(mkFilter())).toEqual([]);
  });

  it("skips nested symlink components and falls back when transcript.jsonl is a directory", () => {
    const brain = path.join(tmpRoot, "brain");
    const outside = path.join(tmpRoot, "outside");
    process.env.TRELLIS_MEM_ANTIGRAVITY_DIRS = brain;

    const outsideLogs = path.join(outside, "logs");
    writeTranscript(path.join(outsideLogs, "transcript.jsonl"), [
      {
        type: "USER_INPUT",
        created_at: "2026-12-25T10:00:00Z",
        content: "<USER_REQUEST>\nescaped via symlink\n</USER_REQUEST>",
      },
    ]);

    // Symlinked `logs` directory must be skipped.
    const symlinkLogsParent = path.join(
      brain,
      "conv-symlink-logs",
      ".system_generated",
    );
    fs.mkdirSync(symlinkLogsParent, { recursive: true });
    fs.symlinkSync(
      outsideLogs,
      path.join(symlinkLogsParent, "logs"),
      "junction",
    );

    // Optional file-symlink check (may require privileges on Windows).
    const fileSymlinkLogs = path.join(
      brain,
      "conv-symlink-file",
      ".system_generated",
      "logs",
    );
    fs.mkdirSync(fileSymlinkLogs, { recursive: true });
    let createdFileSymlink = false;
    try {
      fs.symlinkSync(
        path.join(outsideLogs, "transcript.jsonl"),
        path.join(fileSymlinkLogs, "transcript.jsonl"),
        "file",
      );
      createdFileSymlink = true;
    } catch {
      /* unprivileged Windows environment cannot create file symlinks */
    }

    // `transcript.jsonl` as a directory must fall back to `transcript_full.jsonl`
    // without throwing EISDIR.
    const dirFallbackLogs = path.join(
      brain,
      "conv-dir-fallback",
      ".system_generated",
      "logs",
    );
    fs.mkdirSync(path.join(dirFallbackLogs, "transcript.jsonl"), {
      recursive: true,
    });
    const fallbackFullFile = path.join(dirFallbackLogs, "transcript_full.jsonl");
    writeTranscript(fallbackFullFile, [
      {
        type: "USER_INPUT",
        created_at: "2026-12-25T11:00:00Z",
        content: "<USER_REQUEST>\nfallback ok\n</USER_REQUEST>",
      },
    ]);

    const sessions = antigravityListSessions(mkFilter());
    expect(sessions.map((s) => s.id)).toEqual(["conv-dir-fallback"]);
    expect(sessions[0]?.filePath).toBe(fallbackFullFile);
    if (createdFileSymlink) {
      expect(sessions.some((s) => s.id === "conv-symlink-file")).toBe(false);
    }
  });

  it("emits a warning and falls back to transcript_full.jsonl when transcript.jsonl fails to open", () => {
    const brain = path.join(tmpRoot, "brain");
    process.env.TRELLIS_MEM_ANTIGRAVITY_DIRS = brain;

    const compactFile = transcriptPath(
      brain,
      "conv-open-fail",
      "transcript.jsonl",
    );
    const fullFile = transcriptPath(
      brain,
      "conv-open-fail",
      "transcript_full.jsonl",
    );
    writeTranscript(compactFile, [
      {
        type: "USER_INPUT",
        created_at: "2026-12-25T10:00:00Z",
        content: "<USER_REQUEST>\nunreadable compact\n</USER_REQUEST>",
      },
    ]);
    writeTranscript(fullFile, [
      {
        type: "USER_INPUT",
        created_at: "2026-12-25T11:00:00Z",
        content: "<USER_REQUEST>\nfallback full readable\n</USER_REQUEST>",
      },
    ]);

    openSyncHook.handler = (actualOpenSync, ...args) => {
      const target = args[0];
      if (
        typeof target === "string" &&
        path.resolve(target) === path.resolve(compactFile)
      ) {
        const err = new Error(
          `EACCES: permission denied, open '${target}'`,
        ) as NodeJS.ErrnoException;
        err.code = "EACCES";
        throw err;
      }
      return actualOpenSync(...args);
    };

    try {
      const warnings: { code: string; message: string }[] = [];
      const sessions = antigravityListSessions(mkFilter(), warnings);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]?.code).toBe("antigravity-read-failed");
      expect(warnings[0]?.message).toContain(compactFile);
      expect(sessions.map((s) => s.id)).toEqual(["conv-open-fail"]);
      expect(sessions[0]?.filePath).toBe(fullFile);
    } finally {
      openSyncHook.handler = null;
    }
  });

  it("discovers sessions across brain dirs, parent roots, and transcript_full fallback", () => {
    const cliBrain = path.join(tmpRoot, "antigravity-cli", "brain");
    const ideRoot = path.join(tmpRoot, "antigravity-ide");
    const ideBrain = path.join(ideRoot, "brain");

    // Dedup check: include both cliBrain and its duplicate resolved path.
    process.env.TRELLIS_MEM_ANTIGRAVITY_DIRS = [
      cliBrain,
      path.join(cliBrain, "."),
      ideRoot,
    ].join(path.delimiter);

    const compactId = "conv-compact";
    const fullOnlyId = "conv-full-only";
    const bothId = "conv-both";

    const compactFile = transcriptPath(cliBrain, compactId);
    const fullOnlyFile = transcriptPath(
      ideBrain,
      fullOnlyId,
      "transcript_full.jsonl",
    );
    const bothCompact = transcriptPath(cliBrain, bothId, "transcript.jsonl");
    const bothFull = transcriptPath(ideBrain, bothId, "transcript_full.jsonl");

    writeTranscript(compactFile, [
      {
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        created_at: "2026-12-20T09:00:00Z",
        content: "<USER_REQUEST>\nhello compact\n</USER_REQUEST>",
      },
    ]);
    writeTranscript(fullOnlyFile, [
      {
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        created_at: "2026-12-21T10:00:00Z",
        content: "<USER_REQUEST>\nhello full fallback\n</USER_REQUEST>",
      },
    ]);
    writeTranscript(bothCompact, [
      {
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        created_at: "2026-12-22T11:00:00Z",
        content: "<USER_REQUEST>\npreferred compact\n</USER_REQUEST>",
      },
    ]);
    writeTranscript(bothFull, [
      {
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        created_at: "2026-12-22T11:00:00Z",
        content: "<USER_REQUEST>\nshould not pick full\n</USER_REQUEST>",
      },
    ]);

    const sessions = antigravityListSessions(mkFilter());
    expect(sessions.map((s) => s.id).sort()).toEqual([
      bothId,
      compactId,
      fullOnlyId,
    ]);
    expect(sessions.every((s) => s.platform === "antigravity")).toBe(true);
    expect(sessions.find((s) => s.id === fullOnlyId)?.filePath).toBe(
      fullOnlyFile,
    );
    expect(sessions.find((s) => s.id === bothId)?.filePath).toBe(bothCompact);
  });

  it("filters sessions by overlap date range and cwd / workspace_paths", () => {
    const brain = path.join(tmpRoot, "brain");
    process.env.TRELLIS_MEM_ANTIGRAVITY_DIRS = brain;

    const repoCwd = path.join(tmpRoot, "repo-alpha");
    const subCwd = path.join(repoCwd, "packages", "core");
    const otherCwd = path.join(tmpRoot, "repo-beta");

    // Cross-day session created before --since but updated inside window.
    writeTranscript(transcriptPath(brain, "conv-cross-day"), [
      {
        type: "USER_INPUT",
        created_at: "2026-12-01T08:00:00Z",
        cwd: subCwd,
        content: "<USER_REQUEST>\nstart\n</USER_REQUEST>",
      },
      {
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-10T12:00:00Z",
        content: "still active",
      },
    ]);
    // Workspace-paths metadata.
    writeTranscript(transcriptPath(brain, "conv-ws"), [
      {
        type: "USER_INPUT",
        created_at: "2026-12-02T08:00:00Z",
        workspace_paths: [repoCwd],
        content: "<USER_REQUEST>\nworkspace session\n</USER_REQUEST>",
      },
    ]);
    // Different repo.
    writeTranscript(transcriptPath(brain, "conv-other"), [
      {
        type: "USER_INPUT",
        created_at: "2026-12-10T08:00:00Z",
        cwd: otherCwd,
        content: "<USER_REQUEST>\nother repo\n</USER_REQUEST>",
      },
    ]);
    // No cwd metadata.
    writeTranscript(transcriptPath(brain, "conv-no-cwd"), [
      {
        type: "USER_INPUT",
        created_at: "2026-12-10T08:00:00Z",
        content: "<USER_REQUEST>\nunknown cwd\n</USER_REQUEST>",
      },
    ]);

    const scoped = antigravityListSessions(mkFilter({ cwd: repoCwd }));
    expect(scoped.map((s) => s.id).sort()).toEqual([
      "conv-cross-day",
      "conv-ws",
    ]);

    const ranged = antigravityListSessions(
      mkFilter({
        since: new Date("2026-12-05T00:00:00Z"),
        until: new Date("2026-12-09T23:59:59.999Z"),
      }),
    );
    expect(ranged.map((s) => s.id)).toEqual(["conv-cross-day"]);
  });

  it("extracts dialogue cleanly, strips tags, skips GENERIC/thinking/empty/malformed lines", () => {
    const brain = path.join(tmpRoot, "brain");
    process.env.TRELLIS_MEM_ANTIGRAVITY_DIRS = brain;

    const file = transcriptPath(brain, "conv-clean");
    writeTranscriptLines(file, [
      JSON.stringify({
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        created_at: "2026-12-25T12:00:00Z",
        content:
          "<USER_REQUEST>\nImplement <system-reminder>hidden</system-reminder>antigravity mem\n</USER_REQUEST>\n" +
          "<ADDITIONAL_METADATA>\nlocal time: 2026-12-25\n</ADDITIONAL_METADATA>\n" +
          "<USER_SETTINGS_CHANGE>\nModel changed\n</USER_SETTINGS_CHANGE>",
      }),
      "{broken json line",
      JSON.stringify("not-an-object"),
      JSON.stringify({
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-25T12:00:01Z",
        content: "   ",
        thinking: "secret reasoning that must be dropped",
      }),
      JSON.stringify({
        step_index: 2,
        source: "MODEL",
        type: "GENERIC",
        created_at: "2026-12-25T12:00:02Z",
        content: "tool output noise",
      }),
      JSON.stringify({
        step_index: 3,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-25T12:00:03Z",
        content: "Added the adapter for antigravity mem.",
        thinking: "more internal thought",
      }),
      JSON.stringify({
        step_index: 4,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        created_at: "2026-12-25T12:00:04Z",
        content:
          "Plain follow-up question<SYSTEM_MESSAGE>system notice</SYSTEM_MESSAGE>",
      }),
    ]);

    const [session] = antigravityListSessions(mkFilter());
    expect(session).toBeDefined();
    if (!session) return;

    const turns = antigravityExtractDialogue(session);
    expect(turns).toEqual([
      { role: "user", text: "Implement antigravity mem" },
      { role: "assistant", text: "Added the adapter for antigravity mem." },
      { role: "user", text: "Plain follow-up question" },
    ]);

    const hit = antigravitySearch(session, "antigravity mem");
    expect(hit.userCount).toBe(2);
    expect(hit.asstCount).toBe(2);
    expect(hit.count).toBe(4);
    expect(antigravitySearch(session, "antigravity").count).toBe(2);
    expect(antigravitySearch(session, "secret reasoning").count).toBe(0);
    expect(antigravitySearch(session, "tool output noise").count).toBe(0);
    expect(antigravitySearch(session, "Model changed").count).toBe(0);
  });

  it("strips noise tags before unwrapping USER_REQUEST and preserves adjacent text and multiple blocks", () => {
    const brain = path.join(tmpRoot, "brain");
    process.env.TRELLIS_MEM_ANTIGRAVITY_DIRS = brain;

    writeTranscript(transcriptPath(brain, "conv-noise-order"), [
      {
        step_index: 0,
        type: "USER_INPUT",
        created_at: "2026-12-25T12:00:00Z",
        content:
          "Real question <ADDITIONAL_METADATA>prior: <USER_REQUEST>hidden</USER_REQUEST></ADDITIONAL_METADATA>",
      },
      {
        step_index: 1,
        type: "USER_INPUT",
        created_at: "2026-12-25T12:01:00Z",
        content:
          "Intro\n<USER_REQUEST>\nFirst block\n</USER_REQUEST>\nMiddle<USER_SETTINGS_CHANGE>drop me</USER_SETTINGS_CHANGE>\n<USER_REQUEST>\nSecond block\n</USER_REQUEST>\nTrailing",
      },
    ]);

    const [session] = antigravityListSessions(mkFilter());
    expect(session).toBeDefined();
    if (!session) return;

    expect(antigravityExtractDialogue(session)).toEqual([
      { role: "user", text: "Real question" },
      {
        role: "user",
        text: "Intro\n\nFirst block\n\nMiddle\n\nSecond block\n\nTrailing",
      },
    ]);
  });

  it("extracts task.py phase events from plain and JSON-quoted CommandLine and command fallback", () => {
    const brain = path.join(tmpRoot, "brain");
    process.env.TRELLIS_MEM_ANTIGRAVITY_DIRS = brain;

    writeTranscript(transcriptPath(brain, "conv-phase"), [
      {
        step_index: 0,
        type: "USER_INPUT",
        created_at: "2026-12-25T10:00:00Z",
        content: "<USER_REQUEST>\nwarmup\n</USER_REQUEST>",
      },
      {
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-25T10:01:00Z",
        content: "brainstorm note",
        tool_calls: [
          {
            name: "write_file",
            args: {
              Path: "notes.md",
              Content: "task.py create --slug should-be-ignored",
            },
          },
          {
            name: "run_command",
            args: {
              CommandLine: JSON.stringify(
                'python ./.trellis/scripts/task.py create "AGY mem" --slug agy-mem',
              ),
            },
          },
        ],
      },
      {
        step_index: 2,
        type: "USER_INPUT",
        created_at: "2026-12-25T10:02:00Z",
        content: "<USER_REQUEST>\nlet us start coding\n</USER_REQUEST>",
      },
      {
        step_index: 3,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-25T10:03:00Z",
        content: "starting implementation",
        tool_calls: [
          {
            name: "run_command",
            args: {
              CommandLine:
                "python3 ./.trellis/scripts/task.py start .trellis/tasks/12-25-agy-mem",
            },
          },
        ],
      },
      {
        step_index: 4,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-25T10:04:00Z",
        tool_calls: [
          {
            name: "shell",
            args: {
              command: JSON.stringify(
                "task.py create --slug second-window",
              ),
            },
          },
        ],
      },
      {
        step_index: 5,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-25T10:05:00Z",
        tool_calls: [
          {
            name: "run_command",
            args: {
              CommandLine: JSON.stringify(
                JSON.stringify(
                  "python .trellis/scripts/task.py start .trellis/tasks/12-25-second-window",
                ),
              ),
            },
          },
        ],
      },
    ]);

    const [session] = antigravityListSessions(mkFilter());
    expect(session).toBeDefined();
    if (!session) return;

    const { turns, events } = collectAntigravityTurnsAndEvents(session);
    expect(turns).toHaveLength(4);
    expect(events).toEqual([
      {
        action: "create",
        timestamp: "2026-12-25T10:01:00Z",
        turnIndex: 1,
        slug: "agy-mem",
      },
      {
        action: "start",
        timestamp: "2026-12-25T10:03:00Z",
        turnIndex: 3,
        taskDir: ".trellis/tasks/12-25-agy-mem",
      },
      {
        action: "create",
        timestamp: "2026-12-25T10:04:00Z",
        turnIndex: 4,
        slug: "second-window",
      },
      {
        action: "start",
        timestamp: "2026-12-25T10:05:00Z",
        turnIndex: 4,
        taskDir: ".trellis/tasks/12-25-second-window",
      },
    ]);
  });

  it("integrates with public mem APIs (list, search, extract --phase, projects)", () => {
    const brain = path.join(tmpRoot, "brain");
    process.env.TRELLIS_MEM_ANTIGRAVITY_DIRS = brain;
    const cwd = path.join(tmpRoot, "project-x");

    writeTranscript(transcriptPath(brain, "conv-api"), [
      {
        step_index: 0,
        type: "USER_INPUT",
        created_at: "2026-12-25T12:00:00Z",
        cwd,
        content: "<USER_REQUEST>\nwarmup cardamom\n</USER_REQUEST>",
      },
      {
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-25T12:01:00Z",
        content: "brainstorm turn",
        tool_calls: [
          {
            name: "run_command",
            args: {
              CommandLine: JSON.stringify("task.py create --slug cardamom-api"),
            },
          },
        ],
      },
      {
        step_index: 2,
        type: "USER_INPUT",
        created_at: "2026-12-25T12:02:00Z",
        content: "<USER_REQUEST>\nimplement now\n</USER_REQUEST>",
      },
      {
        step_index: 3,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-25T12:03:00Z",
        content: "done",
        tool_calls: [
          {
            name: "run_command",
            args: {
              CommandLine:
                "task.py start .trellis/tasks/12-25-cardamom-api",
            },
          },
        ],
      },
    ]);

    const listed = listMemSessions({
      filter: { platform: "antigravity", cwd },
    });
    expect(listed.map((s) => s.id)).toEqual(["conv-api"]);

    const searched = searchMemSessions({
      keyword: "cardamom",
      filter: { platform: "antigravity", cwd },
    });
    expect(searched.matches.map((m) => m.session.id)).toEqual(["conv-api"]);

    const extracted = extractMemDialogue({
      sessionId: "conv-api",
      filter: { platform: "antigravity", cwd },
      phase: "brainstorm",
    });
    expect(extracted.windows).toEqual([
      { label: "cardamom-api", startTurn: 1, endTurn: 3 },
    ]);
    expect(extracted.turns.map((t) => t.text)).toEqual([
      "brainstorm turn",
      "implement now",
    ]);

    const projects = listMemProjects({
      filter: { platform: "antigravity" },
    });
    expect(projects).toEqual([
      {
        cwd,
        last_active: "2026-12-25T12:03:00Z",
        sessions: 1,
        by_platform: {
          antigravity: 1,
          claude: 0,
          codex: 0,
          devin: 0,
          grok: 0,
          opencode: 0,
          pi: 0,
          zcode: 0,
        },
      },
    ]);
  });
});
