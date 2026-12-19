import { spawnSync } from "node:child_process";

export function findPython(): string | undefined {
  const names = process.platform === "win32" ? ["py", "python", "python3"] : ["python3", "python"];
  if (process.env.PYTHON_CMD) names.unshift(process.env.PYTHON_CMD);
  return names.find((command) => spawnSync(
    command, ["-c", "import sys; assert sys.version_info >= (3, 9)"],
    { stdio: "ignore", timeout: 3_000 },
  ).status === 0);
}
