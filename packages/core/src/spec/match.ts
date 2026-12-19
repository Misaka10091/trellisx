import fs from "node:fs";
import path from "node:path";

import { directoryEntries, isWithin, lstatIfPresent, managedPath } from "../internal/project-fs.js";
import { HEAD_MAX_BYTES, parseSpecFrontmatter } from "./frontmatter.js";
import { expandTrailingSlash, globToRegExp, validateSpecGlob } from "./glob.js";

export interface SpecMatchOptions {
  includeContent?: boolean;
  maxCharsPerSpec?: number;
  caseInsensitive?: boolean;
}

export interface SpecMatch {
  specPath: string;
  relPath: string;
  description: string | null;
  content?: string;
  truncated?: boolean;
}

export interface SpecMatchResult {
  matches: SpecMatch[];
  warnings: string[];
}

type Specificity = [number, number, number, number];

function specificity(glob: string): Specificity {
  const expanded = expandTrailingSlash(glob);
  const wildcards = expanded.match(/[*?]/gu)?.length ?? 0;
  const literalSegments = expanded.split("/").filter(segment => !/[*?]/u.test(segment)).length;
  return [Number(wildcards > 0), -literalSegments, wildcards, -(Array.from(expanded).length - wildcards)];
}

function compareScores(a: Specificity, b: Specificity): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3];
}

function comparePaths(a: string, b: string): number {
  const right = Array.from(b);
  let index = 0;
  for (const char of a) {
    const other = right[index++];
    if (other === undefined) return 1;
    if (char !== other) return (char.codePointAt(0) ?? 0) - (other.codePointAt(0) ?? 0);
  }
  return index - right.length;
}

// Walk before collapsing ".." so a symlink followed by ".." has realpath semantics.
// Existing ancestors are canonicalized even when the edited file does not exist.
function resolveInput(base: string, input: string, links = 0): string {
  if (links > 40) throw new Error("Too many symbolic links");
  const absoluteRoot = path.parse(input).root;
  const driveRelativeRoot = process.platform === "win32" && absoluteRoot === "/";
  let cursor = path.isAbsolute(input) ? (driveRelativeRoot ? path.parse(base).root : absoluteRoot) : base;
  for (const part of input.slice(absoluteRoot.length).split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      cursor = path.dirname(cursor);
      continue;
    }
    const next = path.join(cursor, part);
    const stat = lstatIfPresent(next);
    if (stat?.isSymbolicLink()) {
      cursor = resolveInput(cursor, fs.readlinkSync(next).replaceAll(path.sep, "/"), links + 1);
    } else {
      cursor = stat ? fs.realpathSync.native(next) : next;
    }
  }
  return cursor;
}

function normalizeInput(root: string, input: string): string | null {
  if (!input || input.includes("\0")) return null;
  if (process.platform !== "win32" && path.win32.isAbsolute(input) && !input.startsWith("/")) return null;
  if (/^[A-Za-z]:(?![\\/])/u.test(input)) return null;
  const normalized = input.replaceAll("\\", "/").replace(/^(?:\.\/)+/u, "");
  if (!normalized) return null;
  try {
    const file = resolveInput(root, normalized);
    if (!isWithin(root, file)) return null;
    return (path.relative(root, file).split(path.sep).join("/") || ".").normalize("NFC");
  } catch {
    return null;
  }
}

/** Normalize one repo-relative/absolute file path, or null when it escapes or is invalid. */
export function normalizeSpecInputPath(repoRoot: string, input: string): string | null {
  try {
    return normalizeInput(fs.realpathSync.native(repoRoot), input);
  } catch {
    return null;
  }
}

function* specFiles(directory: string, caseInsensitive: boolean): Generator<string> {
  for (const entry of directoryEntries(directory).sort((a, b) => comparePaths(a.name, b.name))) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      yield* specFiles(file, caseInsensitive);
    } else if ((caseInsensitive ? entry.name.toLowerCase() : entry.name).endsWith(".md")) {
      yield file;
    }
  }
}

