# Implementation Plan — Trellis Kettu Full-Stack Adapter (Phase 1)

## Execution Order & Sub-Task Breakdown

按依赖关系拆分为 4 个顺序可验证的实施阶段（主会话统一掌控 Trellis 任务生命周期与集成验收，核心代码实现与独立只读审查按 Kettu 多模型分工派发）：

### Stage 1: `@mindfoldhq/trellis-core` 零依赖领域原语（Module 2 底座）
- **目标文件范围**：
  - `packages/core/src/spec/`（`frontmatter.ts`, `glob.ts`, `match.ts`, `index.ts`）
  - `packages/core/src/task/`（新增 `worktree.ts`, `store.ts`, 更新 `index.ts`）
  - `packages/core/src/workspace/`（`developer.ts`, `workflow.ts`, `journal.ts`, `context.ts`, `index.ts`）
  - `packages/core/package.json`（显式声明 `./spec`、`./workspace` 导出，保持零 `dependencies`）
  - `packages/core/test/spec/`, `packages/core/test/task/`, `packages/core/test/workspace/`
- **关键验收**：
  - `pnpm --filter @mindfoldhq/trellis-core build`
  - `pnpm --filter @mindfoldhq/trellis-core lint`
  - `pnpm --filter @mindfoldhq/trellis-core typecheck`
  - `pnpm --filter @mindfoldhq/trellis-core test`
  - 跨语言一致性测试：对比 `matchSpecsForFiles` 与 `.trellis/scripts/common/spec_match.py` 输出完全一致。

### Stage 2: Module 1（内置 `kettu` Workflow + Hook 细粒度控制 + Worktree 协同）
- **目标文件范围**：
  - `packages/cli/src/templates/trellis/workflows/kettu.md`（新增）
  - `packages/cli/src/templates/trellis/index.ts`（导出 `kettuWorkflowMdTemplate`）
  - `packages/cli/src/utils/workflow-resolver.ts`（注册 `KETTU_WORKFLOW_ID = "kettu"`）
  - `packages/cli/src/templates/shared-hooks/inject-workflow-state.py` & `.claude/hooks/inject-workflow-state.py`（`TRELLIS_DISABLE_WORKFLOW_STATE=1` / `TRELLIS_WORKFLOW_STATE=0`）
  - `packages/cli/src/templates/shared-hooks/session-start.py` & `.claude/hooks/session-start.py`（`KETTU_MCP_SESSION=1` 宿主提示）
  - `packages/cli/src/templates/trellis/scripts/common/paths.py` & `.trellis/scripts/common/paths.py`（`get_developer_workflow()` 主工作树回退 + `resolve_task_root()`）
  - `packages/cli/src/templates/trellis/scripts/common/active_task.py` & `.trellis/scripts/common/active_task.py`（worktree 回退解析主工作树 task 目录）
  - `packages/cli/src/templates/trellis/scripts/common/git_context.py` & `.trellis/scripts/common/git_context.py`（Kettu 宿主上下文摘要）
  - 对应测试：`packages/cli/test/commands/workflow.integration.test.ts`、`packages/cli/test/templates/shared-hooks.test.ts`、`packages/cli/test/scripts/kettu-worktree.integration.test.ts`（新增）
- **关键验收**：
  - 核对模板文件与 live twin 完全一致（无漂移）。
  - `pnpm --filter @mindfoldhq/trellis test`（含 `workflow.integration.test.ts`、`shared-hooks.test.ts`、`registry-invariants.test.ts`、新增 worktree 集成测试）。

### Stage 3: 原生 Node/TS CLI 统一能力面（Module 2 上层）
- **目标文件范围**：
  - `packages/cli/src/commands/context.ts`（`trellis context`）
  - `packages/cli/src/commands/spec.ts`（`trellis spec match`）
  - `packages/cli/src/commands/task.ts`（`trellis task list|get|create|start|finish|pause|archive`）
  - `packages/cli/src/commands/journal.ts`（`trellis journal add`）
  - `packages/cli/src/cli/index.ts`（注册上述 4 组子命令）
  - `packages/cli/test/commands/native-cli.integration.test.ts`（覆盖全部子命令 `--json`、错误退出码、Windows 路径与真实 linked git worktree 端到端测试）
- **关键验收**：
  - `pnpm build && pnpm typecheck && pnpm lint`
  - `pnpm --filter @mindfoldhq/trellis test -- test/commands/native-cli.integration.test.ts`

### Stage 4: 纯净 Tier 1 原生 Kettu Plugin 包与全链路联调（Module 3）
- **目标文件范围**：
  - `packages/kettu-plugin/plugin.json`（纯 Tier 1，无 MCP，且不放多余 `package.json` 以免污染 pnpm workspace 与上传包）
  - `packages/kettu-plugin/sh.kettu/workflows/trellis-feature-delivery.yaml`（`format: 2`）
  - `packages/kettu-plugin/sh.kettu/roles/{trellis-explorer,trellis-implementer,trellis-reviewer}.md`
  - `packages/kettu-plugin/skills/trellis-kettu/SKILL.md`
  - `packages/kettu-plugin/README.md`
- **关键验收**：
  - 调用 Kettu `marketplace_check` 校验 `packages/kettu-plugin` 返回零 error 且识别为 Tier 1；
  - 全仓验证：`pnpm build && pnpm lint && pnpm typecheck && pnpm test`；
  - 独立只读审查（`codex` / `gpt-6.3-astra` / `high` / `read-only`）审查全量变更的持久化、状态生命周期、路径安全与跨模块契约。

## Risky Files & Rollback Points

| 风险点 | 影响 | 缓解措施 |
| --- | --- | --- |
| Python 模板与仓库 live twin 不一致 | 导致 `regression.test.ts` / dogfood 校验失败或行为漂移 | 修改脚本后逐文件 diff 比对 `packages/cli/src/templates/**` 与 `.trellis/`、`.claude/` |
| `packages/core` 不慎引入外部依赖 | 违反 `trellis-core-sdk.md` 零依赖契约 | `packages/core/package.json` 保持无 `dependencies` 字段，单测校验 |
| TS `spec_match` 与 Python `spec_match.py` 边界细节差异 | 导致跨平台匹配顺序或 frontmatter 容错不一致 | 用同一批跨语言 fixture（含 BOM、超长头部、非法 glob、Windows 大小写）做对比测试 |
| Kettu Plugin `format: 2` Workflow 字段或路径偏差 | `marketplace_check` 拒绝 | 创建后立即用 Kettu 真实 `marketplace_check` 校验并按反馈修正 |

## Pre-Start Checklist

- [x] `prd.md` 已通过收敛检查且 Blocking Open Questions 为空
- [x] `design.md` 与 `implement.md` 已就绪
- [x] `implement.jsonl` 与 `check.jsonl` 已填充真实 `.trellis/spec/` 条目
- [ ] 获得用户对新版最终规划摘要的显式批准后，再执行 `task.py start` 与代码实现
