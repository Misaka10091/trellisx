import path from "node:path";

import { detectHost, type HostAdapter } from "../host/index.js";
import { isWithin, lstatIfPresent, managedPath, readOptionalText } from "../internal/project-fs.js";
import { isPlainObject } from "../task/schema.js";
import { requireTrellisRoot, type TrellisRoot } from "../task/worktree.js";
import { getDeveloperWorkflow } from "./developer.js";

const NATIVE_WORKFLOW_ID = "native";
const WORKFLOW_ID_RE = /^[A-Za-z0-9_-]+$/u;
const TRUE_CONFIG_VALUES = new Set(["true", "yes", "1", "on"]);
const FALSE_CONFIG_VALUES = new Set(["false", "no", "0", "off"]);

export interface WorkflowOptions {
  taskDir?: string;
  taskWorkflow?: string;
  env?: NodeJS.ProcessEnv;
  hostAdapters?: readonly HostAdapter[];
  fallbackWorkflowContent?: (id: string) => string | null;
}

export interface EffectiveWorkflow {
  id: string | null;
  source: "task" | "env" | "developer" | "config" | "host" | "global";
  path: string;
  content: string | null;
  phaseIndex: string | null;
  warnings: string[];
}

function parseConfigBool(value: string | null): boolean | null {
  if (value === null) return null;
  const normalized = value.trim().toLowerCase();
  if (TRUE_CONFIG_VALUES.has(normalized)) return true;
  if (FALSE_CONFIG_VALUES.has(normalized)) return false;
  return null;
}

/** Read top-level scalar settings consumed by workspace primitives. */
export function readWorkspaceSetting(
  root: string,
  key: "default_workflow" | "max_journal_lines" | "host_workflow_routing",
): string | null {
  const text = readOptionalText(managedPath(root, ".trellis", "config.yaml"));
  let found: string | null = null;
  const pattern = new RegExp(`^${key}\\s*:(.*)$`, "u");
  for (const line of text?.split(/\r?\n/u) ?? []) {
    const match = pattern.exec(line);
    if (!match) continue;
    const raw = match[1].trim();
    let quote: string | undefined;
    let end = raw.length;
    for (let i = 0; i < raw.length; i++) {
      const char = raw[i];
      if (quote) {
        if (char === quote) quote = undefined;
      } else if (char === "'" || char === '"') {
        quote = char;
      } else if (char === "#" && (i === 0 || /\s/u.test(raw[i - 1]))) {
        end = i;
        break;
      }
    }
    const value = raw.slice(0, end).trim();
    const first = value[0];
    const quoted = (first === '"' || first === "'") && value.length > 1 && value.endsWith(first);
    found = (quoted ? value.slice(1, -1).trim() : value) || null;
  }
  return found;
}

/**
 * Determine whether host-based automatic workflow routing is enabled.
 *
 * Precedence: `TRELLIS_HOST_WORKFLOW_ROUTING` env var > `config.yaml`
 * `host_workflow_routing` > `true` (default).
 * Env values are matched strictly via `trim().toLowerCase()` (no quote or
 * comment stripping); missing or unrecognized values fall through to config.
 */
export function isHostWorkflowRoutingEnabled(
  root: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const parsedEnv = parseConfigBool(env.TRELLIS_HOST_WORKFLOW_ROUTING ?? null);
  if (parsedEnv !== null) return parsedEnv;
  const parsedConfig = parseConfigBool(
    readWorkspaceSetting(root, "host_workflow_routing"),
  );
  return parsedConfig ?? true;
}

