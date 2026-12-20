import { KETTU_HOST_ADAPTER } from "@misaka10091/trellisx-core/host";

import { kettuWorkflowMdTemplate } from "../../templates/trellis/index.js";
import type { CliHostExtension } from "../types.js";

export const KETTU_WORKFLOW_ID = "kettu";

export const kettuHostExtension: CliHostExtension = {
  adapter: KETTU_HOST_ADAPTER,
  workflow: {
    id: KETTU_WORKFLOW_ID,
    name: "Kettu Trellis Workflow",
    description:
      "Coordinate Trellis planning, implementation and review across Kettu sessions",
    bundledPath: "bundled:trellis/workflows/kettu.md",
    content: kettuWorkflowMdTemplate,
    seedOnInit: true,
  },
};
