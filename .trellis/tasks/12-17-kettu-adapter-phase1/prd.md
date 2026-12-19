# Trellis Kettu Full-Stack Adapter (Phase 1)

## Goal

基于 Trellis `v0.7.0-beta.4`（分支 `feat/kettu-adapter`）构建面向 Kettu 深度原生体验的独立 Fork Phase 1：不引入 MCP Server（保持零工具上下文税与 Tier 1 轻量化插件），以项目 `.trellis/` 为单一事实源，打通 **Kettu 宿主工作流与多 Harness/Worktree 防冲突层（Module 1）**、**零依赖 TS Core + 原生 CLI 统一能力面（Module 2）** 以及 **纯净 Tier 1 原生 Kettu Plugin 包（Module 3）**，让开发者在 Kettu 中以双入口无缝编排 Claude Code、Codex、Antigravity、DeepSeek 等多模型完成 Trellis 全周期研发。

## Background & Confirmed Technical Facts

- **Kettu 宿主特征**：
  - Kettu 为托管会话自动注入环境变量 `KETTU_MCP_SESSION=1`，Trellis CLI、脚本与 hooks 可在运行时确定性感知 Kettu 宿主环境。
  - Kettu Plugin 遵循 Agent Plugins 标准（`plugin.json` + `extensions["sh.kettu"]`），不含 MCP Server 的内容型插件属于最轻量的 **Tier 1**，支持 `sh.kettu/roles/*.md`、`sh.kettu/workflows/*.yaml`（`format: 2`）、`skills/`、`commands/`，并可通过 `marketplace_check` 校验合规性。
  - Kettu 原生提供跨 Harness `start_session` / `send_message` / `worktree` / `archive_session`，以及支持 `collab` / `review` / `auto` / `input` 模式与 `review_of` 防自审的 `format: 2` Workflow 引擎。
- **Trellis `v0.7.0-beta.4` 架构基线**：
  - **Platform Registry**（`packages/cli/src/types/ai-tools.ts:10-88`, `packages/cli/src/configurators/index.ts:85-111`, `packages/cli/test/registry-invariants.test.ts:24-89,216-348`）：`AITool` 面向单一项目配置目录的 CLI 平台；Kettu 是多 Harness 宿主，应作为内置一等 Workflow + 宿主运行时适配 + 原生 TS CLI 能力面 + 独立 Tier 1 Plugin，而非伪造 `.kettu/` 单平台目录。
  - **Workflow 解析与 Hash 契约**（`packages/cli/src/utils/workflow-resolver.ts:40-107`, `packages/cli/src/commands/workflow.ts:68-87,197-211`, `packages/cli/src/templates/trellis/scripts/common/workflow_selection.py:9-177`）：`workflow-resolver.ts` 当前仅有 `NATIVE_WORKFLOW_ID = "native"` 为内置离线模板；运行期解析优先级为 `task.json.workflow` > `.developer` (`workflow=`) > `config.yaml` (`default_workflow`) > `.trellis/workflow.md`。
  - **Hooks 与 Active Task 机制**（`packages/cli/src/templates/shared-hooks/inject-workflow-state.py:280-310,447-461`, `.trellis/scripts/common/active_task.py:4-6,202-254,514-577`, `.trellis/scripts/common/paths.py:100-168`）：
    - 已废除 `.trellis/.current-task`，全部改用 `.trellis/.runtime/sessions/<context_key>.json`，通用最高 env 优先级为 `TRELLIS_CONTEXT_ID`。
    - `TRELLIS_HOOKS=0` / `TRELLIS_DISABLE_HOOKS=1` 会同时禁用全部 hooks（含路径级 spec 注入）；`prompt_injection.skip_keyword`（默认 `"no-trellis"`）仅跳过 `<workflow-state>` 但依赖人工手写。
    - **Worktree 断层**：`get_developer()`（`paths.py:100-140`）已回退主工作树，但 `get_developer_workflow()`（`paths.py:142-168`）未回退；`_runtime_sessions_dir` 与 `resolve_task_ref()` 仅限当前 `repo_root`，导致 Kettu `worktree` 子会话看不到主工作树 `.runtime/sessions/` 或未提交的 `.trellis/tasks/<date-slug>/`。
  - **Core SDK 与构建约束**（`packages/core/package.json:8-70`, `.trellis/spec/cli/backend/trellis-core-sdk.md:36-105`, `packages/cli/package.json:54-63`）：
    - `@mindfoldhq/trellis-core` 保持零运行时依赖，禁止 `console.*`/`process.exit`/`zod`；已具备 `./mem`（完整）、`./task`（记录读写/校验/phase 推断）与 `./channel`，缺少纯 TS 的 `spec` 匹配、任务列表/生命周期状态流转、上下文摘要与 journal 追加。
    - Python 脚本模板修改需遵守 dogfood twin sync（`packages/cli/src/templates/trellis/scripts/**` ↔ `.trellis/scripts/**`，`packages/cli/src/templates/shared-hooks/**` ↔ `.claude/hooks/**`）。

