# Technical Design — Trellis Kettu Full-Stack Adapter (Phase 1)

## 1. Architecture Overview

Phase 1 采用「**单一事实源（`.trellis/`） + 零依赖领域核心（`@mindfoldhq/trellis-core`） + 原生 TS CLI 统一能力面（`trellis` 子命令） + 双入口编排层（内置 `kettu` workflow & 纯净 Tier 1 `packages/kettu-plugin`）**」四层架构。不引入 MCP Server 或任何新增运行时依赖，零常驻进程、零工具 schema 上下文税。

```mermaid
flowchart TB
  subgraph KettuHost["Kettu Desktop Host (KETTU_MCP_SESSION=1)"]
    Entry1["Entry 1: Main Kettu Session\n(kettu workflow + start_session/worktree)"]
    Entry2["Entry 2: Tier 1 Kettu Plugin\n(format: 2 Workflow + Roles + Skill)"]
    Harnesses["Harnesses: Claude Code / Codex / Antigravity / DSH"]
    Entry1 --> Harnesses
    Entry2 --> Harnesses
  end

  subgraph TrellisCLI["@mindfoldhq/trellis (packages/cli)"]
    NativeCmds["TS Subcommands (--json, zero Python)\ncontext / spec match / task / journal / mem"]
    WorkflowRes["workflow-resolver (native + kettu)"]
    Hooks["shared-hooks (TRELLIS_DISABLE_WORKFLOW_STATE=1)"]
    Harnesses --> NativeCmds
    Harnesses -.-> Hooks
  end

  subgraph TrellisCore["@mindfoldhq/trellis-core (zero runtime deps)"]
    SpecMod["/spec (TS frontmatter & glob matcher)"]
    TaskMod["/task (lifecycle + worktree resolver)"]
    WsMod["/workspace (developer + workflow + journal)"]
    MemMod["/mem (existing cross-session recall)"]
    NativeCmds --> SpecMod
    NativeCmds --> TaskMod
    NativeCmds --> WsMod
    NativeCmds --> MemMod
  end

  subgraph RepoFS["Project Repo + Linked Git Worktree"]
    DotTrellis[".trellis/ (tasks, spec, workflows, workspace, .runtime)"]
    SpecMod --> DotTrellis
    TaskMod --> DotTrellis
    WsMod --> DotTrellis
    Hooks --> DotTrellis
  end
```

---

## 2. Module 1 — Kettu Host Workflow, Hooks & Worktree Harmony

### 2.1 Built-in `kettu` Workflow Template
- **文件位置**：
  - 新增模板源文件：`packages/cli/src/templates/trellis/workflows/kettu.md`
  - 导出入口：`packages/cli/src/templates/trellis/index.ts` 新增 `kettuWorkflowMdTemplate`（同时确认 `packages/cli/scripts/copy-templates.js` 复制 `workflows/` 目录）。
  - 注册解析：`packages/cli/src/utils/workflow-resolver.ts` 新增 `KETTU_WORKFLOW_ID = "kettu"`，在 `listWorkflowTemplates()` 和 `resolveWorkflowTemplate()` 中作为第二个离线内置模板（`source: "bundled"`, `path: "bundled:trellis/workflows/kettu.md"`）。
- **Hash 边界契约**：
  - 沿用 `workflow-resolver.ts` 的既有不变量：仅 `NATIVE_WORKFLOW_ID` 在 `.trellis/workflow.md` 上由 `.template-hashes.json` 托管；`trellis init --workflow kettu` / `trellis workflow kettu` 写入 `.trellis/workflow.md` 并移除其 hash 条目；`trellis workflow --save kettu` 写入 `.trellis/workflows/kettu.md` 供 `task.json` / `.developer` / `config.yaml` 按层引用。
- **Workflow 内容契约**：
  - 完整包含 `[workflow-state:no_task]`、`[workflow-state:planning]`、`[workflow-state:in_progress]`、`[workflow-state:review]`、`[workflow-state:completed]` 与 `[workflow-state:task_error]` 区块（满足 `workflow-state-contract.md`）；
  - 完整包含 `### Active Task Routing` 章节且覆盖现有平台 marker（满足 `registry-invariants.test.ts`）；
  - 明确 Phase 1~4 操作指引：统一使用原生 TS CLI（`trellis context --json`、`trellis spec match <files...> --content`、`trellis task ...`、`trellis journal add ...`）；派发实现/审查子会话时调用 Kettu `start_session` / `send_message`，在 prompt 开头携带 `no-trellis`、任务目录/slug、相关 spec 路径与最小验收命令，并要求子会话不变更 Trellis 任务状态。

