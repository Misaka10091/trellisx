/* global process, console */
/**
 * Trellis Workflow State Injection Plugin
 *
 * Per-turn UserPromptSubmit equivalent for OpenCode.
 *
 * On every model request, inject a short <workflow-state> breadcrumb
 * into the in-memory copy of the latest user message via
 * `experimental.chat.messages.transform`. Stored history and the TUI
 * are not modified (issue #553). Breadcrumb text is pulled exclusively
 * from the project's workflow.md [workflow-state:STATUS] tag blocks —
 * workflow.md is the single source of truth. When the active task's
 * task.json selects a workflow variant ("workflow": "<id>"), the tag
 * blocks are read from .trellis/workflows/<id>.md instead (missing
 * variant file → one stderr warning + fallback through personal/team/global
 * defaults; see
 * resolveWorkflowMd). There are no fallback
 * tables in this plugin: when workflow.md is missing or a tag is
 * absent, the breadcrumb degrades to a generic
 * "Refer to workflow.md for current step." line so users see (and fix)
 * the broken state instead of the plugin silently masking it.
 *
 * Silently skips when:
 *   - No .trellis/ directory
 *   - No active task in the session runtime context
 *   - task.json malformed or missing status
 */

import { existsSync, lstatSync, readFileSync, realpathSync } from "fs"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "path"
import {
  MESSAGES_TRANSFORM_HOOK,
  latestUserPromptText,
  platformInputFromMessages,
  prependEphemeralText,
} from "../lib/context-visibility.js"
import { TrellisContext, debugLog, isTrellisSubagent } from "../lib/trellis-context.js"

// Supports STATUS values with letters, digits, underscores, hyphens
// (so "in-review" / "blocked-by-team" work alongside "in_progress").
const TAG_RE = /\[workflow-state:([A-Za-z0-9_-]+)\]\s*\n([\s\S]*?)\n\s*\[\/workflow-state:\1\]/g

// Escape hatch for the per-turn breadcrumb (issue #427). Mirrors
// `common.config.get_prompt_injection_config()` / the shared Python hook's
// `_resolve_skip_keyword()` + `prompt_has_skip_keyword()`.
const DEFAULT_PROMPT_INJECTION_SKIP_KEYWORD = "no-trellis"

function stripInlineComment(value) {
  let inQuote = null
  for (let idx = 0; idx < value.length; idx++) {
    const ch = value[idx]
    if (inQuote) {
      if (ch === inQuote) inQuote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch
      continue
    }
    if (ch === "#" && (idx === 0 || /\s/.test(value[idx - 1]))) return value.slice(0, idx)
  }
  return value
}

function unquoteYaml(s) {
  if (s.length >= 2 && s[0] === s[s.length - 1] && (s[0] === '"' || s[0] === "'")) return s.slice(1, -1)
  return s
}

/**
 * Line-based parser for ONLY the `prompt_injection:` block of
 * `.trellis/config.yaml`. Not a general YAML parser — mirrors
 * `common.config.get_prompt_injection_config()` semantics for this section
 * only (missing key keeps the default; non-string value keeps the default).
 */
function readSkipKeyword(directory) {
  const path = join(directory, ".trellis", "config.yaml")
  if (!existsSync(path)) return DEFAULT_PROMPT_INJECTION_SKIP_KEYWORD
  let text
  try {
    text = readFileSync(path, "utf-8")
  } catch {
    return DEFAULT_PROMPT_INJECTION_SKIP_KEYWORD
  }

  let inSection = false
  let sectionIndent = -1
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!inSection) {
      if (/^prompt_injection\s*:\s*(#.*)?$/.test(trimmed)) {
        inSection = true
        sectionIndent = rawLine.length - rawLine.trimStart().length
      }
      continue
    }
    if (!trimmed || trimmed.startsWith("#")) continue
    const indent = rawLine.length - rawLine.trimStart().length
    if (indent <= sectionIndent) break
    const m = trimmed.match(/^skip_keyword\s*:\s*(.*)$/)
    if (!m) continue
    return unquoteYaml(stripInlineComment(m[1]).trim())
  }
  return DEFAULT_PROMPT_INJECTION_SKIP_KEYWORD
}

/**
 * Case-insensitive, word-boundary match of `keyword` in `text`. Hyphen
 * counts as a word char so "no-trellisx" / "xno-trellis" don't match, but
 * punctuation/whitespace boundaries do. Empty keyword never matches.
 */
function promptHasSkipKeyword(text, keyword) {
  if (!keyword || typeof text !== "string") return false
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const pattern = new RegExp(`(?<![\\w-])${escaped}(?![\\w-])`, "i")
  return pattern.test(text)
}