## Product Decisions

- **D1 — 独立 Fork 演进**：以 Kettu 原生体验为第一优先级演进，允许按 Kettu 场景扩展默认行为与配置；原生 Kettu Plugin 维护在独立目录 `packages/kettu-plugin`（`"private": true`），支持本机路径直装及 Kettu Marketplace 发布。
- **D2 — 双入口并存**：同时支持「入口 1：普通 Kettu 主会话编排（内置 `kettu` workflow + `start_session` / `send_message` / `worktree` 派单）」与「入口 2：Kettu Plugin `format: 2` 可视化 Workflow 节点流」，两者共享项目 `.trellis/` 单一事实源与原生 `trellis` CLI，支持按 `--task <slug>` 跨会话无缝接力。
- **D3 — Phase 1 命名**：Phase 1 保留现有工作区包名与 `trellis` / `tl` 命令不变，专注核心能力闭环；独立 npm 包名品牌化与发包延后至专门发版阶段。
- **D4 — 不采用 MCP，采用原生 Node/TS CLI + 纯净 Tier 1 Kettu Plugin**：不引入 MCP Server 与 `@modelcontextprotocol/sdk`，零常驻后台进程、零每轮工具 schema 上下文税；通过 `trellis` 一等 TS 子命令（支持 `--json`、无 Python 依赖、自动兼容 worktree）向所有 Harness 提供统一操作面，Kettu Plugin 保持纯内容 Tier 1 形态。

## Requirements

### R1 — 内置 Kettu Workflow 模板与宿主路由（Module 1）
- **R1.1**：在 `packages/cli` 内置离线一等工作流模板 `kettu`（`KETTU_WORKFLOW_ID = "kettu"`），完整覆盖 Phase 1（Brainstorm / PRD / Design）→ Phase 2（Kettu 多模型 `start_session` / `send_message` / `worktree` 派单实现）→ Phase 3（跨模型只读审查）→ Phase 4（验收、日志记录与任务归档），并指导 Agent 使用统一的 `trellis` 原生 TS 子命令（`trellis context`、`trellis spec match`、`trellis task`、`trellis journal`）。
- **R1.2**：支持 `trellis init --workflow kettu`、`trellis workflow kettu`、`trellis workflow --save kettu`（离线解析，不依赖外部网络）以及 `trellis workflow --list` 展示 `kettu` 模板。
- **R1.3**：保持 `.template-hashes.json` 边界清晰，确保 `trellis update` 行为可预测、不意外覆盖用户自定义 workflow。

### R2 — 多 Harness Hook 防冲突与细粒度跳过控制（Module 1）
- **R2.1**：在 `inject-workflow-state.py`（模板与 live twin）支持细粒度环境变量开关 `TRELLIS_DISABLE_WORKFLOW_STATE=1`（与 `TRELLIS_WORKFLOW_STATE=0` 等价）：命中时静默跳过 `<workflow-state>` 流程拦截，**同时完全保留 `inject-spec-context.py` 的路径级 spec 注入**。
- **R2.2**：保留并兼容 `prompt_injection.skip_keyword: "no-trellis"` 逃生口；在 `kettu` workflow 模板与 Kettu Plugin Roles 中规范化约定子会话派单头（携带 `no-trellis`、任务目录/slug、相关 `.trellis/spec/` 路径与验收命令），确保 Claude Code / Codex / Antigravity / DSH 混用时不发生 `no_task` 误拦截。
- **R2.3**：在 `session-start.py` 与 `get_context.py` 中识别 `KETTU_MCP_SESSION=1`，提示宿主处于 Kettu 环境并可直接使用 `trellis` 原生 CLI 与 Kettu `start_session` 协作（不破坏非 Kettu 终端环境下的既有输出与测试）。

