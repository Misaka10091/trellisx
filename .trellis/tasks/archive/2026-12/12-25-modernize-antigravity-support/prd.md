# Modernize Antigravity (agy) Platform Support

## Goal

Upgrade Trellis's Antigravity (`agy`) integration from the legacy `.agent/workflows/` (agent-less, hook-less) layout to a full modern Class-1 platform aligned with Antigravity 2.0 / `agy 1.6.x`:

1. **P0 — Core Class-1 Platform & Hooks**:
   - Native Antigravity Plugin layout under `.agents/plugins/trellis/` (`plugin.json`, `hooks.json`, `agents/trellis-{implement,check,research}.md`, `skills/trellis-{continue,finish-work}/SKILL.md`, `hooks/*.py`) that passes `agy plugin validate --strict`.
   - Shared workflow + bundled skills in `.agents/skills/` using `resolveSkillsNeutral` + `resolveBundledSkills` (byte-identical with Codex/Gemini/Pi/Kimi/DSH).
   - Full Antigravity protojson lifecycle hook support across `session-start.py` (`SessionStart`), `inject-workflow-state.py` (`PreInvocation`, gated on `invocationNum == 0` and main-session `conversationId == rootConversationId`), `inject-subagent-context.py` (`PreToolUse` `invoke_subagent` with `overwrite.Prompt`), `inject-spec-context.py` (`PreToolUse` on file tools with deny-once FULL delivery), and `inject-shell-session-context.py` (`PreToolUse` `run_command`).
   - Native session identity (`ANTIGRAVITY_CONVERSATION_ID`) in `active_task.py`, subagent JSONL scaffolding in `task_store.py`, updated platform grouping in `workflow.md` / `workflows/kettu.md`, back-compat platform detection for legacy `.agent/workflows/` installs, and test env hygiene in `test/setup.ts`.
2. **P1 — CLI Adapter & Channel Worker Adapter**:
   - Enable `antigravity` in `cli_adapter.py` (`agy` non-interactive run + `--resume` + `supports_cli_agents`).
   - Add `antigravity` worker adapter in `packages/cli/src/commands/channel/adapters/antigravity.ts` and register in `adapters/index.ts`.
3. **P2 — Cross-Session Memory (`trellis mem`)**:
   - Add `antigravity` mem adapter in `packages/core/src/mem/adapters/antigravity.ts` supporting `~/.gemini/{antigravity-cli,antigravity,antigravity-ide}/brain/<id>/.system_generated/logs/transcript.jsonl` with phase extraction (`phaseSupported: true`).

## Requirements

- All existing parity oracles (`test/configurators/platforms.test.ts`), shared-hook wiring tests (`test/templates/shared-hooks.test.ts`), regression tests, and Core/CLI typecheck + lint + unit/integration tests pass.
- Generated `.agents/plugins/trellis/` passes `agy plugin validate --strict` with 0 errors and 0 warnings.
- `.agents/skills/` writes remain byte-identical across Codex, Gemini, Pi, Kimi, DSH, and Antigravity.
- Ambient `ANTIGRAVITY_CONVERSATION_ID` / `ANTIGRAVITY_ROOT_CONVERSATION_ID` in test runner shells must not hijack non-Antigravity tests.
- Clean migration / backward-compatibility: existing repos with `.agent/workflows/` tracked in `.template-hashes.json` are still recognized as `antigravity` by `getConfiguredPlatforms()` and legacy dirs remain managed for safe cleanup.

## Acceptance Criteria

- [ ] `pnpm -r typecheck` passes
- [ ] `pnpm -r lint` passes
- [ ] `pnpm --filter @misaka10091/trellisx-core test` passes (including new Antigravity mem adapter tests)
- [ ] `pnpm --filter @misaka10091/trellisx test` passes (including new Antigravity template, hook, channel adapter, init/update integration tests)
- [ ] `pnpm -r build` succeeds and `agy plugin validate --strict` passes on freshly initialized `.agents/plugins/trellis/`
- [ ] Independent read-only review findings resolved