// Per-task and host-aware workflow selection (mirrors the Python resolver in
// .trellis/scripts/common/workflow_selection.py). Ids are restricted to
// [A-Za-z0-9_-]+ so a task.json value can never traverse outside
// .trellis/workflows/.
const WORKFLOW_ID_RE = /^[A-Za-z0-9_-]+$/
const NATIVE_WORKFLOW_ID = "native"
const TRUE_CONFIG_VALUES = new Set(["true", "yes", "1", "on"])
const FALSE_CONFIG_VALUES = new Set(["false", "no", "0", "off"])

function readOptionalFile(filePath) {
  try {
    return readFileSync(filePath, "utf-8")
  } catch {
    return ""
  }
}

function parseBoolToken(raw) {
  if (typeof raw !== "string") return null
  const normalized = raw.trim().toLowerCase()
  if (TRUE_CONFIG_VALUES.has(normalized)) return true
  if (FALSE_CONFIG_VALUES.has(normalized)) return false
  return null
}

function parseYamlScalar(raw) {
  return unquoteYaml(stripInlineComment(raw).trim()).trim()
}

function readWorkspaceScalar(directory, key) {
  const pattern = new RegExp(`^${key}\\s*:(.*)$`)
  let found = null
  for (const line of readOptionalFile(join(directory, ".trellis", "config.yaml")).split(/\r?\n/)) {
    const match = pattern.exec(line)
    if (!match) continue
    const value = parseYamlScalar(match[1] || "")
    found = value || null
  }
  return found
}