function readHead(file: string): string {
  const handle = fs.openSync(file, "r");
  try {
    const buffer = Buffer.alloc(HEAD_MAX_BYTES);
    return buffer.toString("utf8", 0, fs.readSync(handle, buffer));
  } finally {
    fs.closeSync(handle);
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function quoteGlob(glob: string): string {
  const quote = glob.includes("'") && !glob.includes('"') ? '"' : "'";
  const escaped = Array.from(glob, char => {
    if (char === quote || char === "\\") return `\\${char}`;
    if (char === "\t") return "\\t";
    if (char === "\r") return "\\r";
    if (char === "\n") return "\\n";
    const code = char.charCodeAt(0);
    return code < 32 || code === 127 ? `\\x${code.toString(16).padStart(2, "0")}` : char;
  }).join("");
  return `${quote}${escaped}${quote}`;
}

/**
 * Match each input with Python's first-matching-rule semantics. A spec that
 * matches multiple inputs is returned once, ranked by its best per-input score.
 */
export function matchSpecsForFiles(
  repoRoot: string,
  filePaths: string[],
  options: SpecMatchOptions = {},
): SpecMatchResult {
  const ranked: { match: SpecMatch; score: Specificity }[] = [];
  const warnings: string[] = [];
  if (filePaths.length === 0) return { matches: [], warnings };
  try {
    const root = fs.realpathSync.native(repoRoot);
    const specDir = managedPath(root, ".trellis", "spec");
    const normalized = new Set(filePaths.map(file => normalizeInput(root, file)).filter(file => file !== null));
    if (normalized.size === 0) return { matches: [], warnings };
    for (const file of specFiles(specDir, process.platform === "win32")) {
      const relPath = path.relative(root, file).split(path.sep).join("/");
      let head: string;
      let real: string;
      try {
        real = fs.realpathSync.native(file);
        if (!isWithin(specDir, real) || !fs.statSync(real).isFile()) {
          warnings.push(`cannot read ${relPath}: expected a file inside the spec directory`);
          continue;
        }
        head = readHead(real);
      } catch (error) {
        warnings.push(`cannot read ${relPath}: ${describe(error)}`);
        continue;
      }
      let frontmatter;
      try {
        frontmatter = parseSpecFrontmatter(head);
      } catch (error) {
        warnings.push(`malformed frontmatter in ${relPath}: ${describe(error)}`);
        continue;
      }
      if (!frontmatter?.paths?.length) continue;

      const unmatched = new Set(normalized);
      let score: Specificity | undefined;
      for (const glob of frontmatter.paths) {
        const error = validateSpecGlob(glob);
        if (error) {
          warnings.push(`invalid glob ${quoteGlob(glob)} in ${relPath}: ${error}`);
          continue;
        }
        const regex = globToRegExp(glob, options.caseInsensitive);
        for (const input of unmatched) {
          if (!regex.test(input)) continue;
          unmatched.delete(input);
          const candidate = specificity(glob);
          if (!score || compareScores(candidate, score) < 0) score = candidate;
        }
        if (unmatched.size === 0) break;
      }
      if (!score) continue;

      const match: SpecMatch = { specPath: file, relPath, description: frontmatter.description };
      if (options.includeContent) {
        try {
          const content = fs.readFileSync(real, "utf8");
          const chars = Array.from(content);
          const limit = Math.max(0, options.maxCharsPerSpec ?? Infinity);
          match.truncated = chars.length > limit;
          match.content = match.truncated ? chars.slice(0, limit).join("") : content;
        } catch (error) {
          warnings.push(`cannot read content for ${relPath}: ${describe(error)}`);
        }
      }
      ranked.push({ match, score });
    }
  } catch (error) {
    warnings.push(`spec scan failed: ${describe(error)}`);
  }
  ranked.sort((a, b) => compareScores(a.score, b.score) || comparePaths(a.match.relPath, b.match.relPath));
  return { matches: ranked.map(entry => entry.match), warnings };
}
