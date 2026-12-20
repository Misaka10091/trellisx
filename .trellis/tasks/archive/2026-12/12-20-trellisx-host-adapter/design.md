# Technical Design — TrellisX Renaming & Pluggable Host Adapter Architecture

## 1. Architecture Overview

本次重构将「**Platform（AI 工具配置载体）**」与「**Host（运行时多会话编排宿主）**」彻底正交解耦，并在不破坏 `.trellis/` 数据事实源与 `TRELLIS_*` 环境变量契约的前提下，把包名与 CLI 命令品牌统一迁移至 `trellisx` / `tlx`。

```mermaid
flowchart TB
    Repo[".trellis/ 单一事实源\nworkflow.md (native) + workflows/kettu.md + tasks/ + spec/ + config.yaml"]

    subgraph CorePkg["@misaka10091/trellisx-core (零依赖)"]
        HostMod["./host\nHostAdapter · HostDetectionResult\nSTANDALONE_HOST_ADAPTER · KETTU_HOST_ADAPTER\ndetectHost() · resolveHostAdapter()"]
        WsMod["./workspace\nresolveEffectiveWorkflow() (6 层路由)\ngetProjectContext() (host + workflow)"]
        TaskSpec["./task · ./spec · ./mem · ./channel"]
    end

    subgraph CliPkg["@misaka10091/trellisx (bin: trellisx / tlx)"]
        Brand["constants/version.ts\nCLI_BIN_NAME='trellisx' · CLI_BIN_ALIAS='tlx'"]
        HostReg["src/hosts/\nindex.ts (CliHostRegistry)\nkettu/index.ts (Kettu 扩展内聚)"]
        WfRes["utils/workflow-resolver.ts\n消费 Host Registry 注册内置模板"]
        Cmds["commands/{init,context,workflow,upgrade,...}"]
        PyTpl["templates/ (Python hooks & scripts + Pi/OpenCode)\n同步 6 层路由与 trellisx 命令"]
    end

    subgraph PluginPkg["packages/kettu-plugin (Tier 1)"]
        KettuAssets["format: 2 workflow · roles · skill\n调用 trellisx --json"]
    end

    Repo <--> WsMod
    Repo <--> TaskSpec
    HostMod --> WsMod
    HostMod --> HostReg
    Brand --> Cmds
    Brand --> HostReg
    HostReg --> WfRes
    HostReg --> Cmds
    WsMod --> Cmds
    PyTpl -. "落盘到用户项目" .-> Repo
    KettuAssets -. "Kettu 运行时调用" .-> Cmds
```

---

## 2. Module 1 — Package & CLI Brand Migration (`trellisx` / `tlx`)

### 2.1 包与二进制入口映射

| 项 | 变更前 | 变更后 |
| --- | --- | --- |
| Core 包名 | `@misaka10091/kettu-trellis-core` | `@misaka10091/trellisx-core` |
| CLI 包名 | `@misaka10091/kettu-trellis` | `@misaka10091/trellisx` |
| Bin 映射 | `trellis`, `tl` → `./bin/trellis.js` | `trellisx`, `tlx` → `./bin/trellisx.js` |
| Commander 名称 | `program.name("trellis")` | `program.name(CLI_BIN_NAME)` (`"trellisx"`) |
| 品牌常量 | 无统一常量（硬编码） | `CLI_BIN_NAME = "trellisx"`, `CLI_BIN_ALIAS = "tlx"`（在 `packages/cli/src/constants/version.ts` 导出） |

### 2.2 精确替换边界（防误伤规则）

- **必须替换**：
  1. `package.json`（根、`packages/core`、`packages/cli`）中的包名、workspace filter 与依赖；
  2. CLI 源码中全部 `@misaka10091/kettu-trellis-core/*` 导入改为 `@misaka10091/trellisx-core/*`；
  3. `packages/cli/src/cli/index.ts`（`program.name`、`Run: trellisx update/upgrade`）、`commands/upgrade.ts`（`which/where trellisx`、`Run: trellisx --version`）及其他命令 help / 提示文本；
  4. 构建、发布与 CI 脚本：`packages/cli/scripts/{release.js,check-manifest-continuity.js,create-manifest.js,bump-versions.js,release-preflight.js}`、`.github/workflows/{ci.yml,publish.yml}`；
  5. `packages/cli/src/templates/trellis/scripts/common/session_context.py` 的 `_PACKAGE_NAME = "@misaka10091/trellisx"` 及 `"run trellisx update"`（同步 live twin）；
  6. 模板中的 **CLI 子命令调用**（`trellis init|update|upgrade|workflow|context|spec|task|journal|channel|mem|ablate|restore|uninstall|platforms`、`tl mem`）与 `npm install -g @misaka10091/trellisx`；
  7. `packages/kettu-plugin/**` 中所有 `trellis` 命令调用与文档。
