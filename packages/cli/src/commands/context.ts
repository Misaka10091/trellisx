import path from "node:path";
import chalk from "chalk";
import type { Command } from "commander";
import {
  resolveTrellisRoot,
  type TrellisRoot,
} from "@misaka10091/trellisx-core/task";
import { getProjectContext } from "@misaka10091/trellisx-core/workspace";
import { CLI_BIN_NAME } from "../constants/version.js";
import {
  findBundledHostWorkflowContent,
  getCliHostAdapters,
} from "../hosts/index.js";

export interface ContextCommandOptions {
  task?: string;
  status?: string;
  contextId?: string;
  cwd?: string;
  json?: boolean;
}

function fail(error: unknown): never {
  console.error(
    chalk.red("Error:"),
    error instanceof Error ? error.message : error,
  );
  if (process.env.DEBUG || process.env.TRELLIS_DEBUG) {
    console.error(error instanceof Error ? error.stack : error);
  }
  process.exit(1);
}

function requireRoot(cwd?: string): TrellisRoot {
  const start = path.resolve(cwd ?? process.cwd());
  const root = resolveTrellisRoot(start);
  if (!root) {
    throw new Error(
      `Trellis project not found from ${start} (missing .trellis directory)`,
    );
  }
  return root;
}

function displayPath(repoRoot: string, file: string): string {
  if (file.startsWith("bundled:")) return file;
  const relative = path.relative(repoRoot, file);
  if (!relative) return ".";
  return relative.split(path.sep).join("/");
}

export function runContext(options: ContextCommandOptions): void {
  const root = requireRoot(options.cwd);
  const context = getProjectContext(root.repoRoot, {
    ...(options.task === undefined ? {} : { taskRef: options.task }),
    ...(options.status === undefined ? {} : { status: options.status }),
    ...(options.contextId === undefined
      ? {}
      : { contextId: options.contextId }),
    hostAdapters: getCliHostAdapters(),
    fallbackWorkflowContent: findBundledHostWorkflowContent,
    cliBin: CLI_BIN_NAME,
  });

  if (options.json) {
    console.log(JSON.stringify(context, null, 2));
    return;
  }

  for (const warning of context.effectiveWorkflow.warnings) {
    console.error(chalk.yellow(`warning: ${warning}`));
  }

  const workflow = context.effectiveWorkflow;
  const stateStatus =
    options.status ??
    context.activeTask?.status ??
    (options.task === undefined ? "no_task" : "task_error");

  console.log(`Repository: ${context.repoRoot}`);
  if (context.isLinkedWorktree) {
    console.log(
      `Worktree: linked${context.mainWorktreeRoot ? ` (main: ${context.mainWorktreeRoot})` : ""}`,
    );
  } else {
    console.log("Worktree: main");
  }
  console.log(
    `Host: ${context.host.name}${context.host.detectedBy ? ` (${context.host.detectedBy})` : ""}`,
  );
  if (context.hostHint) {
    console.log(context.hostHint);
  }
  console.log(`Developer: ${context.developer ?? "(unknown)"}`);
  console.log(
    `Workflow: ${workflow.id ?? "(default)"} (${workflow.source}) -> ${displayPath(context.repoRoot, workflow.path)}`,
  );
  if (workflow.phaseIndex) {
    console.log("Phase index:");
    console.log(workflow.phaseIndex);
  }
  if (context.activeTask) {
    console.log(
      `Active task: ${context.activeTask.slug} [${context.activeTask.status}] (${context.activeTask.dirName}) — ${context.activeTask.title}`,
    );
  } else {
    console.log("Active task: (none)");
  }
  console.log(`Tasks (${context.tasks.length}):`);
  for (const task of context.tasks) {
    const archived = task.archived ? " [archived]" : "";
    console.log(
      `  - ${task.slug} [${task.status}] (${task.source})${archived} — ${task.title}`,
    );
  }
  console.log(`Spec packages (${context.specPackages.length}):`);
  for (const specPackage of context.specPackages) {
    const layers = specPackage.layers
      .map((layer) => `${layer.name}=${layer.indexPath}`)
      .join(", ");
    const index = specPackage.indexPath ?? "(no index)";
    console.log(
      `  - ${specPackage.name}: ${index}${layers ? `; layers: ${layers}` : ""}`,
    );
  }
  console.log(`Workflow state [${stateStatus}]:`);
  if (context.workflowState === null) {
    console.log("(none)");
  } else {
    console.log(context.workflowState);
  }
}

export function registerContextCommand(program: Command): void {
  program
    .command("context")
    .description(
      "Show project context (developer, effective workflow, active tasks, spec packages, worktree) and workflow-state guidance",
    )
    .option("--task <slug>", "Task slug or directory name to inspect")
    .option(
      "--status <status>",
      "Workflow status used to select the [workflow-state] block",
    )
    .option("--context-id <id>", "Session context id for active task lookup")
    .option(
      "--cwd <dir>",
      "Directory to resolve the Trellis checkout from (default: current directory)",
    )
    .option("--json", "Output machine-readable JSON")
    .action((options: ContextCommandOptions) => {
      try {
        runContext(options);
      } catch (error) {
        fail(error);
      }
    });
}