### 2.2 Fine-Grained Hook Control & Kettu Host Detection
- **细粒度跳过开关**（修改 `packages/cli/src/templates/shared-hooks/inject-workflow-state.py` + live twin `.claude/hooks/inject-workflow-state.py`）：
  - 在既有 `TRELLIS_HOOKS=0` / `TRELLIS_DISABLE_HOOKS=1` 之后，新增检测：
    - `TRELLIS_DISABLE_WORKFLOW_STATE=1` 或 `TRELLIS_WORKFLOW_STATE=0` → 静默退出 `0`（不输出 `<workflow-state>`）。
  - `inject-spec-context.py` **不响应** `TRELLIS_DISABLE_WORKFLOW_STATE`，确保被派发的 Kettu 子会话在跳过流程拦截的同时完整保留路径级 spec 注入。
- **Kettu 宿主识别**（`session-start.py` + `get_context.py`）：
  - 当检测到 `os.environ.get("KETTU_MCP_SESSION") == "1"` 时，附带一行紧凑宿主提示（`Host: Kettu (use native trellis CLI with --json; prefer Kettu start_session for sub-tasks)`），不破坏任何现有非 Kettu 测试断言。

### 2.3 Git Worktree Resolution Fix
- **`paths.py`（模板 + live twin）**：
  - 修改 `get_developer_workflow(repo_root)`：先读 `repo_root/.trellis/.developer` 中的 `workflow=`；若不存在或未设置，则通过 `main_worktree_root(repo_root)` 回退读取主工作树的 `.trellis/.developer`（与 `get_developer()` 对称）。
- **`active_task.py` & `paths.py`（模板 + live twin）**：
  - 新增辅助函数 `resolve_task_root(repo_root)`：支持 `TRELLIS_TASK_ROOT` 显式覆盖（严格校验真实路径存在且包含 `.trellis/tasks`，禁止 `..` 路径穿越），默认返回 `repo_root`。
  - 在 `resolve_task_ref(repo_root, task_ref)` 中：若当前 `repo_root/.trellis/tasks/<slug>` 不存在且处于 linked git worktree，则安全回退检查 `main_worktree_root(repo_root)/.trellis/tasks/<slug>`（仅限通过 `validate_task_dir_name` 校验的单段目录名，严禁符号链接或 `..` 逃逸）。
  - 保持 session 隔离安全：不会盲目继承主仓库其他无关会话的 active task，而是通过显式 `TRELLIS_CONTEXT_ID` 或 CLI `--task <slug>` 精准定位。

---

## 3. Module 2 — `@mindfoldhq/trellis-core` Extensions & Native TS CLI

### 3.1 Core SDK Zero-Dependency Extensions (`packages/core`)
严格保持 `packages/core/package.json` 零运行时 `dependencies`，新增/扩展以下显式子路径导出：

