# TrellisX Renaming & Pluggable Host Adapter Architecture

## Goal

将当前项目从强绑定 Kettu 命名的 `@misaka10091/kettu-trellis`（仍占用 `trellis` / `tl` 命令）重构为定位清晰的通用增强版工作流工具 **`trellisx`**（短别名 **`tlx`**），在保持 `.trellis/` 数据目录与 `TRELLIS_*` 环境变量完全向后兼容的前提下：

1. **彻底消除 CLI 命令冲突**：将 npm 包名切换为 `@misaka10091/trellisx` / `@misaka10091/trellisx-core`，CLI 命令切换为 `trellisx` / `tlx`（彻底移除 `trellis` / `tl` bin），使本工具可与上游 `@mindfoldhq/trellis` 共存于同一开发机。
2. **将 Kettu 抽离为可插拔 Host 扩展层**：在 `packages/core` 与 `packages/cli` 内建立宿主无关的 `HostAdapter` 抽象与 `hosts/kettu` 内聚模块，消除散落在 `context.ts`、`workflow-resolver.ts`、`session-start.py` 等处的 Kettu 硬编码。
3. **实现 Kettu 与非 Kettu 双环境零配置无缝兼容**：同一业务仓库保持 `.trellis/workflow.md` 为干净的 `native` workflow，同时预置 `.trellis/workflows/kettu.md`；运行时在 Kettu 环境（`KETTU_MCP_SESSION=1`）自动路由至 `kettu` workflow，在非 Kettu 环境（终端 / Cursor / 独立 Claude Code / Codex 等）自动使用 `native` workflow，并支持显式覆盖与关闭。

---

## Confirmed Technical Facts & Constraints

- **包与脚本依赖面**：
  - 根 `package.json`、`packages/cli/package.json`、`packages/core/package.json`、`packages/cli/scripts/{release.js,check-manifest-continuity.js,create-manifest.js,bump-versions.js,release-preflight.js}`、`.github/workflows/{ci.yml,publish.yml}` 以及 `packages/cli/src/templates/trellis/scripts/common/session_context.py`（`_PACKAGE_NAME`）均硬编码了旧包名 `@misaka10091/kettu-trellis*`。
  - `packages/cli/src/commands/upgrade.ts` 硬编码了 `where trellis` / `which trellis` 与 `Run: trellis --version`；`packages/cli/src/cli/index.ts` 硬编码了 `program.name("trellis")` 及 `Run: trellis update/upgrade`。
- **Core SDK 零依赖边界**（`.trellis/spec/core/backend/index.md`、`.trellis/spec/cli/backend/trellis-core-sdk.md`）：
  - `packages/core` 严禁引入运行时外部依赖，严禁 `console.*`、`process.exit`、直接读取 `process.argv`；CLI 必须通过 `packages/core/package.json` 显式声明的 subpath exports 导入。
- **Workflow 解析与多端实现现状**：
  - TS Core（`packages/core/src/workspace/workflow.ts`）、Python（`packages/cli/src/templates/trellis/scripts/common/workflow_selection.py`）、Pi 扩展模板（`templates/pi/extensions/trellis/index.ts.txt`）与 OpenCode 插件模板（`templates/opencode/plugins/inject-workflow-state.js`）均各自实现了 4 层优先级（`task` → `developer` → `config` → `global`），均未感知宿主环境。
  - 默认 `packages/cli/src/templates/trellis/config.yaml` 中 `default_workflow` 处于注释状态（未设置）。
- **Template Hash 契约**（`.trellis/spec/cli/backend/commands-workflow.md`）：
  - 仅 `native` 对应的 `.trellis/workflow.md` 由 `.template-hashes.json` 托管；`.trellis/workflows/<id>.md` 属于用户可编辑的本地 workflow 库，不写入 `.template-hashes.json`。
- **Dogfood Twin Sync**（`.trellis/spec/cli/backend/filesystem-safety.md`）：
  - `packages/cli/src/templates/trellis/scripts/**` 与本仓库 `.trellis/scripts/**` 的 `.py` 文件、以及 `packages/cli/src/templates/shared-hooks/**` 与 `.claude/hooks/**` 需保持字节级同步（受 `regression.test.ts` 校验）。

---

## Product Decisions (Confirmed by User)

- **D1 — 命名与发包**：npm 包名定为 `@misaka10091/trellisx` 与 `@misaka10091/trellisx-core`；CLI 主命令 `trellisx`，短别名 `tlx`；彻底移除 `trellis` / `tl` bin。
- **D2 — 数据与生态兼容**：保持 `.trellis/`（含 `~/.trellis/`）目录结构、`TRELLIS_*` 环境变量、Slash 命令（`/trellis:*`、`/trellis-*`）以及技能/角色名（`trellis-*`）不变，确保与原版 Trellis 及非 Kettu 团队成员完全互通。
- **D3 — Host 扩展组织形态**：先在 `packages/core`（新增 `./host` 子路径导出）与 `packages/cli`（新增 `src/hosts/` 与 `src/hosts/kettu/`）内完成 `HostAdapter` 抽象与内聚，不新增额外 workspace 包，保持 2 个 npm 包 + 1 个独立 `packages/kettu-plugin` 的清晰结构（未来可按需零破坏拆包）。
- **D4 — 保留增强版全功能定位**：保留完整多平台配置能力（22 个 AI 平台）、零 Python 原生 TS CLI、Worktree 支持与 Tier 1 Kettu Plugin。

