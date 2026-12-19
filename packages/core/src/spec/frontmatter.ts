export const HEAD_MAX_BYTES = 16 * 1024;
const HEAD_MAX_LINES = 200;
const BLOCK_SCALARS = new Set(["|", ">", "|-", ">-", "|+", ">+"]);

export interface SpecFrontmatter {
  paths: string[] | null;
  name: string | null;
  description: string | null;
}

export class SpecFrontmatterError extends Error {
  override name = "SpecFrontmatterError";
}

// Python's str.strip and splitlines include a few characters beyond JS whitespace.
const whitespace = "[\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]";
const leading = new RegExp(`^${whitespace}+`, "u");
const trailing = new RegExp(`${whitespace}+$`, "u");
const space = new RegExp(whitespace, "u");

function strip(value: string): string {
  return value.replace(leading, "").replace(trailing, "");
}

function unquote(value: string): string {
  const first = value[0];
  return value.length >= 2 && first === value.at(-1) && (first === '"' || first === "'")
    ? value.slice(1, -1)
    : value;
}

function stripComment(value: string): string {
  let quote: string | null = null;
  for (let i = 0; i < value.length; i++) {
    const char = value[i];
    if (quote) {
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "#" && (i === 0 || space.test(value[i - 1]))) {
      return value.slice(0, i);
    }
  }
  return value;
}

function parseValue(value: string): string {
  return unquote(strip(stripComment(value)));
}

/** Parse the bounded, optional routing header at the start of a Markdown spec. */
export function parseSpecFrontmatter(content: string): SpecFrontmatter | null {
  // Only encode a bounded prefix. Each UTF-16 code unit takes at least one UTF-8 byte.
  const prefix = content.slice(0, HEAD_MAX_BYTES);
  const head = Buffer.from(prefix).subarray(0, HEAD_MAX_BYTES).toString("utf8");
  // eslint-disable-next-line no-control-regex
  const lines = head.split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/u, HEAD_MAX_LINES);
  if (lines[0]?.replace(/^\uFEFF+/u, "") !== "---") return null;

  const result: SpecFrontmatter = { paths: null, name: null, description: null };
  let sawKnownKey = false;
  let pendingPaths = false;
  let blockIndent: number | undefined;
  for (const line of lines.slice(1)) {
    const unindented = line.replace(leading, "");
    const indent = line.length - unindented.length;
    const stripped = unindented.replace(trailing, "");
    if (blockIndent !== undefined) {
      if (!stripped || indent > blockIndent) continue;
      blockIndent = undefined;
    }
    if (stripped === "---") return sawKnownKey ? result : null;
    if (!stripped || stripped.startsWith("#")) continue;
    if (stripped === "-" || stripped.startsWith("- ")) {
      if (pendingPaths) result.paths?.push(parseValue(strip(stripped.slice(1))));
      continue;
    }

    const match = /^([A-Za-z_][A-Za-z0-9_-]*):(.*)$/u.exec(stripped);
    if (!match) continue;
    const key = match[1];
    const raw = strip(match[2]);
    const isPaths = key === "paths";
    sawKnownKey ||= isPaths || key === "name" || key === "description";
    pendingPaths = false;
    if (BLOCK_SCALARS.has(raw)) {
      if (isPaths) throw new SpecFrontmatterError("'paths' must be a list of globs");
      blockIndent = indent;
      continue;
    }
    const value = parseValue(raw);
    if (isPaths) {
      if (value && !(value.startsWith("[") && value.endsWith("]"))) {
        throw new SpecFrontmatterError("'paths' must be a list of globs");
      }
      pendingPaths = !value;
      result.paths = value
        ? value.slice(1, -1).split(",").map(item => strip(unquote(strip(item)))).filter(Boolean)
        : [];
    } else if (value && (key === "name" || key === "description")) {
      result[key] = value;
    }
  }
  if (!sawKnownKey) return null;
  throw new SpecFrontmatterError(
    `frontmatter block never closed within the head bound (${HEAD_MAX_BYTES} bytes / ${HEAD_MAX_LINES} lines)`,
  );
}
