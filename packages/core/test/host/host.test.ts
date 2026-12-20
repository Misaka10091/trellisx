import { describe, expect, it } from "vitest";

import {
  DEFAULT_HOST_ADAPTERS,
  KETTU_HOST_ADAPTER,
  STANDALONE_HOST_ADAPTER,
  detectHost,
  resolveHostAdapter,
  type HostAdapter,
} from "../../src/host/index.js";

describe("host adapter registry", () => {
  it("falls back to standalone when no adapter matches", () => {
    const resolved = resolveHostAdapter({});
    expect(resolved.adapter).toBe(STANDALONE_HOST_ADAPTER);
    expect(resolved.detection).toEqual({
      id: "standalone",
      name: "Standalone",
      detectedBy: null,
      defaultWorkflowId: null,
    });
    expect(detectHost({ KETTU_MCP_SESSION: "true" })).toEqual({
      id: "standalone",
      name: "Standalone",
      detectedBy: null,
      defaultWorkflowId: null,
    });
    expect(detectHost({ KETTU_MCP_SESSION: "0" })).toEqual({
      id: "standalone",
      name: "Standalone",
      detectedBy: null,
      defaultWorkflowId: null,
    });
  });

  it("detects Kettu strictly when KETTU_MCP_SESSION === '1'", () => {
    expect(DEFAULT_HOST_ADAPTERS).toEqual([KETTU_HOST_ADAPTER]);
    const resolved = resolveHostAdapter({ KETTU_MCP_SESSION: "1" });
    expect(resolved.adapter).toBe(KETTU_HOST_ADAPTER);
    expect(resolved.detection).toEqual({
      id: "kettu",
      name: "Kettu",
      detectedBy: "KETTU_MCP_SESSION=1",
      defaultWorkflowId: "kettu",
    });
    expect(KETTU_HOST_ADAPTER.formatSessionHint?.("trellisx")).toBe(
      "Host: Kettu (prefer native trellisx CLI with --json and Kettu start_session for sub-tasks)",
    );
    expect(KETTU_HOST_ADAPTER.formatSessionHint?.("custom-bin")).toBe(
      "Host: Kettu (prefer native custom-bin CLI with --json and Kettu start_session for sub-tasks)",
    );
  });

  it("supports custom host adapters without global mutable state", () => {
    const custom: HostAdapter = {
      id: "custom-host",
      name: "Custom Host",
      defaultWorkflowId: "custom",
      detect: (env) =>
        env.CUSTOM_HOST_SESSION === "active"
          ? { detectedBy: "CUSTOM_HOST_SESSION=active" }
          : null,
      formatSessionHint: (cliBin) => `Host: Custom Host (${cliBin})`,
    };
    const resolved = resolveHostAdapter(
      { CUSTOM_HOST_SESSION: "active", KETTU_MCP_SESSION: "1" },
      [custom, KETTU_HOST_ADAPTER],
    );
    expect(resolved.detection).toEqual({
      id: "custom-host",
      name: "Custom Host",
      detectedBy: "CUSTOM_HOST_SESSION=active",
      defaultWorkflowId: "custom",
    });
    expect(resolved.adapter.formatSessionHint?.("trellisx")).toBe(
      "Host: Custom Host (trellisx)",
    );
    // Built-in detection remains unaffected.
    expect(detectHost({ KETTU_MCP_SESSION: "1" }).id).toBe("kettu");
  });
});
