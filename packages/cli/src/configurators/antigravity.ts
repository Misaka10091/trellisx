import { AI_TOOLS } from "../types/ai-tools.js";
import {
  collectSharedHooks,
  collectSkillTemplates,
  resolveBundledSkills,
  resolveCommands,
  resolvePlaceholders,
  resolveSkillsNeutral,
  wrapWithSkillFrontmatter,
} from "./shared.js";
import {
  getAllAgents,
  getHooksConfig,
  getPluginManifest,
} from "../templates/antigravity/index.js";

/**
 * The Antigravity file set — written at init and diffed by `trellis update`.
 * Antigravity is a class-1 native plugin platform:
 * - `.agents/skills/` — shared workflow + bundled skills rendered neutrally so
 *   they stay byte-identical with Codex/Gemini/Pi/Kimi/DSH.
 * - `.agents/plugins/trellis/skills/trellis-{name}/SKILL.md` — command
 *   entrypoints (start is filtered out by `agentCapable && hasHooks`) kept in
 *   the plugin root to avoid `{{CLI_FLAG}}` collisions in `.agents/skills/`.
 * - `.agents/plugins/trellis/plugin.json` — native plugin manifest.
 * - `.agents/plugins/trellis/hooks.json` — protojson lifecycle hooks config.
 * - `.agents/plugins/trellis/agents/{name}.md` — class-1 agents (no prelude).
 * - `.agents/plugins/trellis/hooks/*.py` — shared Python hook scripts.
 */
export function collectAntigravityTemplates(): Map<string, string> {
  const ctx = AI_TOOLS.antigravity.templateContext;
  const files = new Map<string, string>();

  for (const [filePath, content] of collectSkillTemplates(
    ".agents/skills",
    resolveSkillsNeutral(ctx),
    resolveBundledSkills(ctx),
  )) {
    files.set(filePath, content);
  }

  for (const cmd of resolveCommands(ctx)) {
    const skillName = `trellis-${cmd.name}`;
    files.set(
      `.agents/plugins/trellis/skills/${skillName}/SKILL.md`,
      wrapWithSkillFrontmatter(skillName, cmd.content),
    );
  }

  files.set(".agents/plugins/trellis/plugin.json", getPluginManifest());
  files.set(
    ".agents/plugins/trellis/hooks.json",
    resolvePlaceholders(getHooksConfig().content),
  );

  for (const agent of getAllAgents()) {
    files.set(`.agents/plugins/trellis/agents/${agent.name}.md`, agent.content);
  }

  for (const [filePath, content] of collectSharedHooks(
    ".agents/plugins/trellis/hooks",
    "antigravity",
  )) {
    files.set(filePath, content);
  }

  return files;
}
