/**
 * Safe path resolution for the user-managed workflow library (`.trellis/workflows/`).
 *
 * Ensures that neither `.trellis/workflows` nor `<id>.md` is a symlink or
 * escapes the real `.trellis/` directory boundary, while still allowing the
 * top-level `.trellis/` directory itself to be a symlink to a shared store.
 */

import fs from "node:fs";
import path from "node:path";

import { DIR_NAMES } from "../constants/paths.js";

export const WORKFLOW_LIBRARY_ID_RE = /^[A-Za-z0-9_-]+$/u;

export class UnsafeWorkflowLibraryPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeWorkflowLibraryPathError";
  }
}

export interface SafeWorkflowLibraryTarget {
  workflowsDir: string;
  destPath: string;
}

function lstatOrNull(filePath: string): fs.Stats | null {
  try {
    return fs.lstatSync(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw err;
  }
}

function isWithinReal(baseReal: string, targetReal: string): boolean {
  const rel = path.relative(baseReal, targetReal);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Validate and resolve `.trellis/workflows/<id>.md` for safe creation/writing.
 *
 * Throws `UnsafeWorkflowLibraryPathError` if:
 * - `id` does not match `WORKFLOW_LIBRARY_ID_RE`
 * - `.trellis/workflows` exists and is a symlink, not a directory, or escapes
 *   `realpath(<cwd>/.trellis)`
 * - `.trellis/workflows/<id>.md` exists (including dangling symlinks) and is a
 *   symlink, not a regular file, or escapes `realpath(.trellis/workflows)`
 */
export function resolveSafeWorkflowLibraryTarget(
  cwd: string,
  id: string,
): SafeWorkflowLibraryTarget {
  if (!WORKFLOW_LIBRARY_ID_RE.test(id)) {
    throw new UnsafeWorkflowLibraryPathError(
      `Invalid workflow id "${id}". Library ids must match [A-Za-z0-9_-]+.`,
    );
  }

  const trellisDir = path.join(cwd, DIR_NAMES.WORKFLOW);
  let trellisReal: string;
  try {
    trellisReal = fs.realpathSync(trellisDir);
  } catch {
    throw new UnsafeWorkflowLibraryPathError(
      `Cannot resolve ${DIR_NAMES.WORKFLOW}/ directory safely.`,
    );
  }

  const workflowsDir = path.join(trellisDir, "workflows");
  const workflowsStat = lstatOrNull(workflowsDir);
  let workflowsReal = path.join(trellisReal, "workflows");

  if (workflowsStat !== null) {
    if (workflowsStat.isSymbolicLink()) {
      throw new UnsafeWorkflowLibraryPathError(
        `Refusing to write into symlinked ${DIR_NAMES.WORKFLOW}/workflows directory.`,
      );
    }
    if (!workflowsStat.isDirectory()) {
      throw new UnsafeWorkflowLibraryPathError(
        `Refusing to write into non-directory ${DIR_NAMES.WORKFLOW}/workflows path.`,
      );
    }
    workflowsReal = fs.realpathSync(workflowsDir);
    if (!isWithinReal(trellisReal, workflowsReal)) {
      throw new UnsafeWorkflowLibraryPathError(
        `Refusing to write outside ${DIR_NAMES.WORKFLOW}/ (workflows directory escapes boundary).`,
      );
    }
  }

  const destPath = path.join(workflowsDir, `${id}.md`);
  const destStat = lstatOrNull(destPath);
  if (destStat !== null) {
    if (destStat.isSymbolicLink()) {
      throw new UnsafeWorkflowLibraryPathError(
        `Refusing to write to symlinked workflow file ${DIR_NAMES.WORKFLOW}/workflows/${id}.md.`,
      );
    }
    if (!destStat.isFile()) {
      throw new UnsafeWorkflowLibraryPathError(
        `Refusing to write to non-file workflow path ${DIR_NAMES.WORKFLOW}/workflows/${id}.md.`,
      );
    }
    const destReal = fs.realpathSync(destPath);
    if (!isWithinReal(workflowsReal, destReal)) {
      throw new UnsafeWorkflowLibraryPathError(
        `Refusing to write outside ${DIR_NAMES.WORKFLOW}/workflows/ (${id}.md escapes boundary).`,
      );
    }
  }

  return { workflowsDir, destPath };
}