### R3 — Git Worktree 与跨会话任务上下文协同（Module 1）
- **R3.1**：修复 `paths.py:142-168` 的 `get_developer_workflow()`，使其与 `get_developer()` 一致支持通过 `main_worktree_root(repo_root)` 回退读取主工作树 `.trellis/.developer` 中的 `workflow=<id>`。
- **R3.2**：在 `active_task.py` 与任务目录解析链路支持受控的 **主工作树回退 / 显式根解析**：当运行在 linked git worktree 中且当前 worktree 缺少未提交的 `.trellis/tasks/<date-slug>/` 时，支持通过环境变量 `TRELLIS_TASK_ROOT` 或 worktree 安全回退主工作树 `.trellis/tasks/` 定位任务目录与文档，严格阻止路径穿越。
- **R3.3**：同步更新模板源（`packages/cli/src/templates/trellis/scripts/**`、`shared-hooks/**`）与仓库 live twin（`.trellis/scripts/**`、`.claude/hooks/**`）。

### R4 — `@mindfoldhq/trellis-core` 零依赖 TS 领域原语补齐（Module 2）
- **R4.1**：新增 `@mindfoldhq/trellis-core/spec` 子路径导出，提供与 `spec_match.py` 规则 100% 对齐的纯 TS 路径级 Spec 匹配引擎（16 KiB / 200 行 frontmatter 有界读取、`paths`/`name`/`description` 容错解析、deny-list glob 校验、NFC 归一化与 repo 边界检查、同款特异性排序）。
- **R4.2**：扩展 `@mindfoldhq/trellis-core/task` 并新增 `@mindfoldhq/trellis-core/workspace`，提供零依赖纯 TS 的任务与工作区读写原语：
  - 任务枚举（active + archived）、按 slug/dir 读取任务详情与文档（`prd.md`/`design.md`/`implement.md`）、创建任务（含 slug 校验、archive 冲突检测与原子初始化）、状态流转（`planning`/`in_progress`/`review`/`completed`）、任务归档（含必填字段校验与 archive 冲突检查，默认不自动 `git commit`）、以及 session-scoped active task 读写；
  - Linked git worktree 探测与主工作树 `.trellis/tasks/` / `.developer` 安全回退；
  - 开发者身份读取、有效 workflow 与 `[workflow-state:<status>]` 阶段解析、项目上下文聚合以及 workspace journal 轮转追加（`.trellis/workspace/<dev>/journal-*.md` + `index.md` 原子更新）。
- **R4.3**：严格遵守 `@mindfoldhq/trellis-core` 边界约束：零运行时依赖、无 `console.*`/`process.exit`/`zod`、CLI 仅经由公开子路径导入。

### R5 — `trellis` 原生 Node/TS CLI 统一能力面（Module 2）
- **R5.1**：在 `packages/cli` 新增零 Python 依赖的一等 TS 子命令（统一支持 `--json`、可选 `--cwd <dir>` 与 `--task <slug>`，自动向上探测 `.trellis/` 并兼容 linked git worktree 回退主工作树）：
  - `trellis context [--json] [--task <slug>] [--status <status>] [--cwd <dir>]`：输出开发者、有效 workflow、当前/活跃任务、spec 包索引、worktree 与 Kettu 宿主状态，并可拉取对应 `[workflow-state]` 阶段指引；
  - `trellis spec match <files...> [--json] [--content] [--max-chars <n>] [--cwd <dir>]`：按路径匹配返回排序后的 `.trellis/spec/` 列表（及可选正文/预算截断），让 Antigravity 等无本地 Hook 的 Harness 一条命令精准拉取路径级规范；
  - `trellis task list|get|create|start|finish|pause|archive`（均支持 `--json`、`--cwd <dir>`、`--context-id <id>`）：纯 TS 原子化管理任务生命周期与跨会话 `task_slug` 接力；
  - `trellis journal add --title <t> --summary <s> [--task <slug>] [--commits <c>] [--json] [--cwd <dir>]`：原子化追加开发日志并更新 `index.md`。
- **R5.2**：不依赖系统 `python3` 命令，彻底规避 Windows 下 `python3` Store stub、路径分隔符与 GBK/CP936 编码问题；不引入任何新增运行时 npm 依赖。

