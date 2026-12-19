import fs from "node:fs";

import {
  assertSafeSegment, directoryEntries, managedPath, readOptionalText, withDirectoryLock, writeTextAtomic,
} from "../internal/project-fs.js";
import { requireTrellisRoot } from "../task/worktree.js";
import { getDeveloper } from "./developer.js";
import { readWorkspaceSetting } from "./workflow.js";

export interface JournalEntryInput {
  title: string;
  summary: string;
  commits?: string;
  taskRef?: string;
  developer?: string;
  maxLines?: number;
}

export interface JournalEntryResult {
  developer: string;
  journalPath: string;
  indexPath: string;
  session: number;
  rotated: boolean;
}

interface JournalFile {
  name: string;
  number: number;
  content: string;
}

function lineCount(content: string): number {
  return content ? content.split(/\r?\n/u).length - Number(content.endsWith("\n")) : 0;
}

function localDate(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function journals(directory: string): JournalFile[] {
  const files: JournalFile[] = [];
  for (const entry of directoryEntries(directory)) {
    const number = Number(/^journal-([1-9]\d*)\.md$/u.exec(entry.name)?.[1]);
    if (!Number.isSafeInteger(number)) continue;
    const content = readOptionalText(managedPath(directory, entry.name));
    if (content !== null) files.push({ name: entry.name, number, content });
  }
  return files.sort((a, b) => a.number - b.number);
}

function nextSession(index: string, files: JournalFile[]): number {
  let latest = Number(/Total Sessions[^\d\r\n]*(\d+)/u.exec(index)?.[1] ?? 0);
  for (const file of files) {
    for (const match of file.content.matchAll(/^## Session (\d+):/gmu)) {
      latest = Math.max(latest, Number(match[1]));
    }
  }
  if (!Number.isSafeInteger(latest + 1)) throw new Error("Invalid journal session number");
  return latest + 1;
}

function replaceSection(index: string, marker: string, heading: string, body: (old: string) => string): string {
  const start = `<!-- @@@auto:${marker} -->`;
  const end = `<!-- @@@/auto:${marker} -->`;
  const from = index.indexOf(start);
  const to = index.indexOf(end, Math.max(0, from + start.length));
  if (from < 0 && to < 0) return `${index.trimEnd()}\n\n## ${heading}\n\n${start}\n${body("")}\n${end}\n`;
  if (from < 0 || to < 0) throw new Error(`Incomplete workspace index section: ${marker}`);
  return `${index.slice(0, from + start.length)}\n${body(index.slice(from + start.length, to))}\n${index.slice(to)}`;
}

function cell(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("|", "\\|").replace(/\s*\r?\n\s*/gu, " ");
}

function updateIndex(
  index: string, files: JournalFile[], active: JournalFile, session: number, today: string, input: JournalEntryInput,
): string {
  const status = [
    `- **Active File**: \`${active.name}\``,
    `- **Total Sessions**: ${session}`,
    `- **Last Active**: ${today}`,
  ].join("\n");
  const withStatus = replaceSection(index, "current-status", "Current Status", () => status);
  const withDocs = replaceSection(withStatus, "active-documents", "Active Documents", () => [
    "| File | Lines | Status |",
    "|------|-------|--------|",
    ...files.map(file => `| \`${file.name}\` | ~${lineCount(file.content)} | ${file.name === active.name ? "Active" : "Archived"} |`),
  ].join("\n"));
  return replaceSection(withDocs, "session-history", "Session History", previous => {
    const lines = previous.trim().split(/\r?\n/u);
    const divider = lines.findIndex(line => /^\|[-| ]+\|$/u.test(line));
    const prefix = divider < 0
      ? ["| # | Date | Title | Commits | Branch |", "|---|------|-------|---------|--------|"]
      : lines.slice(0, divider + 1);
    const header = prefix.at(-2) ?? "";
    const branchCells = header.includes("Base Branch") ? " `-` | `-` |" : header.includes("Branch") ? " `-` |" : "";
    const commits = input.commits?.trim();
    const row = `| ${session} | ${today} | ${cell(input.title)} | ${commits ? cell(commits) : "-"} |${branchCells}`;
    return [...prefix, row, ...(divider < 0 ? lines.filter(Boolean) : lines.slice(divider + 1))].join("\n");
  });
}

export function appendJournalEntry(repoRoot: string, input: JournalEntryInput): JournalEntryResult {
  const root = requireTrellisRoot(repoRoot).repoRoot;
  const developer = input.developer ?? getDeveloper(root);
  if (!developer) throw new Error("Journal developer is required");
  assertSafeSegment(developer, "developer name");
  if (input.taskRef !== undefined && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(input.taskRef)) {
    throw new Error(`Invalid task reference: ${JSON.stringify(input.taskRef)}`);
  }
  const title = input.title.trim().replace(/\s*\r?\n\s*/gu, " ");
  const summary = input.summary.trim();
  if (!title || !summary) throw new Error("Journal title and summary are required");
  const configured = Number(readWorkspaceSetting(root, "max_journal_lines"));
  const maxLines = input.maxLines ?? (Number.isSafeInteger(configured) && configured > 0 ? configured : 2000);
  if (!Number.isSafeInteger(maxLines) || maxLines < 1) throw new Error("maxLines must be a positive integer");

  const directory = managedPath(root, ".trellis", "workspace", developer);
  const lockRoot = managedPath(root, ".trellis", ".runtime", "locks");
  return withDirectoryLock(lockRoot, "workspace", () => {
    fs.mkdirSync(directory, { recursive: true });
    const indexPath = managedPath(directory, "index.md");
    const files = journals(directory);
    const previousIndex = readOptionalText(indexPath) ?? `# Workspace Index - ${developer}\n`;
    const session = nextSession(previousIndex, files);
    const today = localDate();
    const entry = [
      `## Session ${session}: ${title}`, "", `**Date**: ${today}`,
      `**Task**: ${input.taskRef ?? title}`, "", "### Summary", "", summary,
      ...(input.commits?.trim() ? ["", "### Git Commits", "", input.commits.trim()] : []),
    ].join("\n") + "\n";
    const latest = files.at(-1);
    const rotated = latest !== undefined && lineCount(latest.content) + lineCount(entry) + 2 > maxLines;
    const overwrite = latest !== undefined && !rotated;
    const number = overwrite ? latest.number : (latest?.number ?? 0) + 1;
    const name = `journal-${number}.md`;
    const journalPath = managedPath(directory, name);
    const header = overwrite ? latest.content : [
      `# Journal - ${developer} (Part ${number})`,
      ...(latest ? ["", `> Continuation from \`${latest.name}\``] : []),
      `> Started: ${today}`, "", "---",
    ].join("\n");
    const old = overwrite ? fs.readFileSync(journalPath, "utf8") : null;
    const content = `${header.replace(/(?:\r?\n)+$/u, "")}\n\n${entry}`;
    const active = { name, number, content };
    const nextFiles = [...files.filter(file => file.name !== name), active];
    const index = updateIndex(previousIndex, nextFiles, active, session, today, { ...input, title });
    writeTextAtomic(journalPath, content);
    try {
      writeTextAtomic(indexPath, index);
    } catch (error) {
      if (old === null) fs.unlinkSync(journalPath);
      else writeTextAtomic(journalPath, old);
      throw error;
    }
    return { developer, journalPath, indexPath, session, rotated };
  });
}
