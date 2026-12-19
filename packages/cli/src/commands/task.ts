import path from "node:path";
import chalk from "chalk";
import type { Command } from "commander";
import {
  archiveTask,
  createTask,
  finishTask,
  getSessionActiveTask,
  getTask,
  listTasks,
  pauseTask,
  resolveTrellisRoot,
  setSessionActiveTask,
  startTask,
  type TaskDetails,
  type TaskSummary,
  type TrellisRoot,
} from "@misaka10091/kettu-trellis-core/task";

export interface TaskCommonOptions {
  cwd?: string;
  json?: boolean;
}

export interface TaskListOptions extends TaskCommonOptions {
  archived?: boolean;
  status?: string;
}

export interface TaskGetOptions extends TaskCommonOptions {
  docs?: boolean;
}

export interface TaskCreateOptions extends TaskCommonOptions {
  description: string;
  slug: string;
  workflow?: string;
  package?: string;
  parent?: string;
  priority?: string;
  assignee?: string;
  contextId?: string;
}

export interface TaskStatusOptions extends TaskCommonOptions {
  contextId?: string;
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

function addCommonOptions(command: Command): Command {
  return command
    .option(
      "--cwd <dir>",
      "Directory to resolve the Trellis checkout from (default: current directory)",
    )
    .option("--json", "Output machine-readable JSON");
}

function resolveContextId(explicit: string | undefined): string | undefined {
  if (explicit !== undefined) return explicit;
  const fromEnv = process.env.TRELLIS_CONTEXT_ID?.trim();
  if (!fromEnv) return undefined;
  return fromEnv;
}

function printTaskSummary(task: {
  slug: string;
  dirName: string;
  status: string;
  title: string;
  description: string;
  source: string;
  archived: boolean;
  taskDir: string;
}): void {
  console.log(`Task: ${task.slug} (${task.dirName})`);
  console.log(`Title: ${task.title}`);
  console.log(`Status: ${task.status}`);
  console.log(`Source: ${task.source}`);
  console.log(`Archived: ${task.archived ? "yes" : "no"}`);
  console.log(`Directory: ${task.taskDir}`);
  if (task.description) console.log(`Description: ${task.description}`);
}

function printTaskDetails(task: TaskDetails, includeDocs: boolean): void {
  printTaskSummary(task);
  console.log("Docs:");
  for (const [name, doc] of Object.entries(task.docs)) {
    console.log(`  - ${name}: ${doc.exists ? "present" : "absent"}`);
    if (includeDocs && doc.content !== undefined) {
      console.log("");
      console.log(`--- ${name} ---`);
      console.log(doc.content.replace(/(?:\r?\n)+$/u, ""));
      console.log("");
    }
  }
}

export function runTaskList(options: TaskListOptions): void {
  const root = requireRoot(options.cwd);
  const tasks = listTasks(root.repoRoot, {
    includeArchived: options.archived === true,
    ...(options.status === undefined ? {} : { status: options.status }),
  });
  if (options.json) {
    console.log(JSON.stringify(tasks, null, 2));
    return;
  }
  if (tasks.length === 0) {
    console.log("(no tasks)");
    return;
  }
  for (const task of tasks) {
    const archived = task.archived ? " [archived]" : "";
    console.log(
      `${task.slug} [${task.status}] (${task.source})${archived} — ${task.title}`,
    );
  }
}

export function runTaskGet(slug: string, options: TaskGetOptions): void {
  const root = requireRoot(options.cwd);
  const task = getTask(root.repoRoot, slug, {
    includeDocs: options.docs === true,
  });
  if (!task) throw new Error(`Task not found: ${slug}`);
  if (options.json) {
    console.log(JSON.stringify(task, null, 2));
    return;
  }
  printTaskDetails(task, options.docs === true);
}

export function runTaskCreate(
  title: string,
  options: TaskCreateOptions,
): void {
  const root = requireRoot(options.cwd);
  const contextId = resolveContextId(options.contextId);
  if (contextId !== undefined) {
    // Validate the context id before creating files so a bad id fails cleanly.
    getSessionActiveTask(root.repoRoot, contextId);
  }
  const created = createTask(root.repoRoot, {
    title,
    description: options.description,
    slug: options.slug,
    ...(options.assignee === undefined ? {} : { assignee: options.assignee }),
    ...(options.package === undefined ? {} : { package: options.package }),
    ...(options.workflow === undefined ? {} : { workflow: options.workflow }),
    ...(options.parent === undefined ? {} : { parent: options.parent }),
    ...(options.priority === undefined ? {} : { priority: options.priority }),
  });
  if (contextId !== undefined) {
    setSessionActiveTask(root.repoRoot, contextId, created.relativePath);
  }
  if (options.json) {
    console.log(JSON.stringify(created, null, 2));
    return;
  }
  console.log(
    `Created task ${created.slug} (${created.dirName}) at ${created.taskDir}`,
  );
  console.log(`Status: ${created.status}`);
}

function printLifecycleResult(
  task: TaskSummary,
  verb: string,
  options: TaskStatusOptions,
): void {
  if (options.json) {
    console.log(JSON.stringify(task, null, 2));
    return;
  }
  console.log(
    `Task ${task.slug} (${task.dirName}) ${verb}; status: ${task.status}`,
  );
}

export function runTaskStart(
  slug: string,
  options: TaskStatusOptions,
): void {
  const root = requireRoot(options.cwd);
  const contextId = resolveContextId(options.contextId);
  const updated = startTask(
    root.repoRoot,
    slug,
    contextId === undefined ? {} : { contextId },
  );
  printLifecycleResult(updated, "started", options);
}

export function runTaskFinish(
  slug: string,
  options: TaskStatusOptions,
): void {
  const root = requireRoot(options.cwd);
  const contextId = resolveContextId(options.contextId);
  const updated = finishTask(
    root.repoRoot,
    slug,
    contextId === undefined ? {} : { contextId },
  );
  printLifecycleResult(updated, "finished", options);
}

export function runTaskPause(
  slug: string,
  options: TaskStatusOptions,
): void {
  const root = requireRoot(options.cwd);
  const contextId = resolveContextId(options.contextId);
  const updated = pauseTask(
    root.repoRoot,
    slug,
    contextId === undefined ? {} : { contextId },
  );
  printLifecycleResult(updated, "paused", options);
}

export function runTaskArchive(
  slug: string,
  options: TaskCommonOptions,
): void {
  const root = requireRoot(options.cwd);
  const archived = archiveTask(root.repoRoot, slug);
  if (options.json) {
    console.log(JSON.stringify(archived, null, 2));
    return;
  }
  console.log(`Archived task ${archived.slug} to ${archived.taskDir}`);
  console.log(`Status: ${archived.status}`);
}

export function registerTaskCommand(program: Command): void {
  const task = program
    .command("task")
    .description(
      "Manage Trellis task lifecycle (list, get, create, start, finish, pause, archive)",
    );

  addCommonOptions(
    task
      .command("list")
      .description("List tasks (active by default, or include archived)")
      .option("--archived", "Include archived tasks")
      .option("--status <status>", "Only list tasks with this status"),
  ).action((options: TaskListOptions) => {
    try {
      runTaskList(options);
    } catch (error) {
      fail(error);
    }
  });

  addCommonOptions(
    task
      .command("get <slug>")
      .description("Show a task record and document presence")
      .option("--docs", "Include document contents"),
  ).action((slug: string, options: TaskGetOptions) => {
    try {
      runTaskGet(slug, options);
    } catch (error) {
      fail(error);
    }
  });

  addCommonOptions(
    task
      .command("create <title>")
      .description("Create a new task directory")
      .requiredOption("--description <desc>", "Task description (required)")
      .requiredOption("--slug <slug>", "Task slug (required)")
      .option("--workflow <id>", "Workflow id pinned by the task")
      .option("--package <pkg>", "Owning package")
      .option("--parent <slug>", "Parent task slug or directory name")
      .option("--priority <priority>", "Task priority (for example P1)")
      .option("--assignee <name>", "Task assignee")
      .option(
        "--context-id <id>",
        "Session context id to point at the new task (default: TRELLIS_CONTEXT_ID)",
      ),
  ).action((title: string, options: TaskCreateOptions) => {
    try {
      runTaskCreate(title, options);
    } catch (error) {
      fail(error);
    }
  });

  for (const [name, description, run] of [
    [
      "start",
      "Flip a planning task to in_progress and point the session active task at it (review is preserved)",
      runTaskStart,
    ],
    [
      "pause",
      "Clear the session active task pointer without changing task status",
      runTaskPause,
    ],
    [
      "finish",
      "Clear the session active task pointer without changing task status (archive marks completed)",
      runTaskFinish,
    ],
  ] as const) {
    addCommonOptions(
      task
        .command(`${name} <slug>`)
        .description(description)
        .option(
          "--context-id <id>",
          "Session context id (default: TRELLIS_CONTEXT_ID)",
        ),
    ).action((slug: string, options: TaskStatusOptions) => {
      try {
        run(slug, options);
      } catch (error) {
        fail(error);
      }
    });
  }

  addCommonOptions(
    task
      .command("archive <slug>")
      .description("Archive a task into .trellis/tasks/archive without git commit"),
  ).action((slug: string, options: TaskCommonOptions) => {
    try {
      runTaskArchive(slug, options);
    } catch (error) {
      fail(error);
    }
  });
}