### R6 — 纯净 Tier 1 原生 Kettu Plugin 包（Module 3）
- **R6.1**：在 `packages/kettu-plugin/` 建立标准 Agent Plugins + `sh.kettu` 结构（**无 MCP Server，纯内容 Tier 1**），包含：
  - `plugin.json`（声明插件元数据与 `extensions["sh.kettu"]`）；
  - `sh.kettu/workflows/trellis-feature-delivery.yaml`（`format: 2` 规范，编排 `01 Brainstorm & PRD [collab]` → `02 Design & Plan [review, output: document]` → `03 Implement [auto]` → `04 Independent Check [auto, review_of: [implement]]` → `05 Accept [input]` → `06 Finish & Archive [auto]`，全流程通过原生 `trellis` CLI `--json` 读写同一个 `.trellis/tasks/<date-slug>/`，支持退回与跨会话接力）；
  - `sh.kettu/roles/`：`trellis-explorer.md`（只读探查与规划）、`trellis-implementer.md`（按契约核心实现与最小验证）、`trellis-reviewer.md`（独立只读审查，禁止修改文件）；
  - `skills/trellis-kettu/SKILL.md`（引导在 Kettu 主会话入口与 Workflow 入口正确使用 `kettu` workflow、原生 `trellis` TS 子命令与 `start_session`/`worktree` 多模型协作）；
  - `README.md` 与本地安装/验证说明（含 `pnpm build` + `pnpm link --global` 与 Kettu 本地插件安装指引）。
- **R6.2**：`packages/kettu-plugin/` 必须通过 Kettu 原生 `marketplace_check` 工具的静态校验（零 error，正确识别为 Tier 1 plugin、workflows、roles 与 skill）。

## Out of Scope (Deferred to Phase 2)

- **Module 4**：Kettu Artifacts / GenUI 深度可视化集成（交互式 Trellis 项目看板 Artifact、PRD/Design 行内批注自动化闭环）。
- **Module 5**：`trellis mem` 对 Kettu / Antigravity / DSH 原始会话日志的读取适配器，以及与 Kettu `remember` 跨会话记忆的双向同步机制。
- **MCP Server**：Phase 1 明确不引入 MCP Server 与 `@modelcontextprotocol/sdk`。
- **独立品牌发包**：将 `@mindfoldhq/trellis` / `@mindfoldhq/trellis-core` 批量重命名为新 npm scope 并上线发布流水线。

## Acceptance Criteria

- [x] **AC-1（内置 Kettu Workflow）**：执行 `trellis workflow --list` 可见离线内置 `kettu` 模板；在临时项目执行 `trellis init --workflow kettu` 与 `trellis workflow --save kettu` 均无需网络即可成功落盘，且 `workflow_selection.py` 可正确解析 `kettu` 变体（映射 R1）。
- [x] **AC-2（细粒度 Hook 防冲突）**：当设置 `TRELLIS_DISABLE_WORKFLOW_STATE=1` 时，`inject-workflow-state.py` 静默退出（零输出），而 `inject-spec-context.py` 仍正常触发并按路径注入匹配 spec；`no-trellis` 关键字与 `TRELLIS_HOOKS=0` 原有行为回归通过（映射 R2）。
- [x] **AC-3（Git Worktree 协同）**：在真实 `git worktree add` 场景下，子 worktree 未初始化 `.trellis/.developer` 时 `get_developer_workflow()` 能正确回退读取主工作树的 `workflow=`；子 worktree 通过 `TRELLIS_TASK_ROOT` 或主工作树回退可读取主工作树中未提交的 `.trellis/tasks/<date-slug>/`，且路径穿越输入被拒绝（映射 R3）。
- [x] **AC-4（Core 零依赖与 Spec 跨语言等价）**：`packages/core/package.json` 保持零 `dependencies`；`@mindfoldhq/trellis-core/spec` 对同一组 frontmatter/glob 测试样例（含无效 glob、超长头部、多规则特异性排序、Windows 大小写）的匹配顺序与结果与 `spec_match.py` 100% 一致；`core` 的 task/workspace 生命周期 API 具备完整单测（映射 R4）。
- [x] **AC-5（原生 TS CLI 端到端验证）**：运行 `node packages/cli/dist/cli/index.js` 下的 `context`、`spec match`、`task list|get|create|start|finish|pause|archive` 与 `journal add`（含 `--json` 及 linked git worktree 场景）全部端到端通过，在 Windows 环境下零依赖 `python3` 且不新增外部运行时依赖（映射 R5）。
- [x] **AC-6（Tier 1 Kettu Plugin 合规校验）**：对 `packages/kettu-plugin` 执行 Kettu `marketplace_check` 工具返回校验通过（无阻塞错误，无 MCP 依赖），正确识别出 `format: 2` workflow、3 个 roles 与 `trellis-kettu` skill（映射 R6）。
- [x] **AC-7（全仓回归与质量门禁）**：根仓库 `pnpm build`、`pnpm lint`、`pnpm typecheck`、`pnpm test`（含 `registry-invariants.test.ts` 与 Python 脚本测试）全部通过，且模板与 live twin 保持一致（映射 R1–R6）。
