import path from "node:path";
import chalk from "chalk";
import type { Command } from "commander";
import {
  resolveTrellisRoot,
  type TrellisRoot,
} from "@misaka10091/trellisx-core/task";
import { appendJournalEntry } from "@misaka10091/trellisx-core/workspace";

export interface JournalAddCommandOptions {
  title: string;
  summary: string;
  commits?: string;
  task?: string;
  developer?: string;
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
  const relative = path.relative(repoRoot, file);
  if (!relative) return ".";
  return relative.split(path.sep).join("/");
}

export function runJournalAdd(options: JournalAddCommandOptions): void {
  const root = requireRoot(options.cwd);
  const result = appendJournalEntry(root.repoRoot, {
    title: options.title,
    summary: options.summary,
    ...(options.commits === undefined ? {} : { commits: options.commits }),
    ...(options.task === undefined ? {} : { taskRef: options.task }),
    ...(options.developer === undefined
      ? {}
      : { developer: options.developer }),
  });
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.log(
    `Recorded session ${result.session} for ${result.developer} in ${displayPath(root.repoRoot, result.journalPath)}${result.rotated ? " (rotated)" : ""}`,
  );
  console.log(
    `Updated workspace index: ${displayPath(root.repoRoot, result.indexPath)}`,
  );
}

export function registerJournalCommand(program: Command): void {
  const journal = program
    .command("journal")
    .description("Record developer workspace journal entries");

  journal
    .command("add")
    .description("Append a workspace journal entry and update index.md")
    .requiredOption("--title <title>", "Journal entry title (required)")
    .requiredOption("--summary <summary>", "Journal entry summary (required)")
    .option("--commits <commits>", "Commit references to record")
    .option("--task <slug>", "Related task slug")
    .option(
      "--developer <name>",
      "Developer name (default: resolved developer identity)",
    )
    .option(
      "--cwd <dir>",
      "Directory to resolve the Trellis checkout from (default: current directory)",
    )
    .option("--json", "Output machine-readable JSON")
    .action((options: JournalAddCommandOptions) => {
      try {
        runJournalAdd(options);
      } catch (error) {
        fail(error);
      }
    });
}