- **严禁替换（不变集）**：
  - `.trellis/`、`~/.trellis/` 目录路径及 `.trellis/*` 文件名；
  - `TRELLIS_*` 环境变量（`TRELLIS_CONTEXT_ID`、`TRELLIS_TASK_ROOT`、`TRELLIS_WORKFLOW`、`TRELLIS_WORKFLOW_STATE`、`TRELLIS_DISABLE_WORKFLOW_STATE`、`TRELLIS_HOST_WORKFLOW_ROUTING`、`TRELLIS_DEVELOPER`、`TRELLIS_HOOKS` 等）；
  - 平台 Slash 命令（`/trellis:*`、`/trellis-*`）；
  - 技能名、子代理名与角色名（`trellis-channel`、`trellis-meta`、`trellis-kettu`、`trellis-implement`、`trellis-check`、`trellis-research`、`trellis-explorer`、`trellis-implementer`、`trellis-reviewer` 等）；
  - `packages/cli/src/templates/trellis/` 内部目录名与导出符号名（保持结构稳定，减少无关 diff）。

---

## 3. Module 2 — `HostAdapter` 抽象与 `hosts/kettu` 内聚

### 3.1 Core 层：`@misaka10091/trellisx-core/host`

在 `packages/core/package.json` 新增 subpath export：
```json
"./host": {
  "types": "./dist/host/index.d.ts",
  "import": "./dist/host/index.js",
  "default": "./dist/host/index.js"
}
```

文件结构（严格零外部依赖，无 `console.*` / `process.exit` / `process.argv`）：
- `packages/core/src/host/types.ts`
  ```ts
  export type BuiltinHostId = "standalone" | "kettu";
  export type HostId = BuiltinHostId | (string & {});

  export interface HostDetectionMatch {
    detectedBy: string;
  }

  export interface HostDetectionResult {
    id: HostId;
    name: string;
    detectedBy: string | null;
    defaultWorkflowId: string | null;
  }

  export interface HostAdapter {
    readonly id: HostId;
    readonly name: string;
    readonly defaultWorkflowId?: string;
    detect(env: NodeJS.ProcessEnv): HostDetectionMatch | null;
    formatSessionHint?(cliBin: string): string;
  }
  ```
- `packages/core/src/host/standalone.ts`：`STANDALONE_HOST_ADAPTER`（`id: "standalone"`, `name: "Standalone"`, `detect: () => null`）。
- `packages/core/src/host/kettu.ts`：`KETTU_HOST_ADAPTER`：
  - `id: "kettu"`，`name: "Kettu"`，`defaultWorkflowId: "kettu"`
  - `detect(env)`: `env.KETTU_MCP_SESSION === "1" ? { detectedBy: "KETTU_MCP_SESSION=1" } : null`
  - `formatSessionHint(cliBin = "trellisx")`: `` `Host: Kettu (prefer native ${cliBin} CLI with --json and Kettu start_session for sub-tasks)` ``
- `packages/core/src/host/registry.ts`：
  - `DEFAULT_HOST_ADAPTERS: readonly HostAdapter[] = [KETTU_HOST_ADAPTER]`
  - `resolveHostAdapter(env, adapters = DEFAULT_HOST_ADAPTERS): { adapter: HostAdapter; detection: HostDetectionResult }`
  - `detectHost(env, adapters = DEFAULT_HOST_ADAPTERS): HostDetectionResult`
- `packages/core/src/host/index.ts`：统一导出以上类型、内置适配器与解析函数。

### 3.2 Core 层：`workspace/context.ts` 演进

- `ProjectContextOptions` 新增可选 `hostAdapters?: readonly HostAdapter[]`、`fallbackWorkflowContent?: (id: string) => string | null`、`cliBin?: string`。
- `ProjectContext` 扩展为：
  ```ts
  export interface ProjectContext extends TrellisRoot {
    host: HostDetectionResult;
    /** @deprecated Derived from `host.id === "kettu"`. Prefer `host.id`. */
    isKettuHost: boolean;
    hostHint: string | null;
    developer: string | null;
    effectiveWorkflow: EffectiveWorkflow;
    workflowState: string | null;
    activeTask: TaskDetails | null;
    tasks: TaskSummary[];
    specPackages: SpecPackageIndex[];
  }
  ```
- `packages/cli/src/commands/context.ts` 文本输出改为通用格式：
  - `Host: ${context.host.name}${context.host.detectedBy ? ` (${context.host.detectedBy})` : ""}`
  - 当 `context.hostHint` 非空时附带提示行；不再在 `context.ts` 中写死 Kettu 判断。

### 3.3 CLI 层：`packages/cli/src/hosts/`

