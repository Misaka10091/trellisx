import type { HostAdapter } from "@misaka10091/trellisx-core/host";

import { kettuHostExtension } from "./kettu/index.js";
import type { CliHostExtension, CliHostWorkflowDefinition } from "./types.js";

export type { CliHostExtension, CliHostWorkflowDefinition } from "./types.js";
export { KETTU_WORKFLOW_ID, kettuHostExtension } from "./kettu/index.js";

export const CLI_HOST_EXTENSIONS: readonly CliHostExtension[] = [
  kettuHostExtension,
];

export function getCliHostAdapters(): readonly HostAdapter[] {
  return CLI_HOST_EXTENSIONS.map((extension) => extension.adapter);
}

export function getBundledHostWorkflows(): CliHostWorkflowDefinition[] {
  return CLI_HOST_EXTENSIONS.flatMap((extension) =>
    extension.workflow ? [extension.workflow] : [],
  );
}

export function getInitSeedWorkflows(): CliHostWorkflowDefinition[] {
  return getBundledHostWorkflows().filter((workflow) => workflow.seedOnInit);
}

export function findBundledHostWorkflowContent(id: string): string | null {
  const match = getBundledHostWorkflows().find(
    (workflow) => workflow.id === id,
  );
  return match ? match.content : null;
}