1. **`@mindfoldhq/trellis-core/spec`**（新增 `packages/core/src/spec/`）：
   - `parseSpecFrontmatter(content: string)`：16 KiB / 200 行有界扫描，严格对齐 `.trellis/spec/cli/backend/spec-injection.md` §1 语法（BOM 容忍、`paths:` 块列表与 flow sequence、`description:`、`name:`、block scalar 跳过、非法 `paths: <scalar>` 抛出带诊断信息的错误）。
   - `validateSpecGlob(glob: string)`：deny-list 校验（拒绝空串、前导 `/`、`..` 段、`\`、控制字符）。
   - `globToRegExp(glob: string, caseInsensitive: boolean)`：单段 `*`、单字符 `?`、跨段 `**`、末尾 `/` 展开为 `/**`。
   - `matchSpecsForFiles(repoRoot: string, filePaths: string[], options?)`：扫描 `.trellis/spec/**/*.md`，NFC 归一化输入路径并做 repo 边界防穿越检查，按与 `spec_match.py` 相同的特异性元组 `(hasWildcard, -literalSegments, wildcardCount, -(len - wildcards), relPath)` 排序，返回 `{ matches, warnings }`（支持 `includeContent?: boolean` 与 `maxCharsPerSpec` 预算截断）。

2. **`@mindfoldhq/trellis-core/task`**（扩展 `packages/core/src/task/`）：
   - 保留现有 `schema.ts`、`records.ts`、`paths.ts`、`phase.ts` 全部导出向后兼容。
   - 新增 `worktree.ts` & `store.ts`（零依赖纯 TS）：
     - `resolveTrellisRoot(startDir: string)`：向上探测 `.trellis/`，并解析 `.git` 文件识别 linked worktree 及其 `mainWorktreeRoot`（纯文件解析，无需起 git 子进程）。
     - `listTasks(repoRoot, options?: { includeArchived?: boolean; status?: string })`：枚举 `.trellis/tasks/`（以及可选 `archive/`），对 linked worktree 自动合并可见的主工作树任务并标注 `source: "local" | "main-worktree"`。
     - `getTask(repoRoot, taskRef: string, options?: { includeDocs?: boolean })`：校验 taskRef 安全，读取 `task.json` 与 `prd.md`/`design.md`/`implement.md`/`implement.jsonl`/`check.jsonl` 存在性及可选正文。
     - `createTask(repoRoot, input: { title, description, slug, assignee?, package?, workflow?, parent?, priority? })`：生成 `MM-DD-<slug>`，校验 active 与 `archive/**` 不重名，原子写入 `task.json`、默认 `prd.md`、空 `implement.jsonl` / `check.jsonl`。
     - `updateTaskStatus(repoRoot, taskRef, status, options?: { contextId?, setActive? })`：校验合法状态（`planning`/`in_progress`/`review`/`completed`），原子更新 `task.json`，可选更新 `.trellis/.runtime/sessions/<contextId>.json`。
     - `archiveTask(repoRoot, taskRef)`：校验 title/description 非空、目标 `archive/YYYY-MM/<dir>` 不冲突，移动任务目录并清理指向该任务的 session active 指针（默认不执行 `git commit`，避免意外篡改暂存区）。
     - `getSessionActiveTask(repoRoot, contextId)` / `setSessionActiveTask(repoRoot, contextId, taskRef | null)`。

3. **`@mindfoldhq/trellis-core/workspace`**（新增 `packages/core/src/workspace/`）：
   - `getDeveloper(repoRoot)` / `getDeveloperWorkflow(repoRoot)`：按 `TRELLIS_DEVELOPER` → 本地 `.trellis/.developer` → 主工作树 `.trellis/.developer` 解析。
   - `resolveEffectiveWorkflow(repoRoot, options?: { taskDir?, taskWorkflow? })`：与 `workflow_selection.py` 一致的 4 层优先级解析，并提取 `[workflow-state:<status>]` 区块与 Phase Index。
   - `getProjectContext(repoRoot, options?: { contextId?, taskRef? })`：聚合 developer、active task、active tasks 列表、effective workflow 路径、spec packages 索引、worktree 信息与 Kettu 宿主检测标志（`KETTU_MCP_SESSION=1`）。
   - `appendJournalEntry(repoRoot, input: { title, summary, commits?, taskRef?, developer? })`：读取当前 `journal-N.md`，按 `max_journal_lines` 自动轮转（默认 2000 行），原子追加条目并更新 `workspace/<dev>/index.md`。

> **文件安全保证**：所有写入走「同目录临时文件 + `fs.renameSync`」原子替换；所有用户/Agent 传入的 slug / taskRef / filePath / developer 名称经严格 chokepoint 校验，拒绝路径穿越、空字节与非法字符。

### 3.2 Native Node/TS CLI Subcommands (`packages/cli`)
**零新增外部依赖**，复用现有 `commander` 与 `@mindfoldhq/trellis-core` 公开子路径导出，在 `packages/cli/src/cli/index.ts` 注册以下 4 组一等子命令（与现有 `trellis mem` 风格一致，全部支持 `--json` 与 `--cwd <dir>`）：

| Command | 参数与选项 | 职责 |
| --- | --- | --- |
| `trellis context` | `[--task <slug>] [--status <status>] [--context-id <id>] [--cwd <dir>] [--json]` | 聚合开发者、有效 workflow、活跃任务、spec 包、worktree/Kettu 宿主信息与阶段 `[workflow-state]` 文本 |
| `trellis spec match <files...>` | `[--content] [--max-chars <n>] [--cwd <dir>] [--json]` | 按路径匹配 `.trellis/spec/**/*.md`，按特异性排序返回匹配规范与可选正文（Antigravity 等无 Hook 平台的一行式规范拉取入口） |
| `trellis task list` | `[--archived] [--status <s>] [--cwd <dir>] [--json]` | 列出活跃（及可选归档）任务，标注 local / main-worktree 来源 |
| `trellis task get <slug>` | `[--docs] [--cwd <dir>] [--json]` | 按 `slug` 或目录名读取 `task.json` 与 `prd.md`/`design.md`/`implement.md`（供 Kettu Workflow 与子会话精准接力） |
| `trellis task create <title>` | `--description <d> --slug <s> [--workflow <w>] [--package <p>] [--parent <p>] [--context-id <id>] [--cwd <dir>] [--json]` | 原子创建任务目录与初始文档 |
| `trellis task start\|finish\|pause <slug>` | `[--context-id <id>] [--cwd <dir>] [--json]` | 原子更新任务状态并维护 session active 指针 |
| `trellis task archive <slug>` | `[--cwd <dir>] [--json]` | 校验并归档任务目录到 `archive/YYYY-MM/`，清理关联 active 指针（不自动 commit） |
| `trellis journal add` | `--title <t> --summary <s> [--commits <c>] [--task <slug>] [--cwd <dir>] [--json]` | 原子追加开发日志并更新 `workspace/<dev>/index.md` |

---

## 4. Module 3 — Pure Tier 1 Native Kettu Plugin (`packages/kettu-plugin`)

### 4.1 Directory Layout (Zero MCP, Pure Content Tier 1)
```text
packages/kettu-plugin/
├── plugin.json                                   # Agent Plugins 1.0 manifest + extensions["sh.kettu"] (no MCP)
├── README.md                                     # 本地 link 与 Kettu 插件安装、双入口使用指南
├── skills/
│   └── trellis-kettu/
│       └── SKILL.md                              # Kettu 主会话入口与 Workflow 入口操作规范（基于原生 trellis CLI）
└── sh.kettu/
    ├── roles/
    │   ├── trellis-explorer.md                   # 只读代码探查、PRD 与架构规划
    │   ├── trellis-implementer.md                # 严格按契约实现 + 最小必要验证
    │   └── trellis-reviewer.md                   # 独立只读审查，禁止修改文件
    └── workflows/
        └── trellis-feature-delivery.yaml         # format: 2 五阶段可视化工作流