function readTaskPin(roots: TrellisRoot, taskDir: string): string | null {
  const absolute = path.resolve(roots.repoRoot, taskDir);
  const checkouts = roots.mainWorktreeRoot ? [roots.repoRoot, roots.mainWorktreeRoot] : [roots.repoRoot];
  const root = checkouts.find(candidate => {
    const tasks = path.join(candidate, ".trellis", "tasks");
    return absolute !== tasks && isWithin(tasks, absolute);
  });
  if (!root) throw new Error(`Task directory is outside Trellis tasks: ${taskDir}`);
  const file = managedPath(root, absolute, "task.json");
  try {
    const parsed: unknown = JSON.parse(readOptionalText(file) ?? "null");
    if (isPlainObject(parsed) && typeof parsed.workflow === "string") return parsed.workflow || null;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return null;
}

function findWorkflowVariant(roots: TrellisRoot, id: string): string | null {
  const checkouts = roots.mainWorktreeRoot
    ? [roots.repoRoot, roots.mainWorktreeRoot]
    : [roots.repoRoot];
  for (const checkout of checkouts) {
    const file = managedPath(checkout, ".trellis", "workflows", `${id}.md`);
    if (lstatIfPresent(file)?.isFile()) return file;
  }
  return null;
}

function phaseIndex(markdown: string | null): string | null {
  if (!markdown) return null;
  const match = /^## Phase Index[\t ]*\r?$/mu.exec(markdown);
  if (!match) return null;
  return markdown.slice(match.index + match[0].length).split(/^#{1,2}[\t ]/mu, 1)[0].trim() || null;
}

function workflowResult(
  file: string, source: EffectiveWorkflow["source"], id: string | null, warnings: string[],
): EffectiveWorkflow {
  const content = readOptionalText(file);
  return { id, source, path: file, content, phaseIndex: phaseIndex(content), warnings };
}

export function resolveEffectiveWorkflow(repoRoot: string, options: WorkflowOptions = {}): EffectiveWorkflow {
  const roots = requireTrellisRoot(repoRoot);
  const root = roots.repoRoot;
  const env = options.env ?? process.env;
  const warnings: string[] = [];
  const globalFile = managedPath(root, ".trellis", "workflow.md");

  function variant(
    rawId: string | null | undefined,
    source: "task" | "env" | "developer" | "config",
  ): EffectiveWorkflow | null {
    const id = rawId?.trim() ?? "";
    if (!id) return null;
    if (!WORKFLOW_ID_RE.test(id)) {
      if (source === "task") warnings.push(`Invalid task workflow id: ${JSON.stringify(id)}`);
      return null;
    }
    const file = findWorkflowVariant(roots, id);
    if (file) return workflowResult(file, source, id, warnings);
    // Explicit `native` selection suppresses lower layers (including host
    // auto-routing) even when `.trellis/workflows/native.md` is absent.
    if (id === NATIVE_WORKFLOW_ID) {
      return workflowResult(globalFile, source, NATIVE_WORKFLOW_ID, warnings);
    }
    if (source === "task") warnings.push(`Task workflow is missing: .trellis/workflows/${id}.md`);
    return null;
  }

  function hostVariant(): EffectiveWorkflow | null {
    if (!isHostWorkflowRoutingEnabled(root, env)) return null;
    const host = detectHost(env, options.hostAdapters);
    const id = host.defaultWorkflowId?.trim() ?? "";
    if (!id || !WORKFLOW_ID_RE.test(id)) return null;
    const file = findWorkflowVariant(roots, id);
    if (file) return workflowResult(file, "host", id, warnings);
    if (id === NATIVE_WORKFLOW_ID) {
      return workflowResult(globalFile, "host", NATIVE_WORKFLOW_ID, warnings);
    }
    const fallback = options.fallbackWorkflowContent?.(id) ?? null;
    if (fallback !== null) {
      return {
        id,
        source: "host",
        path: `bundled:host/${id}`,
        content: fallback,
        phaseIndex: phaseIndex(fallback),
        warnings,
      };
    }
    return null;
  }

  const pin = options.taskWorkflow ?? (options.taskDir ? readTaskPin(roots, options.taskDir) : null);
  return variant(pin, "task")
    ?? variant(env.TRELLIS_WORKFLOW, "env")
    ?? variant(getDeveloperWorkflow(root), "developer")
    ?? variant(readWorkspaceSetting(root, "default_workflow"), "config")
    ?? hostVariant()
    ?? workflowResult(globalFile, "global", null, warnings);
}

/** Match the hook's tag grammar. The last non-empty block for a status wins. */
export function extractWorkflowStateBlock(markdown: string, status: string): string | null {
  const blocks = /\[workflow-state:([A-Za-z0-9_-]+)\]\s*\n(.*?)\n\s*\[\/workflow-state:\1\]/gsu;
  let result: string | null = null;
  for (const match of markdown.replaceAll("\r\n", "\n").matchAll(blocks)) {
    const body = match[2].trim();
    if (match[1] === status && body) result = body;
  }
  return result;
}
