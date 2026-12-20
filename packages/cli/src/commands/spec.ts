import path from "node:path";
import chalk from "chalk";
import type { Command } from "commander";
import {
  matchSpecsForFiles,
  normalizeSpecInputPath,
} from "@misaka10091/trellisx-core/spec";
import {
  resolveTrellisRoot,
  type TrellisRoot,
} from "@misaka10091/trellisx-core/task";

export interface SpecMatchCommandOptions {
  content?: boolean;
  maxChars?: string;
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

function parseMaxChars(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^[1-9]\d*$/u.test(raw)) {
    throw new Error(
      `--max-chars must be a positive integer, got ${JSON.stringify(raw)}`,
    );
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new Error(
      `--max-chars must be a positive integer, got ${JSON.stringify(raw)}`,
    );
  }
  return value;
}

export function runSpecMatch(
  files: string[],
  options: SpecMatchCommandOptions,
): void {
  const root = requireRoot(options.cwd);
  const maxChars = parseMaxChars(options.maxChars);
  for (const file of files) {
    if (normalizeSpecInputPath(root.repoRoot, file) === null) {
      throw new Error(
        `File path is invalid or escapes the repository: ${file}`,
      );
    }
  }

  const result = matchSpecsForFiles(root.repoRoot, files, {
    includeContent: options.content === true,
    ...(maxChars === undefined ? {} : { maxCharsPerSpec: maxChars }),
  });

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  for (const warning of result.warnings) {
    console.error(chalk.yellow(`warning: ${warning}`));
  }
  if (result.matches.length === 0) {
    console.log("No spec files match the given files.");
    return;
  }
  for (const match of result.matches) {
    const description = match.description ? ` — ${match.description}` : "";
    const truncated = match.truncated === true ? " (truncated)" : "";
    console.log(`${match.relPath}${description}${truncated}`);
    if (options.content === true && match.content !== undefined) {
      console.log("");
      console.log(match.content.replace(/(?:\r?\n)+$/u, ""));
      console.log("");
    }
  }
}

export function registerSpecCommand(program: Command): void {
  const spec = program
    .command("spec")
    .description("Path-scoped Trellis spec utilities");

  spec
    .command("match <files...>")
    .description(
      "Match .trellis/spec/**/*.md files against repo-relative file paths in specificity order",
    )
    .option("--content", "Include spec file content in the output")
    .option("--max-chars <n>", "Truncate each included spec body to n chars")
    .option(
      "--cwd <dir>",
      "Directory to resolve the Trellis checkout from (default: current directory)",
    )
    .option("--json", "Output machine-readable JSON")
    .action((files: string[], options: SpecMatchCommandOptions) => {
      try {
        runSpecMatch(files, options);
      } catch (error) {
        fail(error);
      }
    });
}
