/**
 * Persisted Antigravity (`agy`) session reader.
 *
 * Default layout under user home:
 *   - `~/.gemini/antigravity-cli/brain/<conversation_id>/.system_generated/logs/transcript.jsonl`
 *   - `~/.gemini/antigravity/brain/<conversation_id>/.system_generated/logs/transcript.jsonl`
 *   - `~/.gemini/antigravity-ide/brain/<conversation_id>/.system_generated/logs/transcript.jsonl`
 * Falls back to `transcript_full.jsonl` when `transcript.jsonl` is absent in the
 * same `logs/` directory. Override roots with `TRELLIS_MEM_ANTIGRAVITY_DIRS`
 * (or fallback alias `ANTIGRAVITY_MEM_DIRS`).
 *
 * Verified on `agy 1.6.4`: neither `transcript.jsonl` nor sibling
 * `rehydrate_state.json` records a session `cwd`, so `cwd` is populated only
 * when an entry carries `cwd` or `workspace_paths`. Under `--cwd` scoping,
 * sessions without a known `cwd` are dropped by `sameProject`.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { isBootstrapTurn, stripInjectionTags } from "../dialogue.js";
import { inRangeOverlap, sameProject } from "../filter.js";
import { readJsonl, readJsonlStrict } from "../internal/jsonl.js";
import { antigravityBrainDirs } from "../internal/paths.js";
import { parseTaskPyCommandsAll } from "../phase.js";
import { searchInDialogue } from "../search.js";
import type {
  DialogueTurn,
  MemFilter,
  MemSessionInfo,
  MemWarning,
  SearchHit,
  TaskPyEvent,
} from "../types.js";

// ---------- loose external shapes ----------

interface AntigravityToolCall {
  name?: unknown;
  args?: unknown;
}

interface AntigravityEntry {
  step_index?: unknown;
  source?: unknown;
  type?: unknown;
  status?: unknown;
  created_at?: unknown;
  content?: unknown;
  thinking?: unknown;
  tool_calls?: unknown;
  cwd?: unknown;
  workspace_paths?: unknown;
}

interface AntigravityBuilt {
  turns: DialogueTurn[];
  events: TaskPyEvent[];
}

const SYS_GEN_DIR = ".system_generated";
const LOGS_DIR = "logs";
const TRANSCRIPT_FILE = "transcript.jsonl";
const TRANSCRIPT_FULL_FILE = "transcript_full.jsonl";
const MAX_COMMAND_UNQUOTE_DEPTH = 4;

const ANTIGRAVITY_NOISE_TAGS: readonly string[] = [
  "ADDITIONAL_METADATA",
  "USER_SETTINGS_CHANGE",
  "SYSTEM_MESSAGE",
];

const SHELL_TOOL_NAMES = new Set([
  "run_command",
  "execute_command",
  "shell",
  "bash",
]);

// ---------- discovery & list ----------

function isRealDirectory(p: string): boolean {
  try {
    const st = fs.lstatSync(p);
    return st.isDirectory() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

function isReadableRealFile(p: string): boolean {
  try {
    const st = fs.lstatSync(p);
    if (!st.isFile() || st.isSymbolicLink()) return false;
    fs.accessSync(p, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function resolveTranscriptCandidates(convDir: string): string[] {
  if (!isRealDirectory(convDir)) return [];
  const sysGenDir = path.join(convDir, SYS_GEN_DIR);
  if (!isRealDirectory(sysGenDir)) return [];
  const logsDir = path.join(sysGenDir, LOGS_DIR);
  if (!isRealDirectory(logsDir)) return [];

  const candidates: string[] = [];
  for (const name of [TRANSCRIPT_FILE, TRANSCRIPT_FULL_FILE]) {
    const candidate = path.join(logsDir, name);
    if (isReadableRealFile(candidate)) candidates.push(candidate);
  }
  return candidates;
}

function* iterConversationEntries(
  root: string,
): Generator<{ id: string; filePaths: string[] }> {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }

  // Support passing either a `brain/` directory directly or its parent root
  // (e.g. `~/.gemini/antigravity-cli`). Nested segments are checked with
  // `lstatSync` so symlinks inside the root are never followed.
  const nestedBrain = path.join(root, "brain");
  if (isRealDirectory(nestedBrain)) {
    let nestedEntries: fs.Dirent[];
    try {
      nestedEntries = fs.readdirSync(nestedBrain, { withFileTypes: true });
    } catch {
      nestedEntries = [];
    }
    for (const entry of nestedEntries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const filePaths = resolveTranscriptCandidates(
        path.join(nestedBrain, entry.name),
      );
      if (filePaths.length > 0) yield { id: entry.name, filePaths };
    }
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name === "brain")
      continue;
    const filePaths = resolveTranscriptCandidates(path.join(root, entry.name));
    if (filePaths.length > 0) yield { id: entry.name, filePaths };
  }
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function cwdFromEntry(entry: AntigravityEntry): string | undefined {
  const direct = nonEmptyString(entry.cwd);
  if (direct) return direct;
  if (Array.isArray(entry.workspace_paths)) {
    for (const candidate of entry.workspace_paths) {
      const ws = nonEmptyString(candidate);
      if (ws) return ws;
    }
  }
  return undefined;
}

export function antigravityListSessions(
  f: MemFilter,
  warnings?: MemWarning[],
): MemSessionInfo[] {
  const seenFiles = new Set<string>();
  const byId = new Map<
    string,
    { session: MemSessionInfo; isCompact: boolean }
  >();

  for (const root of antigravityBrainDirs()) {
    for (const { id, filePaths } of iterConversationEntries(root)) {
      for (const filePath of filePaths) {
        const resolvedFile = path.resolve(filePath);
        if (seenFiles.has(resolvedFile)) continue;
        seenFiles.add(resolvedFile);

        const isCompact = path.basename(filePath) === TRANSCRIPT_FILE;
        const existing = byId.get(id);
        if (existing && (existing.isCompact || !isCompact)) continue;

        let cwd: string | undefined;
        let created: string | undefined;
        let lastCreatedAt: string | undefined;

        try {
          readJsonlStrict<AntigravityEntry>(filePath, (entry) => {
            cwd ??= cwdFromEntry(entry);
            const ts = nonEmptyString(entry.created_at);
            if (ts) {
              created ??= ts;
              lastCreatedAt = ts;
            }
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          warnings?.push({
            code: "antigravity-read-failed",
            message: `failed to read Antigravity transcript ${filePath}: ${message}`,
          });
          continue;
        }

        if (f.cwd && !sameProject(cwd, f.cwd)) break;

        let updated = lastCreatedAt;
        if (!updated) {
          try {
            updated = fs.statSync(filePath).mtime.toISOString();
          } catch {
            updated = undefined;
          }
        }

        if (!inRangeOverlap(created, updated, f)) break;

        byId.set(id, {
          isCompact,
          session: {
            platform: "antigravity",
            id,
            cwd,
            created,
            updated,
            filePath,
          },
        });
        break;
      }
    }
  }

  return [...byId.values()].map((entry) => entry.session);
}

// ---------- extract / search / phase ----------

export function antigravityExtractDialogue(s: MemSessionInfo): DialogueTurn[] {
  return buildAntigravityTurnsAndEvents(s).turns;
}

export function antigravitySearch(s: MemSessionInfo, kw: string): SearchHit {
  return searchInDialogue(antigravityExtractDialogue(s), kw);
}

export function collectAntigravityTurnsAndEvents(
  s: MemSessionInfo,
): AntigravityBuilt {
  return buildAntigravityTurnsAndEvents(s);
}

function buildAntigravityTurnsAndEvents(s: MemSessionInfo): AntigravityBuilt {
  const turns: DialogueTurn[] = [];
  const events: TaskPyEvent[] = [];

  readJsonl<AntigravityEntry>(s.filePath, (entry) => {
    if (entry.type === "USER_INPUT") {
      if (typeof entry.content !== "string") return;
      const cleaned = cleanAntigravityUserContent(entry.content);
      if (cleaned && !isBootstrapTurn(cleaned, entry.content.length)) {
        turns.push({ role: "user", text: cleaned });
      }
      return;
    }

    if (entry.type !== "PLANNER_RESPONSE") return;

    collectTaskEvents(entry, turns.length, events);

    if (typeof entry.content !== "string") return;
    const cleaned = stripInjectionTags(entry.content);
    if (cleaned) turns.push({ role: "assistant", text: cleaned });
  });

  return { turns, events };
}

function unwrapUserRequestBlocks(text: string): string {
  const parts: string[] = [];
  let lastIndex = 0;
  for (const match of text.matchAll(
    /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/gi,
  )) {
    const start = match.index ?? 0;
    const before = text.slice(lastIndex, start).trim();
    if (before) parts.push(before);
    const inner = (match[1] ?? "").trim();
    if (inner) parts.push(inner);
    lastIndex = start + match[0].length;
  }
  if (lastIndex === 0) return text;
  const after = text.slice(lastIndex).trim();
  if (after) parts.push(after);
  return parts.join("\n\n");
}

function cleanAntigravityUserContent(raw: string): string {
  let out = raw;
  for (const tag of ANTIGRAVITY_NOISE_TAGS) {
    out = out.replace(
      new RegExp(`<${tag}[^>]*>[\\s\\S]*?</${tag}>`, "gi"),
      "",
    );
  }
  out = unwrapUserRequestBlocks(out);
  return stripInjectionTags(out);
}

/**
 * Unwrap JSON-quoted strings (including multi-layer encoded values such as
 * `"\"\\\"python task.py start ...\\\"\""`) emitted by `agy` transcripts,
 * stopping once the string is no longer JSON-quoted or the depth cap is hit.
 */
