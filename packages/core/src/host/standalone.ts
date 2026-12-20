import type { HostAdapter } from "./types.js";

export const STANDALONE_HOST_ADAPTER: HostAdapter = {
  id: "standalone",
  name: "Standalone",
  detect: () => null,
};
