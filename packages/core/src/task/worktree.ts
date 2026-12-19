import fs from "node:fs";
import path from "node:path";

import { lstatIfPresent, managedPath, readOptionalText } from "../internal/project-fs.js";

export interface TrellisRoot {
  repoRoot: string;
  mainWorktreeRoot: string | null;
  isLinkedWorktree: boolean;
}

function samePath(a: string, b: string): boolean {
  return path.relative(a, b) === "";
}

function realpathIfPresent(file: string): string {
  if (!lstatIfPresent(file)) return file;
  try {
    return fs.realpathSync.native(file);
  } catch {
    return file;
  }
}

function linkedMainRoot(root: string): string | null {
  const marker = path.join(root, ".git");
  const gitdir = /^gitdir: (.+)$/u.exec(readOptionalText(marker)?.trimEnd() ?? "")?.[1];
  if (!gitdir || gitdir.includes("\0")) return null;
  const adminPath = path.resolve(root, gitdir);
  if (!lstatIfPresent(adminPath)?.isDirectory()) return null;
  const admin = fs.realpathSync.native(adminPath);
  const worktrees = path.dirname(admin);
  const git = path.dirname(worktrees);
  if (path.basename(worktrees) !== "worktrees" || path.basename(git) !== ".git") return null;
  // Verify both the shared Git directory and the reverse link before trusting
  // a .git pointer as authority to access a second checkout.
  const common = readOptionalText(path.join(admin, "commondir"))?.trimEnd();
  const backlink = readOptionalText(path.join(admin, "gitdir"))?.trimEnd();
  if (!common || common.includes("\0") || !backlink || backlink.includes("\0") ||
      !samePath(realpathIfPresent(path.resolve(admin, common)), git) ||
      !samePath(realpathIfPresent(path.resolve(admin, backlink)), marker) ||
      !lstatIfPresent(path.join(git, "HEAD"))?.isFile()) return null;
  return path.dirname(git);
}

/** Find the nearest Trellis checkout, including linked checkouts with no local .trellis yet. */
export function resolveTrellisRoot(startDir: string): TrellisRoot | null {
  let root = fs.realpathSync.native(startDir);
  for (;;) {
    const main = linkedMainRoot(root);
    if (lstatIfPresent(managedPath(root, ".trellis"))?.isDirectory() ||
        (main && lstatIfPresent(managedPath(main, ".trellis"))?.isDirectory())) {
      return { repoRoot: root, mainWorktreeRoot: main, isLinkedWorktree: main !== null };
    }
    const parent = path.dirname(root);
    if (parent === root) return null;
    root = parent;
  }
}

/** Operations taking a repoRoot never silently switch to an ancestor checkout. */
export function requireTrellisRoot(repoRoot: string): TrellisRoot {
  const root = fs.realpathSync.native(repoRoot);
  const result = resolveTrellisRoot(root);
  if (result?.repoRoot !== root) throw new Error(`Trellis checkout not found at ${repoRoot}`);
  return result;
}
