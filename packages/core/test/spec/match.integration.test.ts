import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { matchSpecsForFiles } from "../../src/spec/index.js";

const scripts = fileURLToPath(new URL("../../../../.trellis/scripts/", import.meta.url));
const python = (process.platform === "win32" ? ["py", "python", "python3"] : ["python3", "python", "py"])
  .find(command => spawnSync(command, ["-c", "import sys; assert sys.version_info >= (3, 10)"], {
    stdio: "ignore", timeout: 5000,
  }).status === 0);

describe("matchSpecsForFiles", () => {
  let tmp: string;
  let root: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-spec-"));
    root = fs.realpathSync.native(path.join(os.tmpdir(), path.basename(tmp)));
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function spec(name: string, content: string): void {
    const file = path.join(root, ".trellis", "spec", `${name}.md`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }

  function fixtures(): void {
    spec("z-exact", "\uFEFF---\npaths: [src/Café.ts]\ndescription: 'accent # preserved'\n---\n😀 body");
    spec("a-broad-first", "---\npaths: [src/, src/Café.ts]\n---");
    spec("nested/b-narrow", "---\npaths: [../invalid, src/Caf?.ts]\n---");
    spec("c-narrow", "---\npaths:\n - /absolute\n - src/*.ts\n---");
    spec("d-invalid", "---\npaths: >\n  src/**\n---");
    spec("e-long-line", `---\npaths: [src/**]\n#${"é".repeat(9000)}\n---`);
    spec("f-long-head", `---\npaths: [src/**]\n${"\n".repeat(198)}---`);
    spec("g-prose", "---\nunknown: x\ntext without a closing rule");
    spec("h-tie", "---\npaths: [src/*.ts]\n---");
    spec("i-exact-other", "---\npaths: [other/x.ts]\n---");
    spec("j-two-rules", "---\npaths: [src/, other/x.ts]\n---");
  }

  it("ranks the first matching rule, deduplicates specs, and budgets content by character", () => {
    fixtures();
    const result = matchSpecsForFiles(root, ["./src\\Cafe\u0301.ts", path.join(root, "other/x.ts")], {
      includeContent: true, maxCharsPerSpec: 1, caseInsensitive: false,
    });
    expect(result.matches.map(match => path.basename(match.relPath))).toEqual([
      "z-exact.md", "i-exact-other.md", "j-two-rules.md", "b-narrow.md",
      "c-narrow.md", "h-tie.md", "a-broad-first.md",
    ]);
    expect(result.matches.find(match => match.relPath.endsWith("z-exact.md"))).toMatchObject({
      description: "accent # preserved", content: "\uFEFF", truncated: true,
    });
    expect(result.warnings).toHaveLength(5);
  });

  it("rejects files outside the repo, including nonexistent files reached through a junction", () => {
    spec("broad", "---\npaths: [**]\n---");
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-spec-outside-"));
    try {
      fs.symlinkSync(outside, path.join(root, "jump"), "junction");
      const inputs = ["../escape", path.join(outside, "new.ts"), "jump/new.ts", "jump/../new.ts"];
      expect(matchSpecsForFiles(root, inputs)).toEqual({ matches: [], warnings: [] });
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it.skipIf(!python)("matches Python results and diagnostics for default and explicit case modes", () => {
    fixtures();
    const program = [
      "import json, re, sys",
      "from pathlib import Path",
      "sys.path.insert(0, sys.argv[1])",
      "from common import spec_match",
      "if sys.argv[4] != 'default':",
      "    spec_match._GLOB_FLAGS = re.IGNORECASE if sys.argv[4] == 'true' else 0",
      "matches = spec_match.match_specs_for_file(Path(sys.argv[2]), sys.argv[3])",
      "print(json.dumps([[str(m.spec_path), m.rel_path, m.description] for m in matches]))",
    ].join("\n");
    for (const [file, mode] of [
      ["src/Cafe\u0301.ts", "default"], ["SRC/CAFÉ.TS", "default"],
      ["SRC/CAFÉ.TS", "true"], ["SRC/CAFÉ.TS", "false"],
    ]) {
      const result = spawnSync(python ?? "", ["-B", "-X", "utf8", "-c", program, scripts, root, file, mode], {
        encoding: "utf8", timeout: 10000,
      });
      expect(result.status, result.stderr).toBe(0);
      const ts = matchSpecsForFiles(root, [file], { caseInsensitive: mode === "default" ? undefined : mode === "true" });
      // Windows accepts either separator spelling for absolute paths.
      expect(ts.matches.map(match => [path.normalize(match.specPath), match.relPath, match.description]))
        .toEqual(JSON.parse(result.stdout));
      expect([...ts.warnings].sort()).toEqual(
        result.stderr.trim().split(/\r?\n/u).filter(Boolean).map(line => line.replace(/^\[WARN\] spec_match: /u, "")).sort(),
      );
    }
  });
});
