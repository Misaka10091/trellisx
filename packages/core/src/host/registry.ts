import { KETTU_HOST_ADAPTER } from "./kettu.js";
import { STANDALONE_HOST_ADAPTER } from "./standalone.js";
import type { HostAdapter, HostDetectionResult } from "./types.js";

export const DEFAULT_HOST_ADAPTERS: readonly HostAdapter[] = [
  KETTU_HOST_ADAPTER,
];

export function resolveHostAdapter(
  env: NodeJS.ProcessEnv,
  adapters: readonly HostAdapter[] = DEFAULT_HOST_ADAPTERS,
): { adapter: HostAdapter; detection: HostDetectionResult } {
  for (const adapter of adapters) {
    const match = adapter.detect(env);
    if (match) {
      return {
        adapter,
        detection: {
          id: adapter.id,
          name: adapter.name,
          detectedBy: match.detectedBy,
          defaultWorkflowId: adapter.defaultWorkflowId ?? null,
        },
      };
    }
  }
  return {
    adapter: STANDALONE_HOST_ADAPTER,
    detection: {
      id: STANDALONE_HOST_ADAPTER.id,
      name: STANDALONE_HOST_ADAPTER.name,
      detectedBy: null,
      defaultWorkflowId: STANDALONE_HOST_ADAPTER.defaultWorkflowId ?? null,
    },
  };
}

export function detectHost(
  env: NodeJS.ProcessEnv,
  adapters: readonly HostAdapter[] = DEFAULT_HOST_ADAPTERS,
): HostDetectionResult {
  return resolveHostAdapter(env, adapters).detection;
}
