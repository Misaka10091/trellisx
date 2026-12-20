import type { HostAdapter } from "./types.js";

export const KETTU_HOST_ADAPTER: HostAdapter = {
  id: "kettu",
  name: "Kettu",
  defaultWorkflowId: "kettu",
  detect(env) {
    return env.KETTU_MCP_SESSION === "1"
      ? { detectedBy: "KETTU_MCP_SESSION=1" }
      : null;
  },
  formatSessionHint(cliBin = "trellisx") {
    return `Host: Kettu (prefer native ${cliBin} CLI with --json and Kettu start_session for sub-tasks)`;
  },
};
