// Root barrel — re-exports the channel and task public APIs so callers
// can `import { ... } from "@misaka10091/kettu-trellis-core"`. Sub-path
// imports (`@misaka10091/kettu-trellis-core/channel`, `/task`) remain the
// recommended form for tree-shake-friendly consumption.

export * from "./channel/index.js";
export * from "./task/index.js";
