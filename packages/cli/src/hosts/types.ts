import type { HostAdapter } from "@misaka10091/trellisx-core/host";

export interface CliHostWorkflowDefinition {
  id: string;
  name: string;
  description: string;
  bundledPath: string;
  content: string;
  /** Whether `init` writes `.trellis/workflows/<id>.md` by default when absent. */
  seedOnInit: boolean;
}

export interface CliHostExtension {
  adapter: HostAdapter;
  workflow?: CliHostWorkflowDefinition;
}
