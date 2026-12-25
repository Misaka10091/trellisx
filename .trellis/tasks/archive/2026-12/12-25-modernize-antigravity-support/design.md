# Design: Modernize Antigravity (agy) Platform Support

## Phase 0 Empirical Probe Findings (`agy 1.6.4`)

Verified on local `agy 1.6.4` before coding:
1. `agy plugin validate <dir> --strict` natively recognizes `plugin.json` (requires `"version"`), `hooks.json`, `agents/*.md`, `skills/*/SKILL.md` (0 warnings, 0 errors).
2. `SessionStart` and `PreInvocation` accept strict protojson `{"injectSteps": [{"systemMessage": {"systemMessage": "..."}}]}` and inject directly into model context.
3. Both `SessionStart` and `PreInvocation` also fire inside spawned subagents, distinguishable by `data.rootConversationId != data.conversationId` (main session has `rootConversationId == conversationId`).
4. `PreToolUse` on `invoke_subagent` receives `toolCall: { id, name: "invoke_subagent", args: { TypeName, Prompt, Role } }` and `{"decision": "allow", "overwrite": {"Prompt": "..."}}` mutates the subagent's received prompt verbatim.
5. File tool names differ across Antigravity surfaces: `read_file`/`edit_file`/`write_file` (with `Path`) and `view_file`/`replace_file_content`/`multi_replace_file_content`/`write_to_file` (with `AbsolutePath`/`TargetFile`).
6. `run_command` child processes natively export `ANTIGRAVITY_CONVERSATION_ID` matching `data.conversationId` (and `ANTIGRAVITY_ROOT_CONVERSATION_ID`).

## Architecture & Contracts

### 1. Platform Layout (`AI_TOOLS.antigravity` & `configurators/antigravity.ts`)
- `configDir: ".agents/plugins/trellis"`
- `supportsAgentSkills: true` (adds `.agents/skills`)
- `extraManagedPaths: [".agent/workflows", ".agent/skills"]` (legacy cleanup support)
- `hasPythonHooks: true`
- `templateContext`: `{ cmdRefPrefix: "/trellis-", executorAI: "Bash scripts or tool calls", userActionLabel: "Skills", agentCapable: true, hasHooks: true, cliFlag: "antigravity" }`
- Files emitted by `collectAntigravityTemplates()`:
  - `.agents/skills/` via `resolveSkillsNeutral(ctx)` + `resolveBundledSkills(ctx)` (byte-identical across `.agents/skills/` consumers)
  - `.agents/plugins/trellis/skills/trellis-{continue,finish-work}/SKILL.md` via `resolveCommands(ctx)` wrapped with `wrapWithSkillFrontmatter` (command entrypoints kept in plugin root to avoid `{{CLI_FLAG}}` collision with Codex in `.agents/skills/`)
  - `.agents/plugins/trellis/plugin.json` (`{"name":"trellis","version":"1.0.0"}`)
  - `.agents/plugins/trellis/hooks.json` (resolved via `resolvePlaceholders`)
  - `.agents/plugins/trellis/agents/trellis-{implement,check,research}.md` (Class-1, no pull-based prelude, no Claude-only `tools:` frontmatter)
  - `.agents/plugins/trellis/hooks/*.py` via `collectSharedHooks(".agents/plugins/trellis/hooks", "antigravity")`
- `getConfiguredPlatforms()` back-compat: also detect `antigravity` if `.template-hashes.json` tracks legacy `.agent/workflows/` or `.agent/skills/trellis-` paths.

### 2. Shared Hooks Antigravity Protojson Branch
Platform detection in shared hooks (never triggered solely by ambient `ANTIGRAVITY_CONVERSATION_ID` over explicit non-Antigravity payloads):
- Detect `"antigravity"` when:
  1. Payload has Antigravity-distinctive camelCase markers: `isinstance(data.get("toolCall"), dict)` or `isinstance(data.get("rootConversationId"), str)` or `isinstance(data.get("artifactDirectoryPath"), str)` or `data.get("hookEventName") == "PreInvocation"`.
  2. Or script path contains both `".agents"` and `"trellis"` (`.agents/plugins/trellis/hooks/...`).

Strict protojson behavior per hook:
- **`session-start.py`**:
  - Skip if `ANTIGRAVITY_NON_INTERACTIVE=1`.
  - If `platform == "antigravity"`:
    - If `rootConversationId` and `conversationId` are both non-empty strings and differ → subagent session → print `{}` and return.
    - Emit `{"injectSteps": [{"systemMessage": {"systemMessage": context_text}}]}`.