function isWithinReal(baseReal, targetReal) {
  const rel = relative(baseReal, targetReal)
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

function realpathSafe(target) {
  try {
    return realpathSync(target)
  } catch {
    return null
  }
}

function linkedMainRoot(root) {
  const marker = join(root, ".git")
  let markerStat
  try {
    markerStat = lstatSync(marker)
  } catch {
    return null
  }
  if (!markerStat.isFile() || markerStat.isSymbolicLink()) return null
  const gitdir = /^gitdir: (.+)$/.exec(readOptionalFile(marker).trimEnd())?.[1]
  if (!gitdir || gitdir.includes("\0")) return null
  const adminPath = resolve(root, gitdir)
  try {
    if (!lstatSync(adminPath).isDirectory()) return null
  } catch {
    return null
  }
  const admin = realpathSafe(adminPath)
  if (!admin) return null
  const worktrees = dirname(admin)
  const gitDir = dirname(worktrees)
  if (basename(worktrees) !== "worktrees" || basename(gitDir) !== ".git") return null
  const common = readOptionalFile(join(admin, "commondir")).trimEnd()
  const backlink = readOptionalFile(join(admin, "gitdir")).trimEnd()
  if (!common || common.includes("\0") || !backlink || backlink.includes("\0")) return null
  const commonReal = realpathSafe(resolve(admin, common))
  const backlinkReal = realpathSafe(resolve(admin, backlink))
  const markerReal = realpathSafe(marker)
  if (!commonReal || !backlinkReal || !markerReal) return null
  if (relative(commonReal, gitDir) !== "" || relative(backlinkReal, markerReal) !== "") return null
  try {
    if (!lstatSync(join(gitDir, "HEAD")).isFile()) return null
  } catch {
    return null
  }
  return dirname(gitDir)
}

function worktreeCheckouts(directory) {
  const main = linkedMainRoot(directory)
  return main ? [directory, main] : [directory]
}

function isHostWorkflowRoutingEnabled(directory) {
  const parsedEnv = parseBoolToken(process.env.TRELLIS_HOST_WORKFLOW_ROUTING)
  if (parsedEnv !== null) return parsedEnv
  const parsedConfig = parseBoolToken(readWorkspaceScalar(directory, "host_workflow_routing"))
  return parsedConfig ?? true
}

function detectHostWorkflowId() {
  return process.env.KETTU_MCP_SESSION === "1" ? "kettu" : ""
}

function variantInCheckout(checkout, workflowId) {
  const trellisDir = join(checkout, ".trellis")
  const trellisReal = realpathSafe(trellisDir)
  if (!trellisReal) return ""

  const workflowsDir = join(trellisDir, "workflows")
  let dirStat
  try {
    dirStat = lstatSync(workflowsDir)
  } catch {
    return ""
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return ""
  const workflowsReal = realpathSafe(workflowsDir)
  if (!workflowsReal || !isWithinReal(trellisReal, workflowsReal)) return ""

  const candidate = join(workflowsDir, `${workflowId}.md`)
  let fileStat
  try {
    fileStat = lstatSync(candidate)
  } catch {
    return ""
  }
  if (fileStat.isSymbolicLink() || !fileStat.isFile()) return ""
  const candidateReal = realpathSafe(candidate)
  if (!candidateReal || !isWithinReal(workflowsReal, candidateReal)) return ""
  return candidate
}

// Map a workflow id to its .trellis/workflows/<id>.md file if valid, safe,
// and present (checking current worktree first, then main worktree).
function libraryVariant(directory, workflowId) {
  if (!workflowId || !WORKFLOW_ID_RE.test(workflowId)) return ""
  for (const checkout of worktreeCheckouts(directory)) {
    const found = variantInCheckout(checkout, workflowId)
    if (found) return found
  }
  return ""
}

function resolveExplicitWorkflow(directory, rawId, globalPath) {
  const id = typeof rawId === "string" ? rawId.trim() : ""
  if (!id || !WORKFLOW_ID_RE.test(id)) return ""
  const variant = libraryVariant(directory, id)
  if (variant) return variant
  if (id === NATIVE_WORKFLOW_ID) return globalPath
  return ""
}

// Personal override id from the gitignored .developer file (`workflow=<id>`
// line), checking current worktree first then main worktree. Never throws.
function developerWorkflowId(directory) {
  for (const checkout of worktreeCheckouts(directory)) {
    for (const line of readOptionalFile(join(checkout, ".trellis", ".developer")).split(/\r?\n/)) {
      if (line.startsWith("workflow=")) {
        const value = line.slice("workflow=".length).trim()
        if (value) return value
      }
    }
  }
  return ""
}

// Team-shared default id from config.yaml's top-level `default_workflow:` key.
function configDefaultWorkflowId(directory) {
  return readWorkspaceScalar(directory, "default_workflow") || ""
}

/**
 * Resolve which workflow markdown file feeds this turn's breadcrumbs.
 *
 * Precedence (identical across all Trellis consumers), highest to lowest —
 * each layer resolves an id to .trellis/workflows/<id>.md and falls through
 * when unset, invalid, or naming a missing file:
 *   1. Per-task pin  — active task's task.json "workflow" (session-bound; a
 *      bad id / missing non-native file warns once on stderr, then falls through).
 *   2. Environment   — `TRELLIS_WORKFLOW`.
 *   3. Personal      — .developer `workflow=<id>` (gitignored, per-developer).
 *   4. Team default  — config.yaml `default_workflow` (git-tracked, shared).
 *   5. Host default  — when host routing is enabled (default true; controlled
 *      by `TRELLIS_HOST_WORKFLOW_ROUTING` then `host_workflow_routing`), e.g.
 *      `KETTU_MCP_SESSION=1` -> `kettu`.
 *   6. Global        — .trellis/workflow.md.
 * In explicit layers 1-4, `"native"` without `.trellis/workflows/native.md`
 * resolves directly to `.trellis/workflow.md` to suppress host auto-routing.
 * Never throws.
 */
function resolveWorkflowMd(ctx, directory, platformInput) {
  const globalPath = join(directory, ".trellis", "workflow.md")

  // 1. Per-task pin (session-bound explicit choice).
  let workflowId = ""
  try {
    const active = ctx.getActiveTask(platformInput)
    if (active.taskPath && !active.stale) {
      const taskDir = ctx.resolveTaskDir(active.taskPath)
      if (taskDir) {
        const data = JSON.parse(readFileSync(join(taskDir, "task.json"), "utf-8"))
        if (data && typeof data.workflow === "string") workflowId = data.workflow.trim()
      }
    }
  } catch {
    // No active task / unreadable task.json — not a selection.
    workflowId = ""
  }
  if (workflowId) {
    if (!WORKFLOW_ID_RE.test(workflowId)) {
      console.error(
        `Warning: active task selects invalid workflow ${JSON.stringify(workflowId)}; using default workflow resolution`,
      )
    } else {
      const pinned = resolveExplicitWorkflow(directory, workflowId, globalPath)
      if (pinned) return pinned
      console.error(
        `Warning: active task selects workflow ${JSON.stringify(workflowId)} but .trellis/workflows/ has no matching file; using default workflow resolution`,
      )
    }
  }

  // 2. Environment, 3. personal override, 4. team default — silent on miss.
  const envId = typeof process.env.TRELLIS_WORKFLOW === "string" ? process.env.TRELLIS_WORKFLOW : ""
  for (const candidate of [envId, developerWorkflowId(directory), configDefaultWorkflowId(directory)]) {
    const resolved = resolveExplicitWorkflow(directory, candidate, globalPath)
    if (resolved) return resolved
  }

  // 5. Host auto-routing when enabled.
  if (isHostWorkflowRoutingEnabled(directory)) {
    const hostId = detectHostWorkflowId()
    if (hostId) {
      const hostVariant = libraryVariant(directory, hostId)
      if (hostVariant) return hostVariant
    }
  }

  // 6. Global fallback.
  return globalPath
}

/**
 * Parse the resolved workflow markdown for [workflow-state:STATUS] blocks.
 *
 * Returns {status: body}. The workflow file is the single source of
 * truth — there are no fallback tables here. Missing tags (or a missing /
 * unreadable workflow file) fall back to a generic line in
 * buildBreadcrumb so users see the broken state and fix workflow.md
 * rather than the plugin silently masking it.
 */
function loadBreadcrumbs(workflowPath) {
  if (!existsSync(workflowPath)) return {}
  let content
  try {
    content = readFileSync(workflowPath, "utf-8")
  } catch {
    return {}
  }
  const result = {}
  for (const match of content.matchAll(TAG_RE)) {
    const status = match[1]
    const body = match[2].trim()
    if (body) result[status] = body
  }
  return result
}

/**
 * Get (taskId, status) from active task, or null if no active task.
 */
function getActiveTask(ctx, platformInput = null) {
  const active = ctx.getActiveTask(platformInput)
  const taskRef = active.taskPath
  if (!taskRef) return null
  const taskDir = ctx.resolveTaskDir(taskRef)
  if (active.stale || !taskDir || !existsSync(taskDir)) {
    return { id: taskRef.split("/").pop(), status: "stale", source: active.source }
  }
  const taskJsonPath = join(taskDir, "task.json")
  if (!existsSync(taskJsonPath)) return null
  try {
    const data = JSON.parse(readFileSync(taskJsonPath, "utf-8"))
    const status = typeof data.status === "string" ? data.status : ""
    if (!status) return null
    const id = data.id || taskRef.split("/").pop()
    return { id, status, source: active.source }
  } catch {
    return null
  }
}

/**
 * Build the <workflow-state>...</workflow-state> block.
 * - Known status (tag present in workflow.md) → detailed body
 * - Unknown status (no tag, or workflow.md missing) → generic
 *   "Refer to workflow.md for current step." line
 * - no_task pseudo-status (id === null) → header omits task info
 */
function buildBreadcrumb(id, status, templates) {
  let body = templates[status]
  if (body === undefined) {
    body = "Refer to workflow.md for current step."
  }
  let header = id === null ? `Status: ${status}` : `Task: ${id} (${status})`
  return `<workflow-state>\n${header}\n${body}\n</workflow-state>`
}

// OpenCode 1.2.x expects plugins to be factory functions (see inject-subagent-context.js comment).
export default async ({ directory }) => {
  const ctx = new TrellisContext(directory)
  debugLog("workflow-state", "Plugin loaded, directory:", directory)

  return {
      [MESSAGES_TRANSFORM_HOOK]: async (_input, output) => {
        try {
          const messages = output?.messages
          const platformInput = platformInputFromMessages(messages)
          // Skip Trellis sub-agent turns — the per-turn breadcrumb is for the
          // main session only; sub-agent context comes from the parent's
          // tool.execute.before injection.
          if (isTrellisSubagent(platformInput)) {
            debugLog("workflow-state", "Skipping trellis subagent turn:", platformInput?.agent)
            return
          }
          if (process.env.TRELLIS_HOOKS === "0" || process.env.TRELLIS_DISABLE_HOOKS === "1") {
            return
          }
          if (process.env.OPENCODE_NON_INTERACTIVE === "1") {
            return
          }
          if (!ctx.isTrellisProject()) {
            return
          }

          const originalText = latestUserPromptText(messages)

          // Escape hatch (issue #427): user prompt contains the skip keyword
          // as a standalone word — emit nothing for this turn only.
          if (promptHasSkipKeyword(originalText, readSkipKeyword(directory))) {
            debugLog("workflow-state", "Skipping turn: skip keyword present in prompt")
            return
          }

          const templates = loadBreadcrumbs(resolveWorkflowMd(ctx, directory, platformInput))
          const task = getActiveTask(ctx, platformInput)
          const breadcrumb = task
            ? buildBreadcrumb(task.id, task.status, templates, task.source)
            : buildBreadcrumb(null, "no_task", templates)

          prependEphemeralText(messages, breadcrumb)
          debugLog(
            "workflow-state",
            "Injected breadcrumb for task",
            task ? task.id : "none",
            "status",
            task ? task.status : "no_task",
          )
        } catch (error) {
          debugLog(
            "workflow-state",
            "Error in messages.transform:",
            error instanceof Error ? error.message : String(error),
          )
        }
      },
  }
}
