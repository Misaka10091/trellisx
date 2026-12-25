# Implementation Plan

## Slice 1 — P0 Core Platform, Templates, Hooks & Python Runtime
1. Update `packages/cli/src/types/ai-tools.ts`, `packages/cli/src/configurators/antigravity.ts`, `packages/cli/src/configurators/index.ts`, `packages/cli/src/cli/index.ts`, `packages/cli/scripts/copy-templates.js`.
2. Create `packages/cli/src/templates/antigravity/{index.ts,plugin.json,hooks.json,agents/trellis-implement.md,agents/trellis-check.md,agents/trellis-research.md}`.
3. Update `packages/cli/src/templates/shared-hooks/{index.ts,session-start.py,inject-workflow-state.py,inject-subagent-context.py,inject-spec-context.py,inject-shell-session-context.py}`.
4. Update `packages/cli/src/templates/trellis/scripts/common/{active_task.py,task_store.py,cli_adapter.py}`, `packages/cli/src/templates/trellis/workflow.md`, `packages/cli/src/templates/trellis/workflows/kettu.md`.
5. Update `packages/cli/test/setup.ts` and existing CLI tests referencing legacy `.agent/workflows`, plus add comprehensive `test/templates/antigravity.test.ts` and hook execution tests.

## Slice 2 — P1 Channel Worker Adapter (`antigravity`)
1. Implement `packages/cli/src/commands/channel/adapters/antigravity.ts` and register in `packages/cli/src/commands/channel/adapters/index.ts`.
2. Add unit tests for `parseAntigravityLine`, `encodeAntigravityUserMessage`, `buildAntigravityArgs`.

## Slice 3 — P2 Mem Session Adapter (`antigravity`)
1. Update `packages/core/src/mem/{types.ts,internal/paths.ts,platforms.ts}` and implement `packages/core/src/mem/adapters/antigravity.ts`.
2. Add unit tests in `packages/core/test/mem/adapters-antigravity.test.ts`.

## Verification & Review
1. Run `pnpm -r typecheck`, `pnpm -r lint`, `pnpm -r test`, `pnpm -r build`.
2. Run live `agy plugin validate --strict` on a freshly initialized tmp repo.
3. Dispatch independent read-only review (`codex` / `gpt-6.3-astra`), fix any findings, re-verify.