- **`inject-workflow-state.py`**:
  - If `platform == "antigravity"`:
    - Subagent guard (`rootConversationId != conversationId`) → print `{}` and return 0.
    - Turn-start guard (`invocationNum` present and `!= 0`) → print `{}` and return 0.
    - Skip-keyword check reads `data.get("lastUserInput") or data.get("prompt") or ""`. If skipped → print `{}` and return 0.
    - Emit `{"injectSteps": [{"systemMessage": {"systemMessage": breadcrumb}}]}`.
- **`inject-subagent-context.py`**:
  - Handle Antigravity `toolCall` (`name == "invoke_subagent"`): extract `TypeName` (or `typeName`) and `Prompt` (or `prompt`) from `toolCall.args`.
  - If matched and context built, emit `{"decision": "allow", "overwrite": {"Prompt": new_prompt}}` (do NOT emit Claude/Cursor keys — protojson rejects unknown top-level keys!).
- **`inject-spec-context.py`**:
  - Handle Antigravity `toolCall`: map `read_file`/`view_file` → `Read`, `edit_file`/`replace_file_content`/`multi_replace_file_content` → `Edit`, `write_file`/`write_to_file` → `Write`; extract path from `Path` / `AbsolutePath` / `TargetFile` / `file_path`.
  - If Antigravity payload and FULL block emitted with persisted state → emit `{"decision": "deny", "reason": "Trellis injected governing specs. Review them, then retry this tool call.\n\n" + payload}`.
  - Otherwise for Antigravity → exit 0 with empty stdout (or `{}` — allow without blocking).
- **`inject-shell-session-context.py`**:
  - `_pending_shell_command`: handle `toolCall.name == "run_command"` reading `args.CommandLine` (or `args.command`), returning `(command, None)`.
  - `_host_platform_name()`: recognize `.agents/plugins/trellis/hooks/` as `"antigravity"`.

### 3. Python Runtime (`active_task.py`, `task_store.py`, `cli_adapter.py`, `workflow.md`)
- `active_task.py`: add `"antigravity"` to `_KNOWN_PLATFORMS`; add `("antigravity", ("ANTIGRAVITY_CONVERSATION_ID",))` to `_ENV_CONVERSATION_KEYS` with verified provenance comment.
- `task_store.py`: add `".agents/plugins/trellis"` to `_SUBAGENT_CONFIG_DIRS`.
- `cli_adapter.py`: update `antigravity` config dir (`.agents/plugins/trellis`), command paths (`.agents/plugins/trellis/skills/trellis-<name>/SKILL.md`), non-interactive env (`ANTIGRAVITY_NON_INTERACTIVE=1`), `build_run_command` (`agy -p ...`), `build_resume_command` (`agy --resume <id>`), `supports_cli_agents`, and `detect_platform` (check `.agents/plugins/trellis` and legacy `.agent`).
- `workflow.md` & `workflows/kettu.md`: move `Antigravity` from `[codex-inline, Kilo, Antigravity, Devin]` into the Class-1 agent-capable platform list.

### 4. Channel Adapter (`packages/cli/src/commands/channel/adapters/antigravity.ts`)
- Registered as `antigravity` in `REGISTRY` (`adapters/index.ts`).
- Supports `agy` stream-json protocol verified from Phase 0 probe.

### 5. Mem Adapter (`packages/core/src/mem/adapters/antigravity.ts`)
- Add `"antigravity"` to `MemSourceKind` (`packages/core/src/mem/types.ts`), paths helper (`internal/paths.ts`), and `MEM_PLATFORMS` (`platforms.ts`).
- Discover transcripts under `ANTIGRAVITY_MEM_DIRS` (test override) or `~/.gemini/{antigravity-cli,antigravity,antigravity-ide}/brain/<id>/.system_generated/logs/transcript.jsonl` (fallback `transcript_full.jsonl`).
- Parse `USER_INPUT` (unwrap `<USER_REQUEST>...</USER_REQUEST>`, strip `<ADDITIONAL_METADATA>` and `<USER_SETTINGS_CHANGE>`), `PLANNER_RESPONSE` (text + `tool_calls` where `name == "run_command"` extracts `CommandLine` for `parseTaskPyCommandsAll`), derive `cwd` from workspace metadata / artifact paths or transcript content if present.
