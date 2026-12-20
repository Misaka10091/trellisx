# Implementation Plan — TrellisX Renaming & Pluggable Host Adapter Architecture

> 待用户审阅并确认 `prd.md`、`design.md` 与本计划后，再将任务状态流转为 `in_progress` 并按阶段执行。

## Execution Strategy

遵循主会话统筹生命周期 + `gemini-helium`（核心实现）+ `gpt-6.3-astra`（独立只读审查）的分工节奏，分 5 个可独立验证的阶段推进：

---

### Phase 1 — Core 层 `HostAdapter` 抽象与 6 层 Workflow 自动路由

**涉及文件**：
- `packages/core/package.json`（先加 `./host` 导出，包名统一在 Phase 4 切换或本阶段预留——**建议 Phase 1 先完成所有逻辑重构、测试全绿，Phase 4 原子完成包名/命令名全仓切换，降低 diff 干扰**）
- `packages/core/src/host/{types.ts,standalone.ts,kettu.ts,registry.ts,index.ts}`（新增）
- `packages/core/src/index.ts`（按约定视需要保持根导出精简）
- `packages/core/src/workspace/workflow.ts`（6 层路由 + `native` 压制 + worktree 回退 + `host_workflow_routing` + `fallbackWorkflowContent`）
- `packages/core/src/workspace/context.ts`（`host: HostDetectionResult` + `hostHint` + 兼容 `isKettuHost`）
- `packages/core/test/host/host.test.ts`（新增）
- `packages/core/test/workspace/{workflow.test.ts,context.integration.test.ts}`（补充 6 层优先级、`native` 压制、worktree 回退、禁用开关单测）

**验收命令**：
```bash
pnpm build:core && pnpm test:core && pnpm --filter @misaka10091/kettu-trellis-core lint
```

---

### Phase 2 — CLI 层 `src/hosts/` 扩展注册、`init` 双模板与 `context` 适配

**涉及文件**：
- `packages/cli/src/constants/version.ts`（新增 `CLI_BIN_NAME`、`CLI_BIN_ALIAS` 常量，先导出并在 Phase 4 切换字面量或直接在此阶段定义 `"trellisx"` / `"tlx"` — **更佳做法：Phase 4 原子切换字面量，Phase 2 先全部改为引用常量**）
- `packages/cli/src/hosts/{types.ts,index.ts,kettu/index.ts}`（新增）
- `packages/cli/src/utils/workflow-resolver.ts`（消费 `CLI_HOST_EXTENSIONS`，移除对 `kettuWorkflowMdTemplate` 的直接硬编码）
- `packages/cli/src/commands/context.ts`（使用 `host` / `hostHint` 与 `findBundledHostWorkflowContent` 回退）
- `packages/cli/src/configurators/workflow.ts` & `packages/cli/src/commands/init.ts`（默认 `init` 顺手落盘 `.trellis/workflows/kettu.md`，不写入 `.template-hashes.json`，已存在不覆盖）
- `packages/cli/src/templates/trellis/config.yaml`（补充 `host_workflow_routing` 说明注释）
- `packages/cli/test/commands/{native-cli.integration.test.ts,workflow.integration.test.ts}` & `packages/cli/test/configurators/`（补充 `init` 双模板、hash 边界与老项目内置回退测试）

**验收命令**：
```bash
pnpm build && pnpm test:cli
```

---

### Phase 3 — Python Scripts / Hooks / Pi & OpenCode 双端路由对齐 + Dogfood Twin Sync

**涉及文件**：
- `packages/cli/src/templates/trellis/scripts/common/{config.py,workflow_selection.py,git_context.py}`
- `packages/cli/src/templates/{shared-hooks,codex/hooks,copilot/hooks}/session-start.py`
- `packages/cli/src/templates/pi/extensions/trellis/index.ts.txt`
- `packages/cli/src/templates/opencode/plugins/inject-workflow-state.js`
- Live twin 同步：`.trellis/scripts/common/{config.py,workflow_selection.py,git_context.py}`、`.claude/hooks/session-start.py`
- 测试：`packages/cli/test/scripts/kettu-worktree.integration.test.ts`、`packages/cli/test/templates/{shared-hooks.test.ts,pi.test.ts,opencode.test.ts}`、`packages/cli/test/regression.test.ts`

**验收命令**：
```bash
pnpm build && pnpm test && pnpm --filter @misaka10091/kettu-trellis lint:py
```

---

### Phase 4 — 全仓原子重命名至 `trellisx` / `tlx`（`@misaka10091/trellisx*`）与 Kettu Plugin 对齐

**涉及文件**：
- 包配置与入口：`package.json`、`packages/core/package.json`、`packages/cli/package.json`、`packages/cli/bin/trellisx.js`（替换 `bin/trellis.js`）、`pnpm-lock.yaml`
- 常量与 CLI 代码：`packages/cli/src/constants/version.ts`（`CLI_BIN_NAME = "trellisx"`, `CLI_BIN_ALIAS = "tlx"`）、全量 `@misaka10091/trellisx-core/*` imports、`packages/cli/src/cli/index.ts`、`packages/cli/src/commands/upgrade.ts` 等命令文案
- 发布与 CI 脚本：`packages/cli/scripts/{release.js,check-manifest-continuity.js,create-manifest.js,bump-versions.js,release-preflight.js}`、`.github/workflows/{ci.yml,publish.yml}`
- 模板与脚本中的 CLI 命令字面量：`session_context.py`（`_PACKAGE_NAME = "@misaka10091/trellisx"` + twin）、`workflows/kettu.md`、`workflow.md`、`config.yaml`、`session-start.py`、`git_context.py`、`bundled-skills/**`、`pi`/`omp`/`opencode` 提示文案（**严格遵守不变集边界，不误伤 `.trellis/`、`TRELLIS_*`、`/trellis:*`、`trellis-*`**）
- Kettu Plugin：`packages/kettu-plugin/{plugin.json,README.md,skills/trellis-kettu/SKILL.md,sh.kettu/roles/*.md,sh.kettu/workflows/trellis-feature-delivery.yaml}`
- 文档与测试：`README.md`、`README_CN.md`、20 个受影响测试文件

**验收命令**：
```bash
pnpm install
pnpm build
pnpm typecheck
pnpm lint
pnpm --filter @misaka10091/trellisx lint:py
pnpm test
pnpm release:check
node packages/cli/bin/trellisx.js --version
node packages/cli/bin/trellisx.js context --json
```
并对 `packages/kettu-plugin` 执行 Kettu `marketplace_check` 校验。

---

### Phase 5 — 独立只读审查与收尾

- 派发独立只读审查会话（`codex` / `gpt-6.3-astra` / `high` / `read-only`）核查：
  1. 重命名是否误伤 `.trellis/`、`TRELLIS_*`、`/trellis:*`、`trellis-*`；
  2. Core `HostAdapter` 零依赖边界与 subpath exports 合规性；
  3. TS / Python / Pi / OpenCode 6 层路由及 `native` 显式压制语义一致性；
  4. `.template-hashes.json` 边界与 Dogfood Twin Sync 一致性。
- 修复审查发现，复跑全量门禁，交付验收。
