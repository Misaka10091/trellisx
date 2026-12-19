import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";

/**
 * Three sites used to hand a template's raw bytes to `writeFile` while
 * `collectPlatformTemplates` ran the whole map through the python3 → python
 * rewrite: `.snow/SNOW.md` (snow.ts), `.github/copilot-instructions.md`
 * (copilot.ts) and `.reasonix/skills/<agent>/SKILL.md` (reasonix.ts). The two
 * paths agreed only because those four template files happen to contain no
 * `python3` literal — adding one would have produced a permanent phantom
 * `trellis update` diff on Windows and nowhere else.
 *
 * Converging `configure` onto `collectTemplates` routes them through the same
 * rewrite. That is a real behavior change, so it gets a test that injects the
 * literal those files do not have yet.
 */
const { PYTHON3_LINE } = vi.hoisted(() => ({
  PYTHON3_LINE:
    "\n\nRun `python3 ./.trellis/scripts/task.py current` before starting.\n",
}));

vi.mock("../../src/templates/snow/index.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/templates/snow/index.js")>();
  return {
    ...actual,
    getSnowGuide: () => `${actual.getSnowGuide()}${PYTHON3_LINE}`,
  };
});

vi.mock("../../src/templates/copilot/index.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../src/templates/copilot/index.js")
    >();
  return {
    ...actual,
    getCopilotInstructions: () =>
      `${actual.getCopilotInstructions()}${PYTHON3_LINE}`,
  };
});

vi.mock("../../src/templates/reasonix/index.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../src/templates/reasonix/index.js")
    >();
  return {
    ...actual,
    getAllAgents: () =>
      actual
        .getAllAgents()
        .map((agent) => ({ ...agent, content: agent.content + PYTHON3_LINE })),
  };
});

const {
  collectPlatformTemplates,
  configurePlatform,
} = await import("../../src/configurators/index.js");
const { setWriteMode } = await import("../../src/utils/file-writer.js");
const { getExtensionTemplate: getPiExtensionTemplate } = await import(
  "../../src/templates/pi/index.js"
);
const {
  replacePythonCommandLiterals,
  resetResolvedPythonCommand,
  setResolvedPythonCommand,
} = await import("../../src/configurators/shared.js");

/** The previously-raw write sites, one file each. */
const RAW_WRITE_SITES = [
  ["snow", ".snow/SNOW.md"],
  ["copilot", ".github/copilot-instructions.md"],
  ["reasonix", ".reasonix/skills/trellis-implement/SKILL.md"],
] as const;

async function configureInto(
  id: (typeof RAW_WRITE_SITES)[number][0],
  relPath: string,
): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `trellis-pyrewrite-${id}-`));
  try {
    await configurePlatform(id, dir);
    return fs.readFileSync(path.join(dir, ...relPath.split("/")), "utf-8");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("python3 rewrite reaches the previously-raw write sites", () => {
  beforeEach(() => {
    setWriteMode("force");
  });

  afterEach(() => {
    resetResolvedPythonCommand();
    setWriteMode("ask");
  });

  it("leaves the literal alone under the default (POSIX) rendering", async () => {
    setResolvedPythonCommand("python3");
    // Guards the test itself: proves the injected literal really reaches disk,
    // so the Windows case below is measuring the rewrite and not a dead mock.
    for (const [id, relPath] of RAW_WRITE_SITES) {
      const written = await configureInto(id, relPath);
      expect(written, `${id}: ${relPath}`).toContain(
        "python3 ./.trellis/scripts/task.py",
      );
    }
  });

  it("rewrites the literal under Windows rendering, matching collectTemplates", async () => {
    setResolvedPythonCommand("python");
    for (const [id, relPath] of RAW_WRITE_SITES) {
      const written = await configureInto(id, relPath);
      expect(written, `${id}: ${relPath}`).toContain(
        "python ./.trellis/scripts/task.py",
      );
      expect(written, `${id}: ${relPath}`).not.toContain("python3");
      expect(written, `${id}: ${relPath} must match the collected bytes`).toBe(
        collectPlatformTemplates(id)?.get(relPath),
      );
    }
  });

  it("keeps OpenCode and Pi runtime Python probe syntactically valid and intact under custom targets", () => {
    setResolvedPythonCommand("python3");
    const baselineOpencode = collectPlatformTemplates("opencode");
    const baselinePi = collectPlatformTemplates("pi")?.get(
      ".pi/extensions/trellis/index.ts",
    );
    expect(baselineOpencode).toBeDefined();
    expect(baselinePi).toBeTruthy();

    const targets = [
      '"C:\\Program Files\\Python\\python.exe" -X utf8',
      "py -3",
      "python3.11",
    ];
    for (const target of targets) {
      setResolvedPythonCommand(target);
      const opencodeTemplates = collectPlatformTemplates("opencode");
      expect(opencodeTemplates, `opencode templates missing for ${target}`).toBeDefined();
      const opencodeJsFiles = [...(opencodeTemplates?.entries() ?? [])].filter(
        ([relPath]) => relPath.endsWith(".js"),
      );
      const opencodeJsPaths = opencodeJsFiles.map(([relPath]) => relPath);
      expect(opencodeJsPaths).toContain(".opencode/plugins/inject-spec-context.js");
      expect(opencodeJsPaths).toContain(".opencode/lib/trellis-context.js");
      expect(opencodeJsPaths).toContain(".opencode/lib/session-utils.js");

      for (const [relPath, content] of opencodeJsFiles) {
        expect(content, `${relPath} rewritten by ${target}`).toBe(
          baselineOpencode?.get(relPath),
        );
        const jsCheck = spawnSync(
          process.execPath,
          ["--input-type=module", "--check"],
          { input: content, encoding: "utf-8" },
        );
        expect(
          jsCheck.status,
          `opencode syntax failed for ${relPath} under ${target}: ${jsCheck.stderr}`,
        ).toBe(0);
      }

      const opencodeContextLib = opencodeTemplates?.get(
        ".opencode/lib/trellis-context.js",
      );
      expect(opencodeContextLib).toContain(
        'export const PYTHON3_BIN = ["python", "3"].join("")',
      );
      expect(opencodeContextLib).toContain(
        "expandCandidate(candidates, seen, PYTHON3_BIN, [], resolvedCwd, env)",
      );
      expect(
        opencodeTemplates?.get(".opencode/plugins/inject-spec-context.js"),
      ).toContain("resolvePythonCmd");

      for (const piExtension of [
        collectPlatformTemplates("pi")?.get(".pi/extensions/trellis/index.ts"),
        replacePythonCommandLiterals(getPiExtensionTemplate()),
      ]) {
        expect(piExtension, `pi extension missing for ${target}`).toBeTruthy();
        expect(piExtension, `pi extension rewritten by ${target}`).toBe(baselinePi);
        expect(piExtension).toContain('const PYTHON3_BIN = ["python", "3"].join("");');
        expect(piExtension).toContain(
          "expandCandidate(candidates, seen, PYTHON3_BIN, [], resolvedCwd, env);",
        );
        const transpiled = ts.transpileModule(piExtension as string, {
          reportDiagnostics: true,
          compilerOptions: {
            module: ts.ModuleKind.ESNext,
            target: ts.ScriptTarget.ES2022,
          },
        });
        expect(
          transpiled.diagnostics ?? [],
          `pi syntax failed for ${target}`,
        ).toEqual([]);
      }
    }
  });
});
