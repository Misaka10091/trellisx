import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { appendJournalEntry } from "../../src/workspace/index.js";

describe("appendJournalEntry", () => {
  let root: string;
  const input = { developer: "tester", title: "Journal | entry", summary: "Summary", commits: "abc123", taskRef: "test-task" };

  beforeEach(() => {
    root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "trellis-journal-")));
    fs.mkdirSync(path.join(root, ".trellis"));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("appends, rotates at the configured cap and preserves index notes and history", () => {
    fs.writeFileSync(path.join(root, ".trellis", "config.yaml"), "max_journal_lines: '60' # limit\n");
    const first = appendJournalEntry(root, input);
    const second = appendJournalEntry(root, { ...input, title: "Second" });
    expect(second).toMatchObject({ journalPath: first.journalPath, session: 2, rotated: false });
    expect(fs.readFileSync(first.journalPath, "utf8")).toContain("**Task**: test-task");
    fs.appendFileSync(first.indexPath, "\n## Notes\n\nKeep this.\n");
    const long = "detail\n".repeat(44);
    const third = appendJournalEntry(root, { ...input, title: "Third", summary: long });
    expect(third).toMatchObject({ session: 3, rotated: true });
    expect(path.basename(third.journalPath)).toBe("journal-2.md");
    expect(fs.readFileSync(third.journalPath, "utf8")).toContain("Continuation from `journal-1.md`");
    const index = fs.readFileSync(third.indexPath, "utf8");
    expect(index).toContain("**Total Sessions**: 3");
    expect(index).toContain("`journal-1.md`");
    expect(index).toContain("Archived");
    expect(index).toContain("Journal \\| entry | abc123");
    expect(index).toContain("## Notes\n\nKeep this.");
  });

  it("keeps the existing journal and index byte-identical when index replacement fails", () => {
    const first = appendJournalEntry(root, input);
    const beforeJournal = fs.readFileSync(first.journalPath, "utf8");
    const beforeIndex = fs.readFileSync(first.indexPath, "utf8");
    const rename = fs.renameSync;
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      expect(path.dirname(String(from))).toBe(path.dirname(String(to)));
      if (to === first.indexPath) throw new Error("simulated index failure");
      rename(from, to);
    });
    expect(() => appendJournalEntry(root, { ...input, title: "Second" })).toThrow(/simulated index failure/u);
    expect(fs.readFileSync(first.journalPath, "utf8")).toBe(beforeJournal);
    expect(fs.readFileSync(first.indexPath, "utf8")).toBe(beforeIndex);
    expect(fs.readdirSync(path.dirname(first.indexPath)).sort()).toEqual(["index.md", "journal-1.md"]);
  });

  it("refuses unsafe developer and task references before touching the workspace", () => {
    expect(() => appendJournalEntry(root, { ...input, developer: "../outside" })).toThrow(/invalid developer/iu);
    expect(() => appendJournalEntry(root, { ...input, taskRef: "../outside" })).toThrow(/invalid task reference/iu);
    expect(fs.existsSync(path.join(root, ".trellis", "workspace"))).toBe(false);
    fs.symlinkSync(root, path.join(root, ".trellis", "workspace"), "junction");
    expect(() => appendJournalEntry(root, input)).toThrow(/symbolic link/iu);
  });

  it("stamps journal entries with the local calendar date", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(2026, 0, 2, 0, 5, 0));
      const result = appendJournalEntry(root, input);
      const now = new Date();
      const expected = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      const journal = fs.readFileSync(result.journalPath, "utf8");
      expect(journal).toContain(`**Date**: ${expected}`);
      expect(journal).toContain(`> Started: ${expected}`);
    } finally {
      vi.useRealTimers();
    }
  });
});