- `packages/cli/src/hosts/types.ts`：
  ```ts
  export interface CliHostWorkflowDefinition {
    id: string;
    name: string;
    description: string;
    bundledPath: string;
    content: string;
    /** Whether `init` writes `.trellis/workflows/<id>.md` by default when absent. */
    seedOnInit: boolean;
  }

  export interface CliHostExtension {
    adapter: HostAdapter;
    workflow?: CliHostWorkflowDefinition;
  }
  ```
- `packages/cli/src/hosts/kettu/index.ts`：
  - 导出 `KETTU_WORKFLOW_ID = "kettu"` 与 `kettuHostExtension: CliHostExtension`（绑定 `KETTU_HOST_ADAPTER` + `kettuWorkflowMdTemplate`，`seedOnInit: true`）。
- `packages/cli/src/hosts/index.ts`：
  - `CLI_HOST_EXTENSIONS: readonly CliHostExtension[] = [kettuHostExtension]`
  - `getCliHostAdapters()`、`getBundledHostWorkflows()`、`getInitSeedWorkflows()`、`findBundledHostWorkflowContent(id)`。
- `packages/cli/src/utils/workflow-resolver.ts`：
  - `BUNDLED_WORKFLOWS` 改为 `[NATIVE_WORKFLOW, ...getBundledHostWorkflows()]`，不再直接导入 `kettuWorkflowMdTemplate`；保留 `KETTU_WORKFLOW_ID` re-export 以兼容现有调用方/测试。

---

## 4. Module 3 — 双环境 Workflow 自动路由与 `init` 协同

### 4.1 统一 6 层解析优先级（TS Core + Python + Pi/OpenCode）

所有运行时消费者共享完全一致的优先级（从高到低）：

| 优先级 | `source` | 来源 | 失配行为 |
| --- | --- | --- | --- |
| 1 | `task` | `task.json.workflow`（或显式 `options.taskWorkflow`） | 非法 id / 缺文件时输出 warning 并跌落下一层；若为 `"native"` 且 `.trellis/workflows/native.md` 缺失，**直接命中 `.trellis/workflow.md` 停止跌落** |
| 2 | `env` | 环境变量 `TRELLIS_WORKFLOW` | 非法 id / 缺文件时静默跌落；若为 `"native"` 且 `.trellis/workflows/native.md` 缺失，**直接命中 `.trellis/workflow.md` 停止跌落** |
| 3 | `developer` | `.trellis/.developer` 中的 `workflow=<id>`（支持 linked worktree 回退主工作树） | 同上（支持 `"native"` 显式压制） |
| 4 | `config` | `.trellis/config.yaml` 的 `default_workflow` | 同上（支持 `"native"` 显式压制） |
| 5 | `host` | 当未禁用自动路由（`config.yaml` 中 `host_workflow_routing !== false` 且 `env.TRELLIS_HOST_WORKFLOW_ROUTING !== "0"`）时，读取当前激活 Host 的 `defaultWorkflowId`（如 Kettu → `"kettu"`） | 先查当前 worktree `.trellis/workflows/<id>.md` → 再查主工作树 `.trellis/workflows/<id>.md` → 若提供 `fallbackWorkflowContent(id)`（CLI 内置）则回退内置内容（`path: "bundled:host/<id>"`）→ 否则跌落 `global` |
| 6 | `global` | `.trellis/workflow.md` | 最终兜底（`id: null`） |

> **关键不变量 — `native` 显式压制**：
> 在 Kettu 环境下，如果用户通过 `TRELLIS_WORKFLOW=native`、`.developer` 中 `workflow=native` 或 `config.yaml` 中 `default_workflow: native` 显式要求使用 `native`，即使磁盘上没有 `.trellis/workflows/native.md`，解析器也必须直接命中 `.trellis/workflow.md` 并终止，**绝不跌落到第 5 层 `host` 路由**。

### 4.2 `config.yaml` 新增可选配置项（默认开启、向后兼容）

在 `packages/cli/src/templates/trellis/config.yaml` 的 `Default workflow` 小节补充注释说明：
```yaml
# Auto-route to a host-specific workflow (e.g. `.trellis/workflows/kettu.md`
# when running inside Kettu with KETTU_MCP_SESSION=1) if no explicit task,
# env (`TRELLIS_WORKFLOW`), developer, or `default_workflow` override is set.
# Set to `false` (or `TRELLIS_HOST_WORKFLOW_ROUTING=0`) to always use
# `.trellis/workflow.md`.
#
# host_workflow_routing: true
```
- TS Core：`readWorkspaceSetting` 扩展支持 `"host_workflow_routing"`，并新增布尔解析函数 `isHostWorkflowRoutingEnabled(root, env)`（`TRELLIS_HOST_WORKFLOW_ROUTING` 优先于 `config.yaml`，缺省为 `true`；兼容 `true/false/yes/no/1/0/on/off`）。
- Python：`packages/cli/src/templates/trellis/scripts/common/config.py` 新增 `is_host_workflow_routing_enabled(repo_root)`（复用已有 `coerce_config_bool`），同步 live twin。

