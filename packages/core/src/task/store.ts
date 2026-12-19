import fs from "node:fs";
import path from "node:path";

import {
  assertSafeSegment, directoryEntries, lstatIfPresent, managedPath, readOptionalText,
  withDirectoryLock, writeTextAtomic,
} from "../internal/project-fs.js";
import { getDeveloper } from "../workspace/developer.js";
import { validateTaskDirName } from "./paths.js";
import { emptyTaskRecord, isPlainObject, taskRecordSchema, type TrellisTaskRecord } from "./schema.js";
import { requireTrellisRoot, type TrellisRoot } from "./worktree.js";

const DOCUMENTS = ["prd.md", "design.md", "implement.md", "implement.jsonl", "check.jsonl"] as const;
const STATUSES = ["planning", "in_progress", "review", "completed"] as const;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

export type TaskStatus = (typeof STATUSES)[number];
export type TaskSource = "local" | "main-worktree";
export type TaskDocumentName = (typeof DOCUMENTS)[number];
export type StoredTaskRecord = TrellisTaskRecord & { workflow?: string; updatedAt?: string };

export interface TaskSummary {
  slug: string;
  dirName: string;
  taskDir: string;
  relativePath: string;
  source: TaskSource;
  archived: boolean;
  title: string;
  description: string;
  status: string;
  record: StoredTaskRecord;
}

export interface TaskDocument {
  path: string;
  exists: boolean;
  content?: string;
}

export interface TaskDetails extends TaskSummary {
  docs: Record<TaskDocumentName, TaskDocument>;
}

export interface CreateTaskInput {
  title: string;
  description: string;
  slug: string;
  assignee?: string;
  package?: string;
  workflow?: string;
  parent?: string;
  priority?: string;
}

export interface ListTasksOptions {
  includeArchived?: boolean;
  status?: string;
}

export interface GetTaskOptions {
  includeDocs?: boolean;
}

export interface UpdateTaskStatusOptions {
  contextId?: string;
  setActive?: boolean;
  clearActive?: boolean;
}

export interface TaskLifecycleOptions {
  contextId?: string;
}

interface Location {
  root: string;
  slug: string;
  dirName: string;
  relativePath: string;
  source: TaskSource;
  archived: boolean;
}

function assertTaskRef(ref: string): void {
  if (!SLUG.test(ref)) throw new Error(`Invalid task reference: ${JSON.stringify(ref)}`);
}

function requireText(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`Task ${label} is required`);
  return trimmed;
}

