import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { writeFileAtomic } from "../../src/utils/atomic-write.js";

describe("writeFileAtomic", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-atomic-"));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("writes new content", () => {
    const f = path.join(dir, "a.json");
    writeFileAtomic(f, '{"x":1}');
    expect(fs.readFileSync(f, "utf-8")).toBe('{"x":1}');
  });

  it("overwrites and leaves no temp file behind", () => {
    const f = path.join(dir, "a.json");
    writeFileAtomic(f, "old");
    writeFileAtomic(f, "new");
    expect(fs.readFileSync(f, "utf-8")).toBe("new");
    expect(fs.readdirSync(dir)).toEqual(["a.json"]);
  });

  it("preserves the original file when the write fails", () => {
    const f = path.join(dir, "keep.json");
    writeFileAtomic(f, "original");
    const failDir = path.join(dir, "ro");
    fs.mkdirSync(failDir);
    const target = path.join(failDir, "x.json");
    writeFileAtomic(target, "first");

    const canProvokeChmodFailure =
      process.platform !== "win32" && process.getuid?.() !== 0;

    if (canProvokeChmodFailure) {
      fs.chmodSync(failDir, 0o500); // read+execute only, no write
      try {
        expect(() => writeFileAtomic(target, "second")).toThrow();
        // Original survives; no half-written temp left in the dir.
        expect(fs.readFileSync(target, "utf-8")).toBe("first");
        expect(fs.readdirSync(failDir)).toEqual(["x.json"]);
      } finally {
        fs.chmodSync(failDir, 0o700);
      }
      return;
    }

    // Windows ignores POSIX mode bits (and root bypasses them): occupy the
    // exact temp path with a directory so writeFileSync fails with EISDIR.
    const conflictTmp = path.join(
      failDir,
      `.${path.basename(target)}.${process.pid}.tmp`,
    );
    fs.mkdirSync(conflictTmp);
    try {
      expect(() => writeFileAtomic(target, "second")).toThrow(/EISDIR/);
      expect(fs.readFileSync(target, "utf-8")).toBe("first");
      expect(fs.statSync(conflictTmp).isDirectory()).toBe(true);
      expect(fs.readdirSync(failDir).sort()).toEqual(
        [path.basename(conflictTmp), "x.json"].sort(),
      );
    } finally {
      fs.rmSync(conflictTmp, { recursive: true, force: true });
    }
    expect(fs.readdirSync(failDir)).toEqual(["x.json"]);
  });

  it("cleans up the temp file when rename fails (target is a directory)", () => {
    const targetDir = path.join(dir, "existing-dir");
    fs.mkdirSync(targetDir);
    const keepFile = path.join(targetDir, "keep.txt");
    fs.writeFileSync(keepFile, "intact");

    expect(() => writeFileAtomic(targetDir, "replacement")).toThrow();
    expect(fs.statSync(targetDir).isDirectory()).toBe(true);
    expect(fs.readFileSync(keepFile, "utf-8")).toBe("intact");
    // Only the pre-existing directory survives; the temp file created by
    // writeFileSync must be removed by writeFileAtomic's catch handler.
    expect(fs.readdirSync(dir)).toEqual(["existing-dir"]);
  });
});
