/**
 * Integration tests for `trellis workflow` and the init/update hash boundary
 * for non-native workflow selection.
 *
 * Coverage:
 * - `trellis workflow --template native`: writes bundled content, keeps hash.
 * - `trellis workflow --template tdd`: writes marketplace content, removes hash.
 * - `trellis init --workflow tdd`: marketplace content is written, hash removed.
 * - `trellis update` after switch to tdd does NOT silently restore native.
 * - Non-interactive modified workflow.md fails without --force / --create-new.
 * - `--create-new` writes `.new` and leaves workflow.md + hash untouched.
 * - `--save <id>`: writes the per-task library file (.trellis/workflows/<id>.md)
 *   without touching workflow.md or the hash file; --force overwrite gate;
 *   marker warnings on stderr; `--list` Library section; `trellis update`
 *   leaves library files intact.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import inquirer from "inquirer";

vi.mock("figlet", () => ({
  default: { textSync: vi.fn(() => "TRELLIS") },
}));

vi.mock("inquirer", () => ({
  default: { prompt: vi.fn().mockResolvedValue({ proceed: true }) },
}));

vi.mock("node:child_process", () => ({
  execSync: vi.fn().mockImplementation((cmd: string) => {
    const py = process.platform === "win32" ? "python" : "python3";
    return cmd === `${py} --version` ? "Python 3.11.12" : "";
  }),
}));

import { init } from "../../src/commands/init.js";
import { update } from "../../src/commands/update.js";
import {
  runCreateWorkflowCommand,
  runWorkflowCommand,
  WorkflowCommandError,
} from "../../src/commands/workflow.js";
import { PATHS } from "../../src/constants/paths.js";
import { loadHashes, saveHashes } from "../../src/utils/template-hash.js";
import { kettuWorkflowMdTemplate, workflowMdTemplate } from "../../src/templates/trellis/index.js";
import { replacePythonCommandLiterals } from "../../src/configurators/shared.js";
import { listWorkflowTemplates } from "../../src/utils/workflow-resolver.js";

// eslint-disable-next-line @typescript-eslint/no-empty-function
const noop = () => {};

/** TDD content stub returned by the marketplace fetch mock. */
const TDD_CONTENT = [
  "# TDD Workflow",
  "",
  "## Phase Index",
  "Phase 2.1 red → green → refactor.",
  "",
  "[workflow-state:in_progress]",
  "tdd in-progress breadcrumb",
  "[/workflow-state:in_progress]",
  "",
].join("\n");

function stubMarketplaceFetch(): void {
  const index = {
    version: 1,
    templates: [
      {
        id: "tdd",
        type: "workflow",
        name: "TDD Workflow",
        description: "red/green/refactor",
        path: "workflows/tdd/workflow.md",
      },
    ],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith("/index.json")) {
        return new Response(JSON.stringify(index), { status: 200 });
      }
      if (url.endsWith("workflows/tdd/workflow.md")) {
        return new Response(TDD_CONTENT, { status: 200 });
      }
      return new Response("", { status: 404 });
    }),
  );
}