function unquoteCommandString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  let current = value;
  for (let depth = 0; depth < MAX_COMMAND_UNQUOTE_DEPTH; depth++) {
    const trimmed = current.trim();
    if (!trimmed) return undefined;
    if (!trimmed.startsWith('"') || !trimmed.endsWith('"')) break;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed !== "string") break;
      current = parsed;
    } catch {
      break;
    }
  }
  return current.trim() ? current : undefined;
}

function commandFromToolArgs(args: unknown): string | undefined {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return undefined;
  }
  const rec = args as { CommandLine?: unknown; command?: unknown };
  return (
    unquoteCommandString(rec.CommandLine) ?? unquoteCommandString(rec.command)
  );
}

function collectTaskEvents(
  entry: AntigravityEntry,
  turnIndex: number,
  events: TaskPyEvent[],
): void {
  if (!Array.isArray(entry.tool_calls)) return;
  const timestamp = nonEmptyString(entry.created_at) ?? "";

  for (const rawCall of entry.tool_calls) {
    if (!rawCall || typeof rawCall !== "object" || Array.isArray(rawCall)) {
      continue;
    }
    const call = rawCall as AntigravityToolCall;
    if (typeof call.name !== "string") continue;
    if (!SHELL_TOOL_NAMES.has(call.name.toLowerCase())) continue;

    const command = commandFromToolArgs(call.args);
    if (!command) continue;

    for (const parsed of parseTaskPyCommandsAll(command)) {
      events.push({
        action: parsed.action,
        timestamp,
        turnIndex,
        ...(parsed.action === "create"
          ? { slug: parsed.slug }
          : { taskDir: parsed.taskDir }),
      });
    }
  }
}
