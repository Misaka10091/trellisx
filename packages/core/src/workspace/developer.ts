import { assertSafeSegment, managedPath, readOptionalText } from "../internal/project-fs.js";
import { requireTrellisRoot } from "../task/worktree.js";

function developerSetting(repoRoot: string, key: "name" | "workflow"): string | null {
  const { repoRoot: local, mainWorktreeRoot: main } = requireTrellisRoot(repoRoot);
  const prefix = `${key}=`;
  for (const root of main ? [local, main] : [local]) {
    const text = readOptionalText(managedPath(root, ".trellis", ".developer"));
    const value = text?.split(/\r?\n/u).find(line => line.startsWith(prefix))?.slice(prefix.length).trim();
    if (value) return value;
  }
  return null;
}

export function getDeveloper(repoRoot: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const override = env.TRELLIS_DEVELOPER?.trim();
  const name = override === undefined || override === "" ? developerSetting(repoRoot, "name") : override;
  if (name) assertSafeSegment(name, "developer name");
  return name;
}

export function getDeveloperWorkflow(repoRoot: string): string | null {
  return developerSetting(repoRoot, "workflow");
}