### 4.3 `init` 双模板落盘与 `.template-hashes.json` 契约

- `trellisx init`（未传自定义 `--workflow` 或 `--workflow native` 时）：
  1. 照常写入 `.trellis/workflow.md`（`native`），照常计入 `.template-hashes.json`（与非 Kettu / 原版完全一致）；
  2. 遍历 `getInitSeedWorkflows()`（当前包含 `kettu`）：若 `.trellis/workflows/kettu.md` **不存在**，则原子写入（`atomicWriteFile`）该文件；**若已存在则不覆盖**；**绝不写入 `.template-hashes.json`**（严格遵守 `commands-workflow.md` 的 user-managed library 契约）。
- `trellisx init --workflow kettu`（用户显式指定主 workflow 为 `kettu` 时）：保持现有行为，直接写入 `.trellis/workflow.md` 并移除其 hash 条目。
- `trellisx update`：保持只托管 `.trellis/workflow.md`（不覆写用户可自定义的 `.trellis/workflows/kettu.md`）；用户需要刷新本地 `kettu.md` 时运行 `trellisx workflow --save kettu --force`。
- **老项目零迁移体验**：对于已由上游 `trellis init` 初始化、尚未生成 `.trellis/workflows/kettu.md` 的项目：
  - `trellisx context` 经由 `fallbackWorkflowContent: findBundledHostWorkflowContent` 自动返回内置 `kettu` workflow（`source: "host"`）；
  - Python hooks 在缺少磁盘文件时安全回退 `.trellis/workflow.md`，同时在 `Host: Kettu` 提示行指引使用原生 `trellisx` CLI（并可运行 `trellisx workflow --save kettu` 补齐本地文件）。

### 4.4 多端同步范围（防止规则漂移）

| 消费者 | 文件路径 | 对齐改动 |
| --- | --- | --- |
| TS Core | `packages/core/src/workspace/workflow.ts` | 实现 6 层路由 + worktree 回退 + `native` 压制 + `fallbackWorkflowContent` |
| Python Core | `packages/cli/src/templates/trellis/scripts/common/{config.py,workflow_selection.py,git_context.py,session_context.py}` + `.trellis/scripts/common/*` live twin | 实现 6 层路由 + worktree 回退 + `native` 压制 + 抽离 `_detect_host()` + 更新 `_PACKAGE_NAME` 与 `trellisx` 提示 |
| Python Hooks | `packages/cli/src/templates/{shared-hooks,codex/hooks,copilot/hooks}/session-start.py` + `.claude/hooks/session-start.py` live twin | 使用 `trellisx` 提示文本，非 Kettu 环境保持零输出 |
| Pi Extension | `packages/cli/src/templates/pi/extensions/trellis/index.ts.txt` | 同步 `TRELLIS_WORKFLOW`、`native` 压制、`KETTU_MCP_SESSION=1` 宿主路由与 `host_workflow_routing` 开关 |
| OpenCode Plugin | `packages/cli/src/templates/opencode/plugins/inject-workflow-state.js` | 同步 `TRELLIS_WORKFLOW`、`native` 压制、`KETTU_MCP_SESSION=1` 宿主路由与 `host_workflow_routing` 开关 |

---

## 5. Risks & Mitigations

| 风险 | 影响 | 缓解措施 |
| --- | --- | --- |
| 全局替换误伤 `.trellis/`、`TRELLIS_*`、`/trellis:*`、`trellis-*` | 破坏与原版数据兼容及平台命令/技能发现 | 禁止无差别替换；按文件清单精确修改，并在回归测试中增加不变集断言 |
| Dogfood Twin Sync 漂移 | `regression.test.ts` 失败或本仓库运行脚本与模板不一致 | Python 脚本与 hooks 修改后同步复制 live twin，并用 `regression.test.ts` 与 `git diff` 逐文件校验 |
| `check-manifest-continuity.js` 查询新 npm 包名 404 | 首次发包前 preflight 误报错 | 核实第 100 行对 404 返回 `[]` 的既有容错，并补单测验证新包名 preflight 行为 |
| `pi` / `opencode` 扩展与 Core/Python 路由不一致 | 在 Pi / OpenCode 下行为与 Claude Code / Codex 分叉 | 在同一轮同步更新 `pi` 与 `opencode` 模板并补对应模板单测 |
| `pnpm-lock.yaml` workspace 包名变更不同步 | `pnpm install` / `pnpm build` / `pnpm typecheck` 解析 `@misaka10091/trellisx-core` 失败 | 修改包名后执行 `pnpm install --offline`（或 `pnpm install`）刷新 workspace 软链与 lockfile，再跑全套 build/typecheck/test |