function localDate(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function taskLocations(roots: TrellisRoot, archived: boolean): Location[] {
  const locations: Location[] = [];
  function scan(root: string, relative: string, source: TaskSource, inArchive: boolean): void {
    const dir = managedPath(root, relative);
    for (const entry of directoryEntries(dir).sort((a, b) => a.name.localeCompare(b.name, "en"))) {
      const relativePath = `${relative}/${entry.name}`;
      const parts = validateTaskDirName(entry.name);
      if (parts && (entry.isDirectory() || entry.isSymbolicLink())) {
        locations.push({ root, slug: parts.slug, dirName: entry.name, relativePath, source, archived: inArchive });
      } else if (entry.isDirectory() && (inArchive || (archived && entry.name === "archive"))) {
        scan(root, relativePath, source, true);
      }
    }
  }
  scan(roots.repoRoot, ".trellis/tasks", "local", false);
  if (roots.mainWorktreeRoot) scan(roots.mainWorktreeRoot, ".trellis/tasks", "main-worktree", false);
  return locations;
}

function locate(roots: TrellisRoot, ref: string, includeArchived = false): Location | undefined {
  assertTaskRef(ref);
  return findLocation(taskLocations(roots, includeArchived), ref);
}

function findLocation(locations: Location[], ref: string): Location | undefined {
  return locations.find(location => !location.archived && location.dirName === ref)
    ?? locations.find(location => !location.archived && location.slug === ref)
    ?? locations.find(location => location.dirName === ref)
    ?? locations.find(location => location.slug === ref);
}

function taskFile(location: Location): string {
  return managedPath(location.root, location.relativePath, "task.json");
}

function readObject(file: string): Record<string, unknown> | null {
  const stat = lstatIfPresent(file);
  if (!stat) return null;
  if (!stat.isFile()) throw new Error(`Expected a regular file: ${file}`);
  const raw: unknown = JSON.parse(readOptionalText(file) ?? "");
  if (!isPlainObject(raw)) throw new Error(`Expected a JSON object: ${file}`);
  return raw;
}

function loadTask(location: Location): TaskSummary | null {
  const raw = readObject(taskFile(location));
  if (!raw) return null;
  // Older task.json files predate some canonical fields. Keep the existing
  // strict schema for callers of loadTaskRecord and fill absent fields here.
  const record: StoredTaskRecord = taskRecordSchema.parse({
    ...emptyTaskRecord({ id: location.slug, name: location.slug, createdAt: "" }),
    ...raw,
  });
  if (typeof raw.workflow === "string") record.workflow = raw.workflow;
  if (typeof raw.updatedAt === "string") record.updatedAt = raw.updatedAt;
  return recordSummary(record, location);
}

function details(task: TaskSummary, includeDocs = false): TaskDetails {
  const docs = {} as TaskDetails["docs"];
  for (const name of DOCUMENTS) {
    const file = managedPath(task.taskDir, name);
    const exists = lstatIfPresent(file)?.isFile() ?? false;
    docs[name] = { path: file, exists };
    if (exists && includeDocs) docs[name].content = fs.readFileSync(file, "utf8");
  }
  return { ...task, docs };
}

export function listTasks(repoRoot: string, options: ListTasksOptions = {}): TaskSummary[] {
  const roots = requireTrellisRoot(repoRoot);
  const localSlugs = new Set<string>();
  const tasks: TaskSummary[] = [];
  for (const location of taskLocations(roots, options.includeArchived ?? false)) {
    if (location.source === "main-worktree" && localSlugs.has(location.slug)) continue;
    try {
      const task = loadTask(location);
      if (!task) continue;
      if (task.source === "local") localSlugs.add(task.slug);
      if (options.status === undefined || task.status === options.status) tasks.push(task);
    } catch {
      // A corrupt or unsafe record cannot be listed. Direct lookup surfaces its error.
    }
  }
  return tasks;
}

export function getTask(repoRoot: string, taskRef: string, options: GetTaskOptions = {}): TaskDetails | null {
  const location = locate(requireTrellisRoot(repoRoot), taskRef, true);
  const task = location && loadTask(location);
  return task ? details(task, options.includeDocs) : null;
}

function requireActive(roots: TrellisRoot, ref: string): Location {
  const location = locate(roots, ref);
  if (!location || !lstatIfPresent(taskFile(location))?.isFile()) throw new Error(`Task not found: ${ref}`);
  return location;
}

function atomicJson(file: string, value: object): void {
  writeTextAtomic(file, JSON.stringify(value, null, 2) + "\n");
}

function withTaskLocks<T>(roots: TrellisRoot, operation: () => T): T {
  // The common checkout always locks first so linked operations cannot race
  // each other when creating, mutating, or archiving a shared task.
  if (roots.mainWorktreeRoot) {
    const mainLocks = managedPath(roots.mainWorktreeRoot, ".trellis", ".runtime", "locks");
    return withDirectoryLock(mainLocks, "tasks", () => {
      // A linked checkout with no local .trellis/ only operates main-worktree
      // tasks. Do not create an empty .trellis/ just to hold its lock.
      const localTrellis = managedPath(roots.repoRoot, ".trellis");
      if (!lstatIfPresent(localTrellis)?.isDirectory()) return operation();
      const localLocks = managedPath(roots.repoRoot, ".trellis", ".runtime", "locks");
      return withDirectoryLock(localLocks, "tasks", operation);
    });
  }
  return withDirectoryLock(
    managedPath(roots.repoRoot, ".trellis", ".runtime", "locks"),
    "tasks",
    operation,
  );
}

export function createTask(repoRoot: string, input: CreateTaskInput): TaskDetails {
  const title = requireText(input.title, "title");
  const description = requireText(input.description, "description");
  if (!SLUG.test(input.slug) || validateTaskDirName(input.slug)?.month) {
    throw new Error(`Invalid task slug: ${JSON.stringify(input.slug)}`);
  }
  if (input.workflow !== undefined && !/^[A-Za-z0-9_-]+$/u.test(input.workflow)) {
    throw new Error(`Invalid workflow id: ${JSON.stringify(input.workflow)}`);
  }
  const roots = requireTrellisRoot(repoRoot);
  const today = localDate();
  const dirName = `${today.slice(5)}-${input.slug}`;
  const location: Location = {
    root: roots.repoRoot, slug: input.slug, dirName, relativePath: `.trellis/tasks/${dirName}`,
    source: "local", archived: false,
  };
  return withTaskLocks(roots, () => {
    if (taskLocations(roots, true).some(task => task.slug === input.slug)) {
      throw new Error(`Task slug already exists: ${input.slug}`);
    }
    const parent = input.parent === undefined ? undefined : requireActive(roots, input.parent);
    const parentFile = parent ? taskFile(parent) : undefined;
    const parentRecord = parentFile ? readObject(parentFile) : null;
    const developer = getDeveloper(roots.repoRoot);
    const assignee = input.assignee ?? developer ?? "";
    const record: StoredTaskRecord = emptyTaskRecord({
      id: input.slug, name: input.slug, title, description, creator: developer ?? assignee, assignee,
      package: input.package ?? null, parent: parent?.dirName ?? null, priority: input.priority ?? "P2",
      createdAt: today,
    });
    if (input.workflow !== undefined) record.workflow = input.workflow;

    const target = managedPath(location.root, location.relativePath);
    const tasksDir = path.dirname(target);
    fs.mkdirSync(tasksDir, { recursive: true });
    const staging = fs.mkdtempSync(path.join(tasksDir, ".task-"));
    try {
      atomicJson(path.join(staging, "task.json"), record);
      writeTextAtomic(path.join(staging, "prd.md"), `# ${title}\n\n## Goal\n\n${description}\n`);
      writeTextAtomic(path.join(staging, "implement.jsonl"), "");
      writeTextAtomic(path.join(staging, "check.jsonl"), "");
      if (lstatIfPresent(target)) throw new Error(`Task directory already exists: ${target}`);
      fs.renameSync(staging, target);
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
    if (parentFile && parentRecord) {
      try {
        const children: unknown[] = Array.isArray(parentRecord.children) ? parentRecord.children : [];
        atomicJson(parentFile, { ...parentRecord, children: [...new Set([...children, dirName])] });
      } catch (error) {
        fs.rmSync(target, { recursive: true });
        throw error;
      }
    }
    return details(recordSummary(record, location));
  });
}

function recordSummary(record: StoredTaskRecord, location: Location): TaskSummary {
  const { slug, dirName, relativePath, source, archived } = location;
  return {
    slug, dirName, relativePath, source, archived, record,
    taskDir: managedPath(location.root, relativePath),
    title: record.title, description: record.description, status: record.status,
  };
}

function sessionFile(root: string, contextId: string): string {
  assertSafeSegment(contextId, "context ID");
  return managedPath(root, ".trellis", ".runtime", "sessions", `${contextId}.json`);
}

function storedRef(current: unknown): string | null {
  if (typeof current !== "string") return null;
  const normalized = current.replaceAll("\\", "/");
  const ref = normalized.startsWith(".trellis/tasks/") ? normalized.slice(".trellis/tasks/".length) : normalized;
  return SLUG.test(ref) ? ref : null;
}

export function getSessionActiveTask(repoRoot: string, contextId: string): string | null {
  const roots = requireTrellisRoot(repoRoot);
  const current = readObject(sessionFile(roots.repoRoot, contextId))?.current_task;
  const ref = storedRef(current);
  const location = ref ? locate(roots, ref) : undefined;
  return location && lstatIfPresent(taskFile(location))?.isFile() ? location.relativePath : null;
}

function writeSession(file: string, context: Record<string, unknown> | null, current: string | null): void {
  if (!context && current === null) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  atomicJson(file, {
    current_run: null, ...context, current_task: current, last_seen_at: new Date().toISOString(),
  });
}

export function setSessionActiveTask(repoRoot: string, contextId: string, taskRef: string | null): void {
  const roots = requireTrellisRoot(repoRoot);
  // Accept the canonical persisted ref on round trips, while task lookup only accepts bare refs.
  const ref = storedRef(taskRef);
  if (taskRef !== null && ref === null) throw new Error(`Invalid task reference: ${JSON.stringify(taskRef)}`);
  const file = sessionFile(roots.repoRoot, contextId);
  withTaskLocks(roots, () => {
    const location = ref === null ? null : requireActive(roots, ref);
    writeSession(file, readObject(file), location?.relativePath ?? null);
  });
}

function statusFields(status: TaskStatus, previous: StoredTaskRecord): Pick<StoredTaskRecord, "status" | "updatedAt" | "completedAt"> {
  const now = new Date();
  return {
    status, updatedAt: now.toISOString(),
    completedAt: status === "completed" ? previous.completedAt ?? localDate(now) : null,
  };
}

export function updateTaskStatus(
  repoRoot: string, taskRef: string, status: TaskStatus, options: UpdateTaskStatusOptions = {},
): TaskSummary {
  if (!STATUSES.includes(status)) throw new Error(`Invalid task status: ${status}`);
  assertTaskRef(taskRef);
  const roots = requireTrellisRoot(repoRoot);
  const session = options.contextId === undefined ? undefined : sessionFile(roots.repoRoot, options.contextId);
  return withTaskLocks(roots, () => {
    const location = requireActive(roots, taskRef);
    const file = taskFile(location);
    const raw = fs.readFileSync(file, "utf8");
    const previous = readObject(file) ?? {};
    const oldTask = loadTask(location);
    if (!oldTask) throw new Error(`Task not found: ${taskRef}`);
    const fields = statusFields(status, oldTask.record);
    atomicJson(file, { ...previous, ...fields });
    const touchSession = session !== undefined &&
      (options.clearActive === true || options.setActive !== false);
    if (session && touchSession) {
      try {
        const context = readObject(session);
        writeSession(session, context, options.clearActive === true ? null : location.relativePath);
      } catch (error) {
        writeTextAtomic(file, raw);
        throw error;
      }
    }
    return recordSummary({ ...oldTask.record, ...fields }, location);
  });
}

export function startTask(
  repoRoot: string, taskRef: string, options: TaskLifecycleOptions = {},
): TaskSummary {
  assertTaskRef(taskRef);
  const roots = requireTrellisRoot(repoRoot);
  const session = options.contextId === undefined ? undefined : sessionFile(roots.repoRoot, options.contextId);
  return withTaskLocks(roots, () => {
    const location = requireActive(roots, taskRef);
    const oldTask = loadTask(location);
    if (!oldTask) throw new Error(`Task not found: ${taskRef}`);
    let summary = oldTask;
    let raw: string | null = null;
    if (oldTask.status === "planning") {
      const file = taskFile(location);
      raw = fs.readFileSync(file, "utf8");
      const previous = readObject(file) ?? {};
      const fields = statusFields("in_progress", oldTask.record);
      atomicJson(file, { ...previous, ...fields });
      summary = recordSummary({ ...oldTask.record, ...fields }, location);
    }
    if (session) {
      try {
        writeSession(session, readObject(session), location.relativePath);
      } catch (error) {
        if (raw !== null) writeTextAtomic(taskFile(location), raw);
        throw error;
      }
    }
    return summary;
  });
}

function detachTask(
  repoRoot: string, taskRef: string, options: TaskLifecycleOptions = {},
): TaskSummary {
  assertTaskRef(taskRef);
  const roots = requireTrellisRoot(repoRoot);
  const session = options.contextId === undefined ? undefined : sessionFile(roots.repoRoot, options.contextId);
  return withTaskLocks(roots, () => {
    const location = requireActive(roots, taskRef);
    const task = loadTask(location);
    if (!task) throw new Error(`Task not found: ${taskRef}`);
    if (session) {
      const context = readObject(session);
      if (context) {
        const ref = storedRef(context.current_task);
        if (ref !== null && findLocation([location], ref) !== undefined) {
          writeSession(session, context, null);
        }
      }
    }
    return task;
  });
}

/** Clear this session's pointer without changing task status (task.py finish). */
export function finishTask(
  repoRoot: string, taskRef: string, options: TaskLifecycleOptions = {},
): TaskSummary {
  return detachTask(repoRoot, taskRef, options);
}

/** Clear this session's pointer without changing task status. */
export function pauseTask(
  repoRoot: string, taskRef: string, options: TaskLifecycleOptions = {},
): TaskSummary {
  return detachTask(repoRoot, taskRef, options);
}

interface SessionToClear {
  file: string;
  raw: string;
  context: Record<string, unknown>;
}

function sessionsPointingTo(roots: TrellisRoot, location: Location): SessionToClear[] {
  const result: SessionToClear[] = [];
  for (const root of roots.mainWorktreeRoot ? [roots.repoRoot, roots.mainWorktreeRoot] : [roots.repoRoot]) {
    const sessions = managedPath(root, ".trellis", ".runtime", "sessions");
    const scope = root === roots.repoRoot ? roots : { repoRoot: root, mainWorktreeRoot: null, isLinkedWorktree: false };
    const locations = taskLocations(scope, false);
    for (const entry of directoryEntries(sessions)) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const file = managedPath(sessions, entry.name);
      let context: Record<string, unknown> | null;
      try {
        context = readObject(file);
      } catch {
        // A malformed or non-object session file must not block archiving.
        continue;
      }
      if (!context) continue;
      const ref = storedRef(context.current_task);
      const target = ref ? findLocation(locations, ref) : null;
      if (target?.root === location.root && target.dirName === location.dirName) {
        result.push({ file, raw: fs.readFileSync(file, "utf8"), context });
      }
    }
  }
  return result;
}

export function archiveTask(repoRoot: string, taskRef: string): TaskSummary {
  assertTaskRef(taskRef);
  const roots = requireTrellisRoot(repoRoot);
  return withTaskLocks(roots, () => {
    const location = requireActive(roots, taskRef);
    const task = loadTask(location);
    if (!task) throw new Error(`Task not found: ${taskRef}`);
    requireText(task.title, "title");
    requireText(task.description, "description");

    const relativePath = `.trellis/tasks/archive/${localDate().slice(0, 7)}/${location.dirName}`;
    const destination = managedPath(location.root, relativePath);
    if (lstatIfPresent(destination)) throw new Error(`Archive destination already exists: ${destination}`);
    const originalFile = taskFile(location);
    const raw = fs.readFileSync(originalFile, "utf8");
    const previous = readObject(originalFile) ?? {};
    const fields = statusFields("completed", task.record);
    const sessions = sessionsPointingTo(roots, location);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.renameSync(task.taskDir, destination);
    const cleared: SessionToClear[] = [];
    try {
      atomicJson(path.join(destination, "task.json"), { ...previous, ...fields });
      for (const session of sessions) {
        writeSession(session.file, session.context, null);
        cleared.push(session);
      }
    } catch (error) {
      fs.renameSync(destination, task.taskDir);
      writeTextAtomic(originalFile, raw);
      for (const session of cleared) writeTextAtomic(session.file, session.raw);
      throw error;
    }
    return recordSummary({ ...task.record, ...fields }, { ...location, relativePath, archived: true });
  });
}