describe("trellis workflow integration", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-workflow-int-"));
    vi.spyOn(process, "cwd").mockReturnValue(tmpDir);
    vi.spyOn(console, "log").mockImplementation(noop);
    vi.spyOn(console, "error").mockImplementation(noop);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("lists bundled kettu even when the workflow marketplace is offline", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline fixture")));
    fs.mkdirSync(path.join(tmpDir, ".trellis"));
    const listing = await listWorkflowTemplates();
    expect(listing.templates.map(({ id, source, path }) => [id, source, path])).toEqual([
      ["native", "bundled", "bundled:trellis/workflow.md"],
      ["kettu", "bundled", "bundled:trellis/workflows/kettu.md"],
    ]);
    await runWorkflowCommand({ list: true });
    const output = vi.mocked(console.log).mock.calls.flat().join("\n");
    expect(output).toContain("kettu");
  });

  it("initializes and switches to bundled kettu without fetching or tracking its active file", async () => {
    const fetch = vi.fn().mockRejectedValue(new Error("offline fixture"));
    vi.stubGlobal("fetch", fetch);
    await init({ yes: true, workflow: "kettu" } as Record<string, unknown>);
    const active = path.join(tmpDir, PATHS.WORKFLOW_GUIDE_FILE);
    const expected = replacePythonCommandLiterals(kettuWorkflowMdTemplate);
    expect(fs.readFileSync(active, "utf-8")).toBe(expected);
    expect(loadHashes(tmpDir)[PATHS.WORKFLOW_GUIDE_FILE]).toBeUndefined();
    expect(
      fs.existsSync(path.join(tmpDir, ".trellis", "workflows", "kettu.md")),
    ).toBe(false);
    await runWorkflowCommand({ template: "native", force: true });
    expect(loadHashes(tmpDir)[PATHS.WORKFLOW_GUIDE_FILE]).toBeTruthy();
    await runWorkflowCommand({ template: "kettu" });
    expect(fs.readFileSync(active, "utf-8")).toBe(expected);
    expect(loadHashes(tmpDir)[PATHS.WORKFLOW_GUIDE_FILE]).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("seeds bundled kettu on default init without hashing or overwriting existing user content", async () => {
    const fetch = vi.fn().mockRejectedValue(new Error("offline fixture"));
    vi.stubGlobal("fetch", fetch);
    await init({ yes: true });
    const hashes = loadHashes(tmpDir);
    const saved = path.join(tmpDir, ".trellis", "workflows", "kettu.md");
    expect(fs.existsSync(saved)).toBe(true);
    expect(fs.readFileSync(saved, "utf-8")).toBe(
      replacePythonCommandLiterals(kettuWorkflowMdTemplate),
    );
    expect(hashes[PATHS.WORKFLOW_GUIDE_FILE]).toBeTruthy();
    expect(hashes[".trellis/workflows/kettu.md"]).toBeUndefined();
    expect(
      Object.keys(hashes).some((entry) => entry.includes(".trellis/workflows/")),
    ).toBe(false);
    expect(
      fs.readFileSync(path.join(tmpDir, PATHS.WORKFLOW_GUIDE_FILE), "utf-8"),
    ).toBe(replacePythonCommandLiterals(workflowMdTemplate));

    // Existing library file is preserved on re-init even with --force.
    fs.writeFileSync(saved, "# custom user kettu workflow\n", "utf-8");
    await init({ yes: true, force: true });
    expect(fs.readFileSync(saved, "utf-8")).toBe("# custom user kettu workflow\n");
    expect(loadHashes(tmpDir)[".trellis/workflows/kettu.md"]).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("saves bundled kettu with complete parser markers and leaves the active file and hash intact", async () => {
    const fetch = vi.fn().mockRejectedValue(new Error("offline fixture"));
    vi.stubGlobal("fetch", fetch);
    await init({ yes: true });
    const hashes = loadHashes(tmpDir);
    const warning = vi.spyOn(console, "warn").mockImplementation(noop);
    await expect(runWorkflowCommand({ save: "kettu" })).rejects.toThrow(
      /already exists.*--force/,
    );
    await runWorkflowCommand({ save: "kettu", force: true });
    const saved = path.join(tmpDir, ".trellis", "workflows", "kettu.md");
    expect(fs.readFileSync(saved, "utf-8")).toBe(replacePythonCommandLiterals(kettuWorkflowMdTemplate));
    expect(loadHashes(tmpDir)).toEqual(hashes);
    expect(fs.readFileSync(path.join(tmpDir, PATHS.WORKFLOW_GUIDE_FILE), "utf-8"))
      .toBe(replacePythonCommandLiterals(workflowMdTemplate));
    expect(warning).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();

    const { spawnSync } = await vi.importActual<typeof import("node:child_process")>("node:child_process");
    const candidates = process.platform === "win32" ? ["py", "python"] : ["python3", "python"];
    const python = candidates.find((command) => spawnSync(command, ["--version"], { stdio: "ignore" }).status === 0);
    if (!python) return;
    const probe = [
      "import sys",
      "from pathlib import Path",
      "root = Path.cwd()",
      "sys.path.insert(0, str(root / '.trellis/scripts'))",
      "from common.workflow_selection import workflow_md_for_task",
      "file = workflow_md_for_task(root, root / '.trellis/tasks/01-01-pinned')",
      "print(file.relative_to(root).as_posix())",
      "print(file.read_text(encoding='utf-8').splitlines()[0])",
    ].join("\n");
    const task = path.join(tmpDir, ".trellis", "tasks", "01-01-pinned");
    fs.mkdirSync(task, { recursive: true });
    fs.writeFileSync(path.join(task, "task.json"), '{"workflow":"kettu"}');
    const run = spawnSync(python, ["-B", "-X", "utf8", "-c", probe], { cwd: tmpDir, encoding: "utf-8" });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout.trim().split(/\r?\n/)).toEqual([
      ".trellis/workflows/kettu.md",
      "# Trellis Workflow for Kettu",
    ]);
  });

  it("init --workflow native keeps workflow.md hash-tracked", async () => {
    stubMarketplaceFetch();
    await init({ yes: true });

    const wfPath = path.join(tmpDir, PATHS.WORKFLOW_GUIDE_FILE);
    expect(fs.existsSync(wfPath)).toBe(true);
    expect(fs.readFileSync(wfPath, "utf-8")).toBe(
      replacePythonCommandLiterals(workflowMdTemplate),
    );
    const hashes = loadHashes(tmpDir);
    expect(hashes[PATHS.WORKFLOW_GUIDE_FILE]).toBeTruthy();
  });

  it("init --workflow tdd writes marketplace content and removes the hash entry", async () => {
    stubMarketplaceFetch();
    await init({ yes: true, workflow: "tdd" } as Record<string, unknown>);

    const wfPath = path.join(tmpDir, PATHS.WORKFLOW_GUIDE_FILE);
    const written = fs.readFileSync(wfPath, "utf-8");
    expect(written).toBe(replacePythonCommandLiterals(TDD_CONTENT));

    const hashes = loadHashes(tmpDir);
    expect(hashes[PATHS.WORKFLOW_GUIDE_FILE]).toBeUndefined();
  });

  it("init --workflow-source resolves custom workflow marketplace content", async () => {
    const index = {
      version: 1,
      templates: [
        {
          id: "custom",
          type: "workflow",
          name: "Custom Workflow",
          path: "workflows/custom/workflow.md",
        },
      ],
    };
    const customContent =
      "# Custom Workflow\n\n## Phase Index\nCustom phase.\n";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        if (url.endsWith("/index.json")) {
          return new Response(JSON.stringify(index), { status: 200 });
        }
        if (url.endsWith("workflows/custom/workflow.md")) {
          return new Response(customContent, { status: 200 });
        }
        return new Response("", { status: 404 });
      }),
    );

    await init({
      yes: true,
      workflow: "custom",
      workflowSource: "gh:example/workflows",
    } as Record<string, unknown>);

    const wfPath = path.join(tmpDir, PATHS.WORKFLOW_GUIDE_FILE);
    expect(fs.readFileSync(wfPath, "utf-8")).toBe(
      replacePythonCommandLiterals(customContent),
    );
    expect(loadHashes(tmpDir)[PATHS.WORKFLOW_GUIDE_FILE]).toBeUndefined();
  });

  it("init --workflow missing-id rejects instead of exiting successfully", async () => {
    stubMarketplaceFetch();

    await expect(
      init({ yes: true, workflow: "missing-id" } as Record<string, unknown>),
    ).rejects.toThrow(/workflow template/i);
  });

  it("trellis workflow --template native refreshes hash after switching from tdd", async () => {
    stubMarketplaceFetch();
    await init({ yes: true, workflow: "tdd" } as Record<string, unknown>);
    expect(loadHashes(tmpDir)[PATHS.WORKFLOW_GUIDE_FILE]).toBeUndefined();

    // Switching FROM a non-native workflow requires --force because the file
    // has no stored hash → the resolver conservatively flags it as "modified",
    // and non-interactive mode must not silently overwrite user content.
    await runWorkflowCommand({ template: "native", force: true });

    const wfPath = path.join(tmpDir, PATHS.WORKFLOW_GUIDE_FILE);
    expect(fs.readFileSync(wfPath, "utf-8")).toBe(
      replacePythonCommandLiterals(workflowMdTemplate),
    );
    // Switching back to native re-tracks the hash so update() can manage it.
    expect(loadHashes(tmpDir)[PATHS.WORKFLOW_GUIDE_FILE]).toBeTruthy();
  });

  it("trellis workflow --template tdd writes marketplace content and removes the hash", async () => {
    stubMarketplaceFetch();
    await init({ yes: true });
    expect(loadHashes(tmpDir)[PATHS.WORKFLOW_GUIDE_FILE]).toBeTruthy();

    await runWorkflowCommand({ template: "tdd" });

    const wfPath = path.join(tmpDir, PATHS.WORKFLOW_GUIDE_FILE);
    expect(fs.readFileSync(wfPath, "utf-8")).toBe(
      replacePythonCommandLiterals(TDD_CONTENT),
    );
    expect(loadHashes(tmpDir)[PATHS.WORKFLOW_GUIDE_FILE]).toBeUndefined();
  });

  it("workflow create generates a complete native scaffold without changing defaults", async () => {
    stubMarketplaceFetch();
    await init({ yes: true, user: "alice" });

    const configPath = path.join(tmpDir, ".trellis", "config.yaml");
    const developerPath = path.join(tmpDir, ".trellis", ".developer");
    fs.writeFileSync(developerPath, "name=alice\n", "utf-8");
    const configBefore = fs.readFileSync(configPath, "utf-8");
    const developerBefore = fs.readFileSync(developerPath, "utf-8");
    const workflowBefore = fs.readFileSync(
      path.join(tmpDir, PATHS.WORKFLOW_GUIDE_FILE),
      "utf-8",
    );

    await runCreateWorkflowCommand("review-first", { skipDefaults: true });

    expect(
      fs.readFileSync(
        path.join(tmpDir, ".trellis", "workflows", "review-first.md"),
        "utf-8",
      ),
    ).toBe(replacePythonCommandLiterals(workflowMdTemplate));
    expect(fs.readFileSync(configPath, "utf-8")).toBe(configBefore);
    expect(fs.readFileSync(developerPath, "utf-8")).toBe(developerBefore);
    expect(
      fs.readFileSync(path.join(tmpDir, PATHS.WORKFLOW_GUIDE_FILE), "utf-8"),
    ).toBe(workflowBefore);
  });

  it("workflow create prompts for project then personal defaults and writes both", async () => {
    stubMarketplaceFetch();
    await init({ yes: true, user: "alice" });
    const configPath = path.join(tmpDir, ".trellis", "config.yaml");
    fs.writeFileSync(
      configPath,
      fs
        .readFileSync(configPath, "utf-8")
        .replace(
          "# default_workflow: native",
          "default_workflow: old-workflow",
        ),
      "utf-8",
    );
    const developerPath = path.join(tmpDir, ".trellis", ".developer");
    fs.writeFileSync(
      developerPath,
      "name=alice\nworkflow=old-workflow\n",
      "utf-8",
    );
    vi.mocked(inquirer.prompt).mockClear();
    vi.mocked(inquirer.prompt)
      .mockResolvedValueOnce({ projectDefault: true })
      .mockResolvedValueOnce({ personalDefault: true });

    const originalIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", {
      configurable: true,
      value: true,
    });

    try {
      await runCreateWorkflowCommand("review-first");
    } finally {
      Object.defineProperty(process.stdin, "isTTY", {
        configurable: true,
        value: originalIsTTY,
      });
    }

    expect(vi.mocked(inquirer.prompt)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(inquirer.prompt).mock.calls[0]?.[0]).toEqual([
      expect.objectContaining({
        name: "projectDefault",
        type: "confirm",
      }),
    ]);
    expect(vi.mocked(inquirer.prompt).mock.calls[1]?.[0]).toEqual([
      expect.objectContaining({
        name: "personalDefault",
        type: "confirm",
      }),
    ]);
    const config = fs.readFileSync(configPath, "utf-8");
    expect(config).toContain("default_workflow: review-first");
    expect(config).not.toContain("old-workflow");
    expect(config.match(/^default_workflow\s*:/gm)).toHaveLength(1);

    const developer = fs.readFileSync(developerPath, "utf-8");
    expect(developer).toContain("name=alice");
    expect(developer).toContain("workflow=review-first");
    expect(developer).not.toContain("old-workflow");
    expect(developer.match(/^workflow=/gm)).toHaveLength(1);
  });

  it("workflow create rejects unsafe ids and preserves an existing variant", async () => {
    stubMarketplaceFetch();
    await init({ yes: true });

    await expect(
      runCreateWorkflowCommand("../outside", { skipDefaults: true }),
    ).rejects.toThrow(/Invalid workflow id/);
    expect(fs.existsSync(path.join(tmpDir, "outside.md"))).toBe(false);

    const variantPath = path.join(
      tmpDir,
      ".trellis",
      "workflows",
      "review-first.md",
    );
    fs.mkdirSync(path.dirname(variantPath), { recursive: true });
    fs.writeFileSync(variantPath, "# local workflow", "utf-8");

    await expect(
      runCreateWorkflowCommand("review-first", { skipDefaults: true }),
    ).rejects.toThrow(/already exists/);
    expect(fs.readFileSync(variantPath, "utf-8")).toBe("# local workflow");
  });

  it("non-interactive run with a locally-modified workflow.md fails without --force", async () => {
    stubMarketplaceFetch();
    await init({ yes: true });

    const wfPath = path.join(tmpDir, PATHS.WORKFLOW_GUIDE_FILE);
    fs.writeFileSync(wfPath, "# My custom edits", "utf-8");

    // Simulate non-interactive shell.
    const originalIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", {
      configurable: true,
      value: false,
    });

    try {
      await expect(runWorkflowCommand({ template: "tdd" })).rejects.toThrow(
        WorkflowCommandError,
      );

      // File must remain untouched, and hash must not have been re-stamped.
      expect(fs.readFileSync(wfPath, "utf-8")).toBe("# My custom edits");
    } finally {
      Object.defineProperty(process.stdin, "isTTY", {
        configurable: true,
        value: originalIsTTY,
      });
    }
  });

  it("explicit --template run with a locally-modified workflow.md fails even when stdin is a TTY", async () => {
    stubMarketplaceFetch();
    await init({ yes: true });

    const wfPath = path.join(tmpDir, PATHS.WORKFLOW_GUIDE_FILE);
    fs.writeFileSync(wfPath, "# My custom edits", "utf-8");

    const originalIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", {
      configurable: true,
      value: true,
    });

    try {
      await expect(runWorkflowCommand({ template: "tdd" })).rejects.toThrow(
        WorkflowCommandError,
      );
      expect(fs.readFileSync(wfPath, "utf-8")).toBe("# My custom edits");
    } finally {
      Object.defineProperty(process.stdin, "isTTY", {
        configurable: true,
        value: originalIsTTY,
      });
    }
  });

  it("--create-new writes .new file and never touches workflow.md or hash", async () => {
    stubMarketplaceFetch();
    await init({ yes: true });

    const wfPath = path.join(tmpDir, PATHS.WORKFLOW_GUIDE_FILE);
    const originalContent = fs.readFileSync(wfPath, "utf-8");
    const originalHash = loadHashes(tmpDir)[PATHS.WORKFLOW_GUIDE_FILE];

    await runWorkflowCommand({ template: "tdd", createNew: true });

    const newPath = `${wfPath}.new`;
    expect(fs.existsSync(newPath)).toBe(true);
    expect(fs.readFileSync(newPath, "utf-8")).toBe(
      replacePythonCommandLiterals(TDD_CONTENT),
    );
    // Active workflow file and hash must both be untouched.
    expect(fs.readFileSync(wfPath, "utf-8")).toBe(originalContent);
    expect(loadHashes(tmpDir)[PATHS.WORKFLOW_GUIDE_FILE]).toBe(originalHash);
  });

  /**
   * Capture process.stderr.write output (marker warnings) without printing.
   * Restored by `vi.restoreAllMocks()` in afterEach.
   */
  function captureStderr(): { text: () => string } {
    const chunks: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation(
      (chunk: unknown): boolean => {
        chunks.push(String(chunk));
        return true;
      },
    );
    return { text: () => chunks.join("") };
  }

  it("--save tdd writes the library file; workflow.md and .template-hashes.json stay byte-unchanged", async () => {
    stubMarketplaceFetch();
    await init({ yes: true });

    const wfPath = path.join(tmpDir, PATHS.WORKFLOW_GUIDE_FILE);
    const hashesPath = path.join(tmpDir, ".trellis", ".template-hashes.json");
    const wfBefore = fs.readFileSync(wfPath, "utf-8");
    const hashesBefore = fs.readFileSync(hashesPath, "utf-8");

    captureStderr();
    await runWorkflowCommand({ save: "tdd" });

    const libPath = path.join(tmpDir, ".trellis", "workflows", "tdd.md");
    expect(fs.readFileSync(libPath, "utf-8")).toBe(
      replacePythonCommandLiterals(TDD_CONTENT),
    );
    expect(fs.readFileSync(wfPath, "utf-8")).toBe(wfBefore);
    expect(fs.readFileSync(hashesPath, "utf-8")).toBe(hashesBefore);
  });

  it("--save on an existing library file errors without --force and overwrites with it", async () => {
    stubMarketplaceFetch();
    await init({ yes: true });

    const libPath = path.join(tmpDir, ".trellis", "workflows", "tdd.md");
    fs.mkdirSync(path.dirname(libPath), { recursive: true });
    fs.writeFileSync(libPath, "# my locally-tuned tdd variant", "utf-8");

    captureStderr();
    await expect(runWorkflowCommand({ save: "tdd" })).rejects.toThrow(
      /already exists.*--force/,
    );
    expect(fs.readFileSync(libPath, "utf-8")).toBe(
      "# my locally-tuned tdd variant",
    );

    await runWorkflowCommand({ save: "tdd", force: true });
    expect(fs.readFileSync(libPath, "utf-8")).toBe(
      replacePythonCommandLiterals(TDD_CONTENT),
    );
  });

  it("--save warns on stderr for a variant missing workflow-state blocks but still writes the file", async () => {
    stubMarketplaceFetch();
    await init({ yes: true });

    // TDD_CONTENT carries only [workflow-state:in_progress] and no #### X.Y
    // heading — the other five statuses must be reported as missing.
    const stderr = captureStderr();
    await runWorkflowCommand({ save: "tdd" });

    const text = stderr.text();
    expect(text).toContain("missing runtime parser markers");
    expect(text).toContain("missing [workflow-state:*] blocks");
    expect(text).toContain("no_task");
    expect(text).toContain("completed");
    expect(text).toContain('no "#### X.Y" step heading');
    // Warn, never block: the file is written regardless.
    expect(
      fs.existsSync(path.join(tmpDir, ".trellis", "workflows", "tdd.md")),
    ).toBe(true);
  });

  it("--save native emits no marker warning (all parser markers present)", async () => {
    stubMarketplaceFetch();
    await init({ yes: true });

    const stderr = captureStderr();
    await runWorkflowCommand({ save: "native" });

    expect(stderr.text()).not.toContain("missing runtime parser markers");
    expect(
      fs.readFileSync(
        path.join(tmpDir, ".trellis", "workflows", "native.md"),
        "utf-8",
      ),
    ).toBe(replacePythonCommandLiterals(workflowMdTemplate));
  });

  it("--save cannot be combined with --template or --create-new", async () => {
    stubMarketplaceFetch();
    await init({ yes: true });

    await expect(
      runWorkflowCommand({ save: "tdd", template: "tdd" }),
    ).rejects.toThrow(/--save cannot be combined/);
    await expect(
      runWorkflowCommand({ save: "tdd", createNew: true }),
    ).rejects.toThrow(/--save cannot be combined/);
    expect(
      fs.existsSync(path.join(tmpDir, ".trellis", "workflows", "tdd.md")),
    ).toBe(false);
  });

  it("--save with an invalid (path-escaping) id fails before any resolve/fetch", async () => {
    stubMarketplaceFetch();
    await init({ yes: true });

    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockClear();
    await expect(runWorkflowCommand({ save: "../evil" })).rejects.toThrow(
      /Invalid workflow id/,
    );
    // Rejected before the template pipeline: no marketplace fetch, no write.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(tmpDir, ".trellis", "evil.md"))).toBe(false);
  });

  it("--list shows saved library ids in a Library section", async () => {
    stubMarketplaceFetch();
    await init({ yes: true });
    captureStderr();
    await runWorkflowCommand({ save: "tdd" });

    vi.mocked(console.log).mockClear();
    await runWorkflowCommand({ list: true });

    const logged = vi
      .mocked(console.log)
      .mock.calls.map((call) => call.map(String).join(" "))
      .join("\n");
    expect(logged).toContain("Library (.trellis/workflows/)");
    // Assert "tdd" inside the Library section specifically — the template
    // listing above it also mentions tdd.
    const librarySection = logged.slice(
      logged.indexOf("Library (.trellis/workflows/)"),
    );
    expect(librarySection).toContain("tdd");
  });

  it("trellis update leaves saved library files intact", async () => {
    stubMarketplaceFetch();
    await init({ yes: true });
    captureStderr();
    await runWorkflowCommand({ save: "tdd" });

    const libPath = path.join(tmpDir, ".trellis", "workflows", "tdd.md");
    const before = fs.readFileSync(libPath, "utf-8");

    await update({ skipAll: true });

    expect(fs.existsSync(libPath)).toBe(true);
    expect(fs.readFileSync(libPath, "utf-8")).toBe(before);
  });

  it("trellis update after switching to tdd does not silently restore native workflow", async () => {
    stubMarketplaceFetch();
    await init({ yes: true });
    await runWorkflowCommand({ template: "tdd" });

    const wfPath = path.join(tmpDir, PATHS.WORKFLOW_GUIDE_FILE);
    const beforeUpdate = fs.readFileSync(wfPath, "utf-8");

    // Non-interactive skip on conflicts — update should treat the user's
    // workflow as "modified" (no hash) and skip writing native bytes over it.
    await update({ skipAll: true });

    const afterUpdate = fs.readFileSync(wfPath, "utf-8");
    expect(afterUpdate).toBe(beforeUpdate);
    expect(afterUpdate).not.toBe(
      replacePythonCommandLiterals(workflowMdTemplate),
    );
  });

  it("M4: rejects symlinked workflows dir/file on --save and skips symlink on init seeding without writing outside repo", async () => {
    stubMarketplaceFetch();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-wf-outside-"));
    try {
      const outsideDir = path.join(outside, "wfs");
      fs.mkdirSync(outsideDir, { recursive: true });
      const outsideKettu = path.join(outsideDir, "kettu.md");
      fs.writeFileSync(outsideKettu, "OUTSIDE KETTU ORIGINAL", "utf-8");
      const outsideTdd = path.join(outside, "tdd.md");
      fs.writeFileSync(outsideTdd, "OUTSIDE TDD ORIGINAL", "utf-8");

      // init seeding must skip a symlinked/junctioned .trellis/workflows dir without modifying outside content
      const dirLinkType = process.platform === "win32" ? "junction" : "dir";
      const trySymlinkFile = (target: string, linkPath: string): boolean => {
        try {
          fs.symlinkSync(target, linkPath, "file");
          return true;
        } catch (err) {
          if (["EPERM", "EACCES"].includes((err as NodeJS.ErrnoException).code ?? "")) {
            return false;
          }
          throw err;
        }
      };
      const trellisDir = path.join(tmpDir, ".trellis");
      fs.mkdirSync(trellisDir, { recursive: true });
      fs.symlinkSync(outsideDir, path.join(trellisDir, "workflows"), dirLinkType);
      await init({ yes: true, force: true });
      expect(fs.readFileSync(outsideKettu, "utf-8")).toBe("OUTSIDE KETTU ORIGINAL");

      // --save must reject symlinked/junctioned .trellis/workflows dir (even with --force)
      await expect(runWorkflowCommand({ save: "tdd", force: true })).rejects.toThrow(
        /symlinked/i,
      );
      expect(fs.existsSync(path.join(outsideDir, "tdd.md"))).toBe(false);

      // --save must reject symlinked target file (even with --force)
      fs.rmSync(path.join(trellisDir, "workflows"), { recursive: true, force: true });
      fs.mkdirSync(path.join(trellisDir, "workflows"), { recursive: true });
      if (trySymlinkFile(outsideTdd, path.join(trellisDir, "workflows", "tdd.md"))) {
        await expect(runWorkflowCommand({ save: "tdd", force: true })).rejects.toThrow(
          /symlinked/i,
        );
        expect(fs.readFileSync(outsideTdd, "utf-8")).toBe("OUTSIDE TDD ORIGINAL");
      }

      // --save without --force refuses to overwrite an existing regular file
      fs.rmSync(path.join(trellisDir, "workflows", "tdd.md"), { force: true });
      fs.writeFileSync(path.join(trellisDir, "workflows", "tdd.md"), "USER TDD", "utf-8");
      await expect(runWorkflowCommand({ save: "tdd" })).rejects.toThrow(/already exists/);
      expect(fs.readFileSync(path.join(trellisDir, "workflows", "tdd.md"), "utf-8")).toBe(
        "USER TDD",
      );
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("M5: incremental re-init preserves unmanaged kettu workflow.md across update and strips stale workflows/* manifest keys", async () => {
    stubMarketplaceFetch();
    await init({ yes: true, claude: true, workflow: "kettu" });
    // Ensure tasks/ is non-empty so subsequent `init --codex` enters incremental
    // handleReinit instead of issue #204 aborted-init recovery.
    const bootstrapTaskDir = path.join(tmpDir, ".trellis", "tasks", "01-bootstrap");
    fs.mkdirSync(bootstrapTaskDir, { recursive: true });
    fs.writeFileSync(
      path.join(bootstrapTaskDir, "task.json"),
      JSON.stringify({ id: "01-bootstrap", status: "planning" }),
      "utf-8",
    );

    const wfPath = path.join(tmpDir, PATHS.WORKFLOW_GUIDE_FILE);
    const kettuContent = fs.readFileSync(wfPath, "utf-8");
    expect(kettuContent).toBe(replacePythonCommandLiterals(kettuWorkflowMdTemplate));
    expect(loadHashes(tmpDir)[PATHS.WORKFLOW_GUIDE_FILE]).toBeUndefined();

    // Seed stale workflows/* entry alongside a legitimate remote spec hash
    const rawHashesPath = path.join(tmpDir, ".trellis", ".template-hashes.json");
    const raw = JSON.parse(fs.readFileSync(rawHashesPath, "utf-8")) as {
      __version: number;
      hashes: Record<string, string>;
    };
    raw.hashes[".trellis/workflows/kettu.md"] = "stale-hash";
    raw.hashes[".trellis/spec/index.md"] = "remote-spec-hash";
    fs.writeFileSync(rawHashesPath, JSON.stringify(raw, null, 2), "utf-8");

    // loadHashes strips workflows/* but preserves remote spec hash
    const loaded = loadHashes(tmpDir);
    expect(loaded[".trellis/workflows/kettu.md"]).toBeUndefined();
    expect(loaded[".trellis/spec/index.md"]).toBe("remote-spec-hash");

    // Incremental re-init (adding codex) must NOT re-track workflow.md and must clean persisted manifest
    await init({ yes: true, codex: true });
    const afterReinitRaw = JSON.parse(fs.readFileSync(rawHashesPath, "utf-8")) as {
      hashes: Record<string, string>;
    };
    expect(afterReinitRaw.hashes[".trellis/workflows/kettu.md"]).toBeUndefined();
    expect(afterReinitRaw.hashes[".trellis/spec/index.md"]).toBe("remote-spec-hash");
    expect(afterReinitRaw.hashes[PATHS.WORKFLOW_GUIDE_FILE]).toBeUndefined();

    // update must NOT overwrite unmanaged kettu workflow.md back to native
    await update({ skipAll: true });
    expect(fs.readFileSync(wfPath, "utf-8")).toBe(kettuContent);
    expect(fs.readFileSync(wfPath, "utf-8")).not.toBe(
      replacePythonCommandLiterals(workflowMdTemplate),
    );
  });

  it("M5: saveHashes strips legacy .trellis/workflows/* entries while retaining .trellis/spec/*", async () => {
    await init({ yes: true });
    saveHashes(tmpDir, {
      ".trellis/workflows/custom.md": "should-drop",
      ".trellis/spec/backend/index.md": "should-keep",
    });
    const raw = JSON.parse(
      fs.readFileSync(path.join(tmpDir, ".trellis", ".template-hashes.json"), "utf-8"),
    ) as { hashes: Record<string, string> };
    expect(raw.hashes[".trellis/workflows/custom.md"]).toBeUndefined();
    expect(raw.hashes[".trellis/spec/backend/index.md"]).toBe("should-keep");
  });
});
