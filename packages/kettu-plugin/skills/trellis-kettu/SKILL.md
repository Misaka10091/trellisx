---
name: trellis-kettu
description: Kettu × Trellis 双入口协作指南，指导使用原生 trellis CLI、内置 kettu 工作流、format 2 可视化工作流与多会话/工作树接力管理 .trellis/ 单一事实源。
---

# Trellis × Kettu 双入口协作

本技能指导你在 Kettu 中使用 Trellis 的原生 TS CLI 与 `.trellis/` 单一事实源完成全周期研发。所有核心命令都不依赖 `python3`，统一支持 `--json` 与 `--cwd <dir>`，并兼容 linked git worktree。

## 前提准备

在仓库中确认原生 `trellis` 命令可用：

```sh
pnpm build
cd packages/cli
pnpm link --global
trellis --version
```

为项目启用 Trellis 的 Kettu 编排环境（任选其一）：

```sh
trellis init --workflow kettu
trellis workflow kettu
trellis workflow --save kettu
```

`trellis workflow --save kettu` 会生成 `.trellis/workflows/kettu.md`，供任务 `task.json.workflow`、`.trellis/.developer`（`workflow=kettu`）或 `.trellis/config.yaml`（`default_workflow: kettu`）按优先级引用。

## 入口 1：日常主会话编排

在 Kettu 主会话中直接管理同一个 `.trellis/tasks/<MM-DD-slug>/` 任务目录：

1. 用 `trellis context --json` 了解开发者、有效 workflow、活跃任务、spec 包与 worktree 信息。
2. 用 `trellis task create "<title>" --description "<desc>" --slug <slug> --json` 创建任务，并完善 `prd.md` / `design.md` / `implement.md`。
3. 用 `trellis spec match <files...> --content --json` 按路径精准拉取治理规范，避免无关规范占用上下文。
4. 用 `trellis task get <slug> --docs --json` 读取任务；`trellis task start <slug> --json` 仅把 `planning` 翻转为 `in_progress` 并把当前会话指针指向任务（`review` 等其他状态保持不变）；`trellis task pause|finish <slug> --json` 只清除当前会话 active 指针，不改变 `task.json.status`。
5. 验收后使用 `trellis journal add --title ... --summary ... --task <slug> --json` 记录日志，再用 `trellis task archive <slug> --json` 标记 `completed`、记录 `completedAt` 并归档到 `.trellis/tasks/archive/YYYY-MM/`（默认不执行 `git commit`）。

### 派发子会话

需要把实现或只读审查交给不同会话或隔离工作树时，使用 Kettu 的 `start_session`、`send_message` 与 `worktree` 工具，并遵守：

- 在子会话 prompt 开头携带 `no-trellis`，或让子会话设置 `TRELLIS_DISABLE_WORKFLOW_STATE=1`（等价 `TRELLIS_WORKFLOW_STATE=0`）。这会跳过 `<workflow-state>` 流程拦截，但完整保留按路径触发的 spec 注入。
- 明确提供：任务目录与 `task_slug`、相关 `.trellis/spec/` 路径、最小验收命令，以及「只由父会话/任务拥有者变更 Trellis 任务状态」的约定。
- 子会话使用 `trellis task get <slug> --docs --json` 与 `trellis spec match <files...> --content --json` 自取契约与规范，不依赖 `python3`。
- 使用 `send_message` 传递阻塞发现、审查结论与修复结果；需要隔离改动时用 `worktree`，父会话通过 `task_slug` 接力同一任务。

## 入口 2：Kettu Workflow 可视化节点流

启用本插件后，可使用内置 `format: 2` 工作流 `trellis-feature-delivery`：

1. `brainstorm-prd`（协作多轮）：`trellis context --json` 摸底，澄清需求后创建/更新任务并产出含 `task_slug` 与任务目录的 PRD。
2. `design-plan`（审阅）：基于 `task_slug` 读取任务与匹配规范，产出 `design.md` / `implement.md`，等待用户通过、修改或放弃。
3. `implement`（自动）：读取任务文档，启动任务，匹配规范，完成核心实现与最小必要验证。
4. `independent-check`（自动、只读审查）：核对实现与规范，输出 `Pass` 或带位置/触发条件/影响/依据的 `Changes Requested`。
5. `accept`（用户输入）：用户选择验收归档或退回实现。
6. `finish-archive`（自动）：`task finish` 仅清除会话 active 指针，随后追加 workspace journal 并通过 `task archive` 标记 `completed` 与归档，不自动提交 Git。

每个节点都通过同一个 `task_slug` 与 `.trellis/tasks/<date-slug>/` 目录接力；规范与日志始终来自 `.trellis/spec/` 与 `.trellis/workspace/`。

## 原生 CLI 速查

| 命令 | 用途 |
| --- | --- |
| `trellis context [--task <slug>] [--status <status>] [--context-id <id>] [--cwd <dir>] [--json]` | 项目上下文、有效 workflow、活跃任务、spec 包、worktree 与 `[workflow-state]` 指引 |
| `trellis spec match <files...> [--content] [--max-chars <n>] [--cwd <dir>] [--json]` | 按路径与特异性排序匹配 `.trellis/spec/**/*.md` |
| `trellis task list [--archived] [--status <status>] [--cwd <dir>] [--json]` | 列出本工作树与主工作树可见任务 |
| `trellis task get <slug> [--docs] [--cwd <dir>] [--json]` | 读取任务记录与文档 |
| `trellis task create <title> --description <desc> --slug <slug> [--workflow <id>] [--package <pkg>] [--parent <slug>] [--priority <p>] [--assignee <name>] [--context-id <id>] [--cwd <dir>] [--json]` | 原子创建任务与初始文档 |
| `trellis task start <slug> [--context-id <id>] [--cwd <dir>] [--json]` | 仅当状态为 `planning` 时翻转为 `in_progress`；提供 context id（缺省读取 `TRELLIS_CONTEXT_ID`）时把会话指针指向该任务 |
| `trellis task pause\|finish <slug> [--context-id <id>] [--cwd <dir>] [--json]` | 保持 `task.json.status` 不变，仅清除指向该任务的会话 active 指针（缺省读取 `TRELLIS_CONTEXT_ID`） |
| `trellis task archive <slug> [--cwd <dir>] [--json]` | 将状态置为 `completed` 并记录 `completedAt`，清理关联会话指针，归档到 `.trellis/tasks/archive/YYYY-MM/` |
| `trellis journal add --title <title> --summary <summary> [--commits <c>] [--task <slug>] [--developer <dev>] [--cwd <dir>] [--json]` | 原子追加 `journal-N.md` 并更新 `index.md` |

## Worktree 与安全规则

- linked git worktree 中执行命令时，CLI 会自动识别主工作树并回退读取主工作树的未提交任务与 `.trellis/.developer`；`trellis task list --json` 会用 `source: "local" | "main-worktree"` 标注来源。
- 跨会话接力优先显式使用 `--task <slug>` 或 `--context-id <id>`，不要依赖主仓库中其他无关会话的 active 指针。
- slug、任务引用、context id 与 developer 名称均受路径穿越与非法字符校验保护；`task archive` 与 `journal add` 不执行 `git commit`。
- 所有 `--json` 输出为纯净单段 JSON（错误与告警走 stderr），适合脚本与 Kettu workflow 节点直接解析。
