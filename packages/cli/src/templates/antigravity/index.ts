/**
 * Antigravity template module.
 *
 * Antigravity (`agy`) supports native workspace plugins under
 * `.agents/plugins/trellis/` with `plugin.json`, `hooks.json`, `agents/*.md`,
 * and plugin-scoped `skills/trellis-<name>/SKILL.md`.
 */

import {
  createTemplateReader,
  type AgentTemplate,
  type HookTemplate,
} from "../template-utils.js";

export type { AgentTemplate, HookTemplate };

const { listMdAgents, getSettings, getConfig } = createTemplateReader(
  import.meta.url,
);

/** Sub-agent definitions (trellis-implement, trellis-check, trellis-research). */
export function getAllAgents(): AgentTemplate[] {
  return listMdAgents();
}

/** Plugin manifest written to `.agents/plugins/trellis/plugin.json`. */
export function getPluginManifest(): string {
  return getConfig("plugin.json");
}

/** Hook configuration written to `.agents/plugins/trellis/hooks.json`. */
export function getHooksConfig(): HookTemplate {
  return getSettings("hooks.json");
}
