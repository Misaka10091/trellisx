import path from "node:path";

import {
  resolveHostAdapter,
  type HostAdapter,
  type HostDetectionResult,
} from "../host/index.js";
import { directoryEntries, lstatIfPresent, managedPath } from "../internal/project-fs.js";
import { getSessionActiveTask, getTask, listTasks, type TaskDetails, type TaskSummary } from "../task/store.js";
import { requireTrellisRoot, type TrellisRoot } from "../task/worktree.js";
import { getDeveloper } from "./developer.js";
import { extractWorkflowStateBlock, resolveEffectiveWorkflow, type EffectiveWorkflow } from "./workflow.js";

export interface SpecPackageIndex {
  name: string;
  indexPath: string | null;
  layers: { name: string; indexPath: string }[];
}

export interface ProjectContextOptions {
  contextId?: string;
  taskRef?: string;
  status?: string;
  env?: NodeJS.ProcessEnv;
  hostAdapters?: readonly HostAdapter[];
  fallbackWorkflowContent?: (id: string) => string | null;
  cliBin?: string;
}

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

function specPackageIndexes(root: string): SpecPackageIndex[] {
  const spec = managedPath(root, ".trellis", "spec");
  const packages: SpecPackageIndex[] = [];
  const indexAt = (relative: string): string | null =>
    lstatIfPresent(managedPath(root, relative))?.isFile() ? relative : null;
  const rootIndex = indexAt(".trellis/spec/index.md");
  if (rootIndex) packages.push({ name: ".", indexPath: rootIndex, layers: [] });
  for (const entry of directoryEntries(spec)) {
    if (!entry.isDirectory()) continue;
    const relative = `.trellis/spec/${entry.name}`;
    const indexPath = indexAt(`${relative}/index.md`);
    const layers: SpecPackageIndex["layers"] = [];
    for (const layer of directoryEntries(managedPath(root, relative))) {
      if (!layer.isDirectory()) continue;
      const index = indexAt(`${relative}/${layer.name}/index.md`);
      if (index) layers.push({ name: layer.name, indexPath: index });
    }
    layers.sort((a, b) => a.name.localeCompare(b.name, "en"));
    if (indexPath || layers.length) packages.push({ name: entry.name, indexPath, layers });
  }
  return packages.sort((a, b) => a.name.localeCompare(b.name, "en"));
}

export function getProjectContext(repoRoot: string, options: ProjectContextOptions = {}): ProjectContext {
  const roots = requireTrellisRoot(repoRoot);
  const root = roots.repoRoot;
  const env = options.env ?? process.env;
  const { adapter, detection: host } = resolveHostAdapter(env, options.hostAdapters);
  const hostHint = adapter.formatSessionHint?.(options.cliBin ?? "trellisx") ?? null;
  const contextId = options.contextId ?? env.TRELLIS_CONTEXT_ID?.trim();
  const activeRef = options.taskRef === undefined && contextId
    ? getSessionActiveTask(root, contextId) : null;
  const ref = options.taskRef ?? (activeRef ? path.posix.basename(activeRef) : null);
  const activeTask = ref === null ? null : getTask(root, ref);
  const effectiveWorkflow = resolveEffectiveWorkflow(root, {
    taskDir: activeTask?.taskDir,
    env,
    ...(options.hostAdapters === undefined ? {} : { hostAdapters: options.hostAdapters }),
    ...(options.fallbackWorkflowContent === undefined
      ? {}
      : { fallbackWorkflowContent: options.fallbackWorkflowContent }),
  });
  const status = options.status ?? activeTask?.status ?? (ref ? "task_error" : "no_task");
  return {
    ...roots,
    host,
    isKettuHost: host.id === "kettu",
    hostHint,
    developer: getDeveloper(root, env),
    effectiveWorkflow,
    workflowState: effectiveWorkflow.content === null ? null : extractWorkflowStateBlock(effectiveWorkflow.content, status),
    activeTask,
    tasks: listTasks(root),
    specPackages: specPackageIndexes(root),
  };
}
