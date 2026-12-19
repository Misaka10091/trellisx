import path from "node:path";

import { isWithin, lstatIfPresent, managedPath, readOptionalText } from "../internal/project-fs.js";
import { isPlainObject } from "../task/schema.js";
import { requireTrellisRoot, type TrellisRoot } from "../task/worktree.js";
import { getDeveloperWorkflow } from "./developer.js";

export interface WorkflowOptions {
  taskDir?: string;
  taskWorkflow?: string;
}

export interface EffectiveWorkflow {
  id: string | null;
  source: "task" | "developer" | "config" | "global";
  path: string;
  content: string | null;
  phaseIndex: string | null;
  warnings: string[];
}

/** Read the two top-level scalar settings consumed by workspace primitives. */
export function readWorkspaceSetting(root: string, key: "default_workflow" | "max_journal_lines"): string | null {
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
  const warnings: string[] = [];
  function variant(id: string | null, source: "task" | "developer" | "config"): EffectiveWorkflow | null {
    if (!id) return null;
    if (!/^[A-Za-z0-9_-]+$/u.test(id)) {
      if (source === "task") warnings.push(`Invalid task workflow id: ${JSON.stringify(id)}`);
      return null;
    }
    const file = managedPath(root, ".trellis", "workflows", `${id}.md`);
    if (lstatIfPresent(file)?.isFile()) return workflowResult(file, source, id, warnings);
    if (source === "task") warnings.push(`Task workflow is missing: .trellis/workflows/${id}.md`);
    return null;
  }
  const pin = options.taskWorkflow ?? (options.taskDir ? readTaskPin(roots, options.taskDir) : null);
  return variant(pin, "task")
    ?? variant(getDeveloperWorkflow(root), "developer")
    ?? variant(readWorkspaceSetting(root, "default_workflow"), "config")
    ?? workflowResult(managedPath(root, ".trellis", "workflow.md"), "global", null, warnings);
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