---

## Requirements

### R1 — 包名与 CLI 命令重命名（`trellisx` / `tlx`）
- **R1.1**：更新根 `package.json`、`packages/core/package.json`、`packages/cli/package.json`（含 `bin: { "trellisx": "./bin/trellisx.js", "tlx": "./bin/trellisx.js" }` 与 `workspace:*` 依赖），将 `packages/cli/bin/trellis.js` 重命名为 `packages/cli/bin/trellisx.js`。
- **R1.2**：在 `packages/cli/src/constants/version.ts`（或专用品牌常量模块）导出统一常量 `CLI_BIN_NAME = "trellisx"`、`CLI_BIN_ALIAS = "tlx"`，替换 `cli/index.ts`、`commands/upgrade.ts`、`commands/update.ts`、`commands/workflow.ts` 等处对 `trellis` 命令字的硬编码。
- **R1.3**：更新 CLI 内对 `@misaka10091/kettu-trellis-core/*` 的全部 import 为 `@misaka10091/trellisx-core/*`；同步更新发布/校验脚本（`release.js`、`check-manifest-continuity.js`、`create-manifest.js`、`bump-versions.js`、`release-preflight.js`）、CI/Publish workflows、`.trellis/scripts/common/session_context.py` 的 `_PACKAGE_NAME`、模板中的 CLI 命令示例、以及 `packages/kettu-plugin` 中的全部 CLI 调用指令与文档。
- **R1.4**：严格保护不变集：不得误改 `.trellis/` 路径、`TRELLIS_*` 环境变量、`/trellis:*` 命令名与 `trellis-*` 技能/子代理名。

### R2 — `HostAdapter` 抽象与 `hosts/kettu` 内聚模块
- **R2.1**：在 `packages/core` 新增零依赖公开子路径 `@misaka10091/trellisx-core/host`，定义 `HostAdapter`、`HostDetectionResult`、`STANDALONE_HOST_ADAPTER`、`KETTU_HOST_ADAPTER` 及纯函数 `detectHost(env, adapters?)` / `resolveHostAdapter(env, adapters?)`。
- **R2.2**：重构 `packages/core/src/workspace/context.ts`：`ProjectContext` 新增通用一等字段 `host: HostDetectionResult`（`{ id, name, detectedBy }`），`isKettuHost` 改为由 `host.id === "kettu"` 派生的向后兼容字段，消除 `context.ts` 对 `KETTU_MCP_SESSION` 的直接硬编码。
- **R2.3**：在 `packages/cli/src/hosts/` 建立 CLI 宿主扩展注册表，将 Kettu 专属资产（`KETTU_WORKFLOW_ID`、`kettuWorkflowMdTemplate` 注册、宿主提示格式化）收拢至 `packages/cli/src/hosts/kettu/index.ts`；`workflow-resolver.ts` 与 `commands/context.ts` 仅面向 Host Registry 编程。

### R3 — Kettu / 非 Kettu 双环境 Workflow 自动路由与 `init` 协同
- **R3.1**：升级统一 Workflow 解析优先级（TS Core、Python `workflow_selection.py`、`pi` 扩展模板、`opencode` 插件模板保持语义一致）：
  1. `task`：`task.json.workflow`
  2. `env`：环境变量 `TRELLIS_WORKFLOW`（新增）
  3. `developer`：`.trellis/.developer` 中的 `workflow=<id>`
  4. `config`：`.trellis/config.yaml` 中的 `default_workflow`
  5. `host`（新增）：当上述显式层均未命中、且未关闭自动路由（`config.yaml` 的 `host_workflow_routing: false` 或环境变量 `TRELLIS_HOST_WORKFLOW_ROUTING=0`）时，若当前检测到带 `defaultWorkflowId` 的 Host（如 `KETTU_MCP_SESSION=1` → `kettu`），自动路由至该 workflow。
  6. `global`：兜底 `.trellis/workflow.md`。
