export type {
  BuiltinHostId,
  HostAdapter,
  HostDetectionMatch,
  HostDetectionResult,
  HostId,
} from "./types.js";
export { STANDALONE_HOST_ADAPTER } from "./standalone.js";
export { KETTU_HOST_ADAPTER } from "./kettu.js";
export {
  DEFAULT_HOST_ADAPTERS,
  detectHost,
  resolveHostAdapter,
} from "./registry.js";
