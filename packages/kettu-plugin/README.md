# trellis-kettu

Kettu 原生插件，用于把 **Trellis 任务生命周期（`.trellis/`）** 与 Kettu 的双入口协作方式打通。

## 定位

- **纯净 Tier 1 内容型插件**：仅包含 `plugin.json`、`sh.kettu/`（角色与 `format: 2` 工作流）与技能，不含 MCP Server，无常驻进程、无额外工具 schema 上下文税。
- **零 Python 依赖**：工作流与角色统一调用 Stage 3 提供的原生 Node/TS `trellis` CLI（`context`、`spec match`、`task`、`journal`），自动兼容 linked git worktree。
- **单一事实源**：所有阶段读写同一个 `.trellis/tasks/<MM-DD-slug>/` 目录，通过 `task_slug` 跨会话接力。

## 插件内容

```text
packages/kettu-plugin/
├── plugin.json
├── README.md
├── sh.kettu/
│   ├── roles/
│   │   ├── trellis-explorer.md
│   │   ├── trellis-implementer.md
│   │   └── trellis-reviewer.md
│   └── workflows/
│       └── trellis-feature-delivery.yaml
└── skills/
    └── trellis-kettu/
        └── SKILL.md
```

## 前提：提供原生 `trellis` 命令

在 Trellis 仓库根目录构建并全局链接 CLI：

```sh
pnpm install
pnpm build
cd packages/cli
pnpm link --global
trellis --version
```

确认项目已启用 Kettu 编排环境（任选其一）：

```sh
trellis init --workflow kettu
trellis workflow kettu
trellis workflow --save kettu
```

## 本地安装到 Kettu

1. 在 Kettu 中打开插件 / Marketplace 管理界面，选择「从本地文件夹安装插件」。
2. 选择本目录 `packages/kettu-plugin`（其根目录包含 `plugin.json`）。
3. 按确认卡片完成加载；也可以在 Kettu 会话中让助手使用 `install_extension` 工具，指定 `kind: "plugin"` 与本地目录 `packages/kettu-plugin`。
4. 安装后可在 Kettu 中看到：
   - 角色：`trellis-explorer`、`trellis-implementer`、`trellis-reviewer`；
   - `format: 2` 工作流：`trellis-feature-delivery`；
   - 技能：`trellis-kettu`。

插件不包含 MCP Server，也不执行任何额外脚本。

## 双入口日常使用

### 入口 1：Kettu 主会话编排

```sh
trellis context --json
trellis task create "Feature title" --description "Scope and acceptance" --slug my-feature --json
trellis spec match packages/cli/src/commands/task.ts --content --json
trellis task get my-feature --docs --json
trellis task start my-feature --json
trellis journal add --title "Feature shipped" --summary "Checks passed." --task my-feature --json
trellis task archive my-feature --json
```

派发实现或独立审查子会话时使用 Kettu `start_session` / `send_message` / `worktree`，在 prompt 开头带上 `no-trellis`（或设置 `TRELLIS_DISABLE_WORKFLOW_STATE=1`），并附任务目录/slug、相关 `.trellis/spec/` 路径与最小验收命令。子会话仍可通过 `trellis spec match ... --content` 获取路径级规范注入。

### 入口 2：Kettu 可视化 Workflow

从工作流列表选择 `trellis-feature-delivery`，按节点推进：

`Brainstorm & PRD` → `Design & Plan` → `Implement` → `Independent Check` → `Accept` → `Finish & Archive`

每个节点共享同一个 `task_slug` 与 `.trellis/` 任务目录；用户最终验收后再记录日志并归档。`trellis task archive` 与 `trellis journal add` 默认不执行 `git commit`，提交由用户按项目策略自行确认。

完整操作说明见 [skills/trellis-kettu/SKILL.md](skills/trellis-kettu/SKILL.md)。
