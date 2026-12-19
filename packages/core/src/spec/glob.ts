export const CASE_INSENSITIVE_FS = process.platform === "darwin" || process.platform === "win32";

/** Return a diagnostic for an invalid glob, or null when valid. */
export function validateSpecGlob(glob: string): string | null {
  if (!glob) return "empty glob";
  if (glob.startsWith("/")) return "absolute paths are not allowed (globs are repo-relative)";
  if (glob.split("/").includes("..")) return "'..' segments are not allowed";
  if (glob.includes("\\")) return "backslashes are not allowed (globs use POSIX '/' separators)";
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/u.test(glob)) return "contains control characters";
  return null;
}

export function expandTrailingSlash(glob: string): string {
  return glob.endsWith("/") ? `${glob}**` : glob;
}

export function globToRegExp(glob: string, caseInsensitive = CASE_INSENSITIVE_FS): RegExp {
  const segments = expandTrailingSlash(glob).split("/");
  const pattern = segments.map((segment, index) => {
    const last = index === segments.length - 1;
    if (segment === "**") return last ? "[^\\n]*" : "(?:[^/]+/)*";
    const piece = Array.from(segment.replace(/\*+/gu, "*"), char => {
      if (char === "*") return "[^/]*";
      if (char === "?") return "[^/]";
      // Python's case-insensitive regex also folds dotted and dotless I.
      if (caseInsensitive && /[iIİı]/u.test(char)) return "[iIİı]";
      return char.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    }).join("");
    return last ? piece : `${piece}/`;
  }).join("");
  // Python's $ also accepts the position directly before a final LF.
  return new RegExp(`^${pattern}(?=\\n?$)`, caseInsensitive ? "iu" : "u");
}
