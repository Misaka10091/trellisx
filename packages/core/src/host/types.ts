export type BuiltinHostId = "standalone" | "kettu";
export type HostId = BuiltinHostId | (string & {});

export interface HostDetectionMatch {
  detectedBy: string;
}

export interface HostDetectionResult {
  id: HostId;
  name: string;
  detectedBy: string | null;
  defaultWorkflowId: string | null;
}

export interface HostAdapter {
  readonly id: HostId;
  readonly name: string;
  readonly defaultWorkflowId?: string;
  detect(env: NodeJS.ProcessEnv): HostDetectionMatch | null;
  formatSessionHint?(cliBin: string): string;
}