- **R3.2**：**`native` 显式压制语义**：当显式层（`task` / `env` / `developer` / `config`）指定 `native` 且 `.trellis/workflows/native.md` 不存在时，直接解析到 `.trellis/workflow.md` 并停止向下跌落，确保用户可在 Kettu 环境下通过 `TRELLIS_WORKFLOW=native` 或 `default_workflow: native` 确定性切回 `native`。
- **R3.3**：**双模板落盘 + Worktree / 内置回退**：
  - `trellisx init` 默认流程仍将 `.trellis/workflow.md` 写为 `native`（保持 hash 托管，对非 Kettu 环境零侵入），同时若 `.trellis/workflows/kettu.md` 不存在则顺手落盘（不写入 `.template-hashes.json`，尊重 user-managed library 契约）。
  - TS Core 与 Python `workflow_selection.py` 读取 `.trellis/workflows/<id>.md` 时支持 linked git worktree 回退主工作树；TS CLI 在 `resolveEffectiveWorkflow` 时额外支持内置 Host 模板回退，使**未经 `trellisx init` 的老 `.trellis/` 项目**在 Kettu 中执行 `trellisx context` 也能自动拿到 `kettu` workflow。
- **R3.4**：更新 Python hooks（`shared-hooks/session-start.py`、`codex/hooks/session-start.py`、`copilot/hooks/session-start.py`、`git_context.py`）与本仓库 live twin：非 Kettu 环境输出零 Kettu 提示；Kettu 环境注入 `trellisx` CLI 提示并自动经由 `workflow_selection.py` 路由 `kettu.md`。

### R4 — Kettu Plugin 与测试/文档对齐
- **R4.1**：同步更新 `packages/kettu-plugin`（`plugin.json`、`README.md`、`skills/trellis-kettu/SKILL.md`、`sh.kettu/roles/*.md`、`sh.kettu/workflows/trellis-feature-delivery.yaml`）中所有 CLI 命令为 `trellisx`，并通过 Kettu `marketplace_check` 校验。
- **R4.2**：更新并补充单元测试与集成测试（Core HostAdapter 与自动路由单测、CLI `trellisx`/`tlx` 集成测试、Python `workflow_selection.py` 双环境路由与 `native` 压制测试、Dogfood Twin Sync 回归测试与 `registry-invariants.test.ts`）。

---

## Out of Scope

- 不更改 `.trellis/` 目录结构与 `task.json` schema。
- 不拆出新的独立 npm 包（如 `packages/host-kettu`），本阶段先在 `packages/core` 与 `packages/cli` 内聚。
- 不引入 MCP Server，不改动 `packages/kettu-plugin` 的 Tier 1 纯内容形态。
- 不修改已有历史任务归档记录（`.trellis/tasks/archive/**`）与历史 changelog。

---

## Acceptance Criteria

- [x] **AC-1（命令与包名切换）**：`packages/cli/package.json` 的 `bin` 仅包含 `trellisx` 和 `tlx`（指向 `./bin/trellisx.js`）；`trellisx --help` / `tlx --version` 正常运行；全仓发布/校验脚本、`session_context.py`、CI workflows 与 `upgrade.ts` 均指向 `@misaka10091/trellisx*` 与 `trellisx`。
- [x] **AC-2（不变集保护）**：`.trellis/` 目录读写、`TRELLIS_*` 环境变量、`/trellis:*` 命令与 `trellis-*` 技能名全部保持不变，原版 `.trellis/` 项目可直接被 `trellisx` 无缝读取。
- [x] **AC-3（HostAdapter 抽象）**：`@misaka10091/trellisx-core/host` 零外部依赖导出完整；`getProjectContext()` 返回 `host: { id, name, detectedBy }`（Kettu 下为 `id: "kettu"`，非 Kettu 下为 `id: "standalone"`），`isKettuHost` 与之保持一致；`packages/cli/src/hosts/kettu/` 内聚所有 Kettu 扩展注册逻辑。
- [x] **AC-4（双环境 Workflow 自动路由）**：在同时存在 `.trellis/workflow.md`（native）与 `.trellis/workflows/kettu.md` 的项目中，TS Core、Python `workflow_selection.py`、`session-start.py`、`pi` 与 `opencode` 均在 `KETTU_MCP_SESSION=1` 时自动解析 `kettu.md`，在非 Kettu 时自动解析 `workflow.md`；当设置 `TRELLIS_WORKFLOW=native`、`default_workflow: native`、`host_workflow_routing: false` 或 `TRELLIS_HOST_WORKFLOW_ROUTING=0` 时，Kettu 下也确定性回落 `workflow.md`。
- [x] **AC-5（`init` 双模板与老项目回退）**：`trellisx init` 默认写入 `.trellis/workflow.md`（进 hash）与 `.trellis/workflows/kettu.md`（不进 hash）；对于缺少 `.trellis/workflows/kettu.md` 的老项目，在 Kettu 下运行 `trellisx context --json` 仍可通过内置 Host 模板回退输出 `kettu` workflow。
- [x] **AC-6（Kettu Plugin 合规）**：`packages/kettu-plugin` 中所有命令已切换为 `trellisx`，且通过 `marketplace_check` 校验无 error。
- [x] **AC-7（全仓质量门禁）**：根仓库 `pnpm build`、`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm --filter @misaka10091/trellisx lint:py`、`pnpm release:check` 全部通过，Dogfood Twin Sync 字节级一致。