```

### 4.2 `format: 2` Workflow Design (`trellis-feature-delivery.yaml`)
- `format: 2`、`limits: { send_back: 3 }`、带中英文 `locales`（`zh-CN` / `en`），**不硬编码任何模型或 Harness 名称**：
  1. `brainstorm-prd`（`mode: collab`, `output: document`, `options.role: trellis-explorer`）：通过 `trellis context --json` 了解项目，多轮与用户澄清需求后调用 `trellis task create ... --json` 创建/完善 `.trellis/tasks/<date-slug>/prd.md`，并在产出文档顶部显式记录 `task_slug` 供下游节点接力；`next: design-plan`。
  2. `design-plan`（`mode: review`, `output: document`, `options.role: trellis-explorer`）：执行 `trellis task get <task_slug> --docs --json` 与 `trellis spec match ... --content` 校准契约，编写 `design.md` 与 `implement.md`，暂停等待用户审阅；`branches: [{ label: Approved, to: implement }, { label: Revise, to: brainstorm-prd }, { label: Dropped, end: dropped }]`。
  3. `implement`（`mode: auto`, `output: note`, `options.role: trellis-implementer`）：执行 `trellis task get <task_slug> --docs --json`、`trellis task start <task_slug>` 与 `trellis spec match <target-files...> --content`，完成核心实现与最小必要验证；`next: independent-check`。
  4. `independent-check`（`mode: auto`, `output: note`, `options.role: trellis-reviewer`, `options.review_of: [implement]`）：Kettu 自动调度与实现不同的模型/Agent 执行只读审查，结合 `trellis spec match <changed-files...> --content` 核查持久化、状态边界与规范合规；`branches: [{ label: Pass, to: accept }, { label: Changes Requested, to: implement, limit: 3 }]`。
  5. `accept`（`mode: input`, `input: { choices: [Accept & Archive, Send Back to Implement] }`）：用户最终验收；选择 `Accept & Archive` 进入 `finish-archive`（`mode: auto`，调用 `trellis journal add` + `trellis task archive <task_slug>`，`next: done`），否则退回 `implement`。

---

## 5. Compatibility, Safety & Rollback

- **兼容性**：
  - 非 Kettu 终端用户（无 `KETTU_MCP_SESSION=1`、未设 `TRELLIS_DISABLE_WORKFLOW_STATE`、未选 `kettu` workflow）的默认行为 100% 保持不变。
  - `packages/cli` 现有 `registry-invariants.test.ts` 与 `release-preflight.js` 保持全绿；无新增运行时依赖。
- **安全边界**：
  - 所有核心文件读写均受限于目标仓库 `.trellis/` 及其 linked worktree 对应主仓库 `.trellis/`，严格防路径穿越与符号链接逃逸。
  - `trellis task archive` / `trellis journal add` 默认不执行 `git commit`，避免意外篡改用户暂存区。
- **回滚策略**：
  - 改动隔离在独立分支 `feat/kettu-adapter`，按 `Core 原语 → Module 1 (Workflow/Hooks/Worktree) → Native TS CLI → Tier 1 Kettu Plugin` 分层提交，可独立验证与回退。
