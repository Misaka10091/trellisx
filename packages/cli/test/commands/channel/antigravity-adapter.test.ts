import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  buildAntigravityArgs,
  createAntigravityCtx,
  encodeAntigravityInterruptMessage,
  encodeAntigravityUserMessage,
  parseAntigravityLine,
} from "../../../src/commands/channel/adapters/antigravity.js";
import {
  getAdapter,
  isProvider,
  listProviders,
  type WorkerChild,
} from "../../../src/commands/channel/adapters/index.js";
import { loadAgent } from "../../../src/commands/channel/agent-loader.js";
import {
  appendEvent,
  readChannelEvents,
} from "../../../src/commands/channel/store/events.js";
import { runInboxWatcher } from "../../../src/commands/channel/supervisor/inbox.js";
import { TurnTracker } from "../../../src/commands/channel/supervisor/turns.js";

function parse(
  line: Record<string, unknown>,
  ctx = createAntigravityCtx(),
) {
  return parseAntigravityLine(JSON.stringify(line), ctx);
}

describe("Antigravity adapter registry", () => {
  it("registers antigravity with binary 'agy' and supportsInterrupt false", () => {
    expect(isProvider("antigravity")).toBe(true);
    expect(listProviders()).toContain("antigravity");

    const adapter = getAdapter("antigravity");
    expect(adapter.provider).toBe("antigravity");
    expect(adapter.binary).toBe("agy");
    expect(adapter.supportsInterrupt).toBe(false);
    expect(adapter.isReady(adapter.createCtx())).toBe(true);
  });

  it("rejects prototype-chain property names in isProvider and agent-loader", () => {
    expect(isProvider("constructor")).toBe(false);
    expect(isProvider("toString")).toBe(false);
    expect(isProvider("__proto__")).toBe(false);

    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "trellis-agy-agent-"),
    );
    try {
      const agentsDir = path.join(tmpDir, ".trellis", "agents");
      fs.mkdirSync(agentsDir, { recursive: true });
      fs.writeFileSync(
        path.join(agentsDir, "bad.md"),
        "---\nname: bad\nprovider: constructor\n---\nBody\n",
        "utf-8",
      );
      const agent = loadAgent("bad", tmpDir);
      expect(agent.provider).toBeUndefined();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("buildAntigravityArgs", () => {
  it("builds base bidirectional stream-json args without -p", () => {
    const args = buildAntigravityArgs({});
    expect(args).toEqual([
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--dangerously-skip-permissions",
    ]);
    expect(args).not.toContain("-p");
    expect(args).not.toContain("--resume");
    expect(args).not.toContain("--model");
  });

  it("includes --resume and --model when provided", () => {
    const args = buildAntigravityArgs({
      resumeSessionId: "conv-123",
      model: "gemini-2.5-pro",
    });
    expect(args).toEqual([
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--dangerously-skip-permissions",
      "--resume",
      "conv-123",
      "--model",
      "gemini-2.5-pro",
    ]);
    expect(args).not.toContain("-p");
  });
});

describe("handshake and encodeAntigravityUserMessage", () => {
  const dummyChild = {} as WorkerChild;

  it("prepends systemPrompt once on the first non-resume user message", async () => {
    const adapter = getAdapter("antigravity");
    const ctx = adapter.createCtx();

    await adapter.handshake?.({
      child: dummyChild,
      ctx,
      view: {
        systemPrompt: "  You are worker A.  ",
        cwd: "/repo",
      },
    });

    const first = adapter.encodeUserMessage("hello", ctx);
    expect(first.endsWith("\n")).toBe(true);
    expect(JSON.parse(first)).toEqual({
      event: "user",
      message: {
        content: "You are worker A.\n\n---\n\nhello",
      },
    });

    const second = adapter.encodeUserMessage("follow up", ctx);
    expect(JSON.parse(second)).toEqual({
      event: "user",
      message: {
        content: "follow up",
      },
    });
  });

  it("skips prepending systemPrompt when resuming a session", async () => {
    const adapter = getAdapter("antigravity");
    const ctx = adapter.createCtx();

    await adapter.handshake?.({
      child: dummyChild,
      ctx,
      view: {
        resume: "conv-existing",
        systemPrompt: "You are worker A.",
        cwd: "/repo",
      },
    });

    const msg = adapter.encodeUserMessage("continue", ctx);
    expect(JSON.parse(msg)).toEqual({
      event: "user",
      message: {
        content: "continue",
      },
    });
  });

  it("encodes interrupt messages as standard user events", () => {
    const ctx = createAntigravityCtx();
    ctx.pendingSystemPrompt = "System header";

    const line = encodeAntigravityInterruptMessage("stop and check", ctx);
    expect(line.endsWith("\n")).toBe(true);
    const parsed = JSON.parse(line) as {
      event: string;
      message: { content: string };
    };
    expect(parsed.event).toBe("user");
    expect(parsed.message.content).toContain("System header");
    expect(parsed.message.content).toContain("stop and check");
    expect(ctx.pendingSystemPrompt).toBeUndefined();
  });

  it("encodes plain user messages using event='user'", () => {
    const ctx = createAntigravityCtx();
    expect(JSON.parse(encodeAntigravityUserMessage("ping", ctx))).toEqual({
      event: "user",
      message: { content: "ping" },
    });
  });
});

describe("parseAntigravityLine", () => {
  it("ignores blank lines", () => {
    const ctx = createAntigravityCtx();
    expect(parseAntigravityLine("   \n", ctx)).toEqual({ events: [] });
  });

  it("persists conversation_id on init event", () => {
    const ctx = createAntigravityCtx();
    const res = parse(
      {
        event: "init",
        conversation_id: "conv-abc-123",
        init: { cwd: "/repo", tools: ["read_file"] },
      },
      ctx,
    );
    expect(res).toEqual({
      events: [],
      side: { persistSessionId: "conv-abc-123" },
    });
  });

  it("buffers multi-delta agent_response steps and flushes once on DONE without duplicating in result", () => {
    const ctx = createAntigravityCtx();

    expect(
      parse(
        {
          event: "step_update",
          step_update: {
            conversation_id: "conv-1",
            step_index: 1,
            state: "ACTIVE",
            step_type: "agent_response",
            text_delta: "Hello ",
          },
        },
        ctx,
      ),
    ).toEqual({ events: [] });

    expect(
      parse(
        {
          event: "step_update",
          step_update: {
            conversation_id: "conv-1",
            step_index: 1,
            state: "ACTIVE",
            step_type: "agent_response",
            text_delta: "world",
          },
        },
        ctx,
      ),
    ).toEqual({ events: [] });

    expect(
      parse(
        {
          event: "step_update",
          step_update: {
            conversation_id: "conv-1",
            step_index: 1,
            state: "DONE",
            step_type: "agent_response",
            text_delta: "!",
          },
        },
        ctx,
      ),
    ).toEqual({
      events: [{ kind: "message", payload: { text: "Hello world!" } }],
    });

    expect(
      parse(
        {
          event: "result",
          result: {
            conversation_id: "conv-1",
            status: "SUCCESS",
            response: "Hello world!",
            duration_seconds: 4.2,
            num_turns: 1,
          },
        },
        ctx,
      ),
    ).toEqual({
      events: [
        {
          kind: "done",
          payload: {
            duration_ms: 4200,
            num_turns: 1,
          },
        },
      ],
    });
  });

  it("falls back to result.response when no agent_response deltas were emitted", () => {
    const ctx = createAntigravityCtx();
    const res = parse(
      {
        event: "result",
        result: {
          conversation_id: "conv-2",
          status: "SUCCESS",
          response: "Direct answer",
          duration_seconds: 1.5,
          num_turns: 1,
        },
      },
      ctx,
    );
    expect(res).toEqual({
      events: [
        { kind: "message", payload: { text: "Direct answer" } },
        { kind: "done", payload: { duration_ms: 1500, num_turns: 1 } },
      ],
    });
  });

  it("flushes unflushed agent_response buffer on result SUCCESS", () => {
    const ctx = createAntigravityCtx();
    parse(
      {
        event: "step_update",
        step_update: {
          step_index: 3,
          state: "ACTIVE",
          step_type: "agent_response",
          text_delta: "partial ",
        },
      },
      ctx,
    );
    parse(
      {
        event: "step_update",
        step_update: {
          step_index: 3,
          state: "ACTIVE",
          step_type: "agent_response",
          text_delta: "text",
        },
      },
      ctx,
    );
    const res = parse(
      {
        event: "result",
        result: {
          status: "SUCCESS",
          response: "partial text",
          duration_seconds: 2,
          num_turns: 1,
        },
      },
      ctx,
    );
    expect(res).toEqual({
      events: [
        { kind: "message", payload: { text: "partial text" } },
        { kind: "done", payload: { duration_ms: 2000, num_turns: 1 } },
      ],
    });
  });

  it("emits final result.response after an unflushed ACTIVE delta when they differ", () => {
    const ctx = createAntigravityCtx();
    parse(
      {
        event: "step_update",
        step_update: {
          step_index: 1,
          state: "ACTIVE",
          step_type: "agent_response",
          text_delta: "partial",
        },
      },
      ctx,
    );
    const res = parse(
      {
        event: "result",
        result: {
          status: "SUCCESS",
          response: "Final complete answer",
          duration_seconds: 1.2,
          num_turns: 1,
        },
      },
      ctx,
    );
    expect(res).toEqual({
      events: [
        { kind: "message", payload: { text: "partial" } },
        { kind: "message", payload: { text: "Final complete answer" } },
        { kind: "done", payload: { duration_ms: 1200, num_turns: 1 } },
      ],
    });
  });

  it("emits final result.response after a DONE interim message when they differ", () => {
    const ctx = createAntigravityCtx();
    expect(
      parse(
        {
          event: "step_update",
          step_update: {
            step_index: 1,
            state: "DONE",
            step_type: "agent_response",
            text_delta: "interim",
          },
        },
        ctx,
      ),
    ).toEqual({
      events: [{ kind: "message", payload: { text: "interim" } }],
    });

    const res = parse(
      {
        event: "result",
        result: {
          status: "SUCCESS",
          response: "Final complete answer",
          duration_seconds: 2.5,
          num_turns: 1,
        },
      },
      ctx,
    );
    expect(res).toEqual({
      events: [
        { kind: "message", payload: { text: "Final complete answer" } },
        { kind: "done", payload: { duration_ms: 2500, num_turns: 1 } },
      ],
    });
  });

  it("does not duplicate result.response when already emitted across steps", () => {
    const ctx = createAntigravityCtx();
    parse(
      {
        event: "step_update",
        step_update: {
          step_index: 1,
          state: "DONE",
          step_type: "agent_response",
          text_delta: "Hello ",
        },
      },
      ctx,
    );
    parse(
      {
        event: "step_update",
        step_update: {
          step_index: 2,
          state: "DONE",
          step_type: "agent_response",
          text_delta: "world!",
        },
      },
      ctx,
    );
    const res = parse(
      {
        event: "result",
        result: {
          status: "SUCCESS",
          response: "Hello world!",
          duration_seconds: 1,
          num_turns: 1,
        },
      },
      ctx,
    );
    expect(res).toEqual({
      events: [{ kind: "done", payload: { duration_ms: 1000, num_turns: 1 } }],
    });
  });

  it("emits error on result ERROR and clears per-turn buffers", () => {
    const ctx = createAntigravityCtx();
    parse(
      {
        event: "step_update",
        step_update: {
          step_index: 1,
          state: "ACTIVE",
          step_type: "agent_response",
          text_delta: "stale",
        },
      },
      ctx,
    );
    const errRes = parse(
      {
        event: "result",
        result: {
          status: "ERROR",
          error: "Rate limit exceeded",
          duration_seconds: 0.75,
        },
      },
      ctx,
    );
    expect(errRes).toEqual({
      events: [
        {
          kind: "error",
          payload: {
            message: "Rate limit exceeded",
            duration_ms: 750,
          },
        },
      ],
    });

    // Stale buffer from failed turn must not leak into next turn.
    const nextRes = parse(
      {
        event: "result",
        result: {
          status: "SUCCESS",
          response: "",
          duration_seconds: 0.5,
          num_turns: 2,
        },
      },
      ctx,
    );
    expect(nextRes).toEqual({
      events: [{ kind: "done", payload: { duration_ms: 500, num_turns: 2 } }],
    });
  });

  it("emits deduplicated progress events for tool steps and skips non-tool steps", () => {
    const ctx = createAntigravityCtx();

    expect(
      parse(
        {
          event: "step_update",
          step_update: {
            step_index: 0,
            state: "ACTIVE",
            step_type: "user_input",
          },
        },
        ctx,
      ),
    ).toEqual({ events: [] });

    expect(
      parse(
        {
          event: "step_update",
          step_update: {
            step_index: 1,
            state: "ACTIVE",
            step_type: "system_message",
          },
        },
        ctx,
      ),
    ).toEqual({ events: [] });

    expect(
      parse(
        {
          event: "step_update",
          step_update: {
            step_index: 2,
            state: "ACTIVE",
            step_type: "run_command",
          },
        },
        ctx,
      ),
    ).toEqual({
      events: [
        {
          kind: "progress",
          payload: { detail: { tool: "run_command" } },
        },
      ],
    });

    // Duplicate DONE for the same step_index must not re-emit progress.
    expect(
      parse(
        {
          event: "step_update",
          step_update: {
            step_index: 2,
            state: "DONE",
            step_type: "run_command",
          },
        },
        ctx,
      ),
    ).toEqual({ events: [] });
  });

  it("emits final result.response even when it is a substring of a DONE interim message", () => {
    const ctx = createAntigravityCtx();
    expect(
      parse(
        {
          event: "step_update",
          step_update: {
            step_index: 1,
            state: "DONE",
            step_type: "agent_response",
            text_delta: "The answer is not YES",
          },
        },
        ctx,
      ),
    ).toEqual({
      events: [{ kind: "message", payload: { text: "The answer is not YES" } }],
    });

    const res = parse(
      {
        event: "result",
        result: {
          status: "SUCCESS",
          response: "YES",
          duration_seconds: 1.5,
          num_turns: 1,
        },
      },
      ctx,
    );
    expect(res).toEqual({
      events: [
        { kind: "message", payload: { text: "YES" } },
        { kind: "done", payload: { duration_ms: 1500, num_turns: 1 } },
      ],
    });
  });

  it("ignores malformed/non-JSON stdout lines mid-turn without emitting terminal error", () => {
    const ctx = createAntigravityCtx();
    parse(
      {
        event: "step_update",
        step_update: {
          step_index: 1,
          state: "ACTIVE",
          step_type: "agent_response",
          text_delta: "Still running",
        },
      },
      ctx,
    );

    const invalid =
      "warning: ignoring unsupported flag -- " + "x".repeat(300);
    expect(parseAntigravityLine(invalid, ctx)).toEqual({ events: [] });

    const res = parse(
      {
        event: "result",
        result: {
          status: "SUCCESS",
          response: "Still running",
          duration_seconds: 1.0,
          num_turns: 1,
        },
      },
      ctx,
    );
    expect(res).toEqual({
      events: [
        { kind: "message", payload: { text: "Still running" } },
        { kind: "done", payload: { duration_ms: 1000, num_turns: 1 } },
      ],
    });
  });
});

async function waitForCondition(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 3_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("Timed out waiting for condition");
}

describe("antigravity interrupt handling in runInboxWatcher", () => {
  it("queues interrupts during an active turn instead of prematurely aborting and misattributing the old result", async () => {
    const tmpRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), "trellis-agy-inbox-"),
    );
    const prevRoot = process.env.TRELLIS_CHANNEL_ROOT;
    const prevProject = process.env.TRELLIS_CHANNEL_PROJECT;
    process.env.TRELLIS_CHANNEL_ROOT = tmpRoot;
    process.env.TRELLIS_CHANNEL_PROJECT = "test-proj";

    const channelName = "agy-int-test";
    const workerName = "worker-a";
    const abort = new AbortController();
    const writtenLines: string[] = [];
    const child = {
      stdin: {
        write: (chunk: string) => {
          writtenLines.push(chunk);
          return true;
        },
      },
    } as unknown as WorkerChild;

    try {
      await appendEvent(channelName, {
        kind: "create",
        by: "main",
        cwd: tmpRoot,
        scope: "project",
        type: "chat",
      });
      const initialMsg = await appendEvent(channelName, {
        kind: "message",
        by: "main",
        to: workerName,
        text: "first task",
      });

      const adapter = getAdapter("antigravity");
      const ctx = adapter.createCtx();
      const turnTracker = new TurnTracker();

      const watcherPromise = runInboxWatcher({
        channelName,
        workerName,
        adapter,
        ctx,
        child,
        signal: abort.signal,
        turnTracker,
      });

      // Wait until the first message starts turn 1 and is sent to stdin.
      await waitForCondition(() => writtenLines.length === 1);
      const firstTurn = turnTracker.current();
      expect(firstTurn).toEqual({
        inputSeq: initialMsg.seq,
        turnId: `msg:${initialMsg.seq}`,
      });

      // Issue an interrupt while turn 1 is still active.
      const interruptEv = await appendEvent(channelName, {
        kind: "interrupt_requested",
        by: "main",
        worker: workerName,
        reason: "user",
        message: "switch to second task",
      });

      // Wait for the supervisor to record `interrupted` with outcome="queued".
      await waitForCondition(async () => {
        const events = await readChannelEvents(channelName);
        return events.some((e) => e.kind === "interrupted");
      });

      const midEvents = await readChannelEvents(channelName);
      const interruptedEv = midEvents.find((e) => e.kind === "interrupted");
      expect(interruptedEv).toMatchObject({
        kind: "interrupted",
        worker: workerName,
        turnId: `msg:${initialMsg.seq}`,
        method: "none",
        outcome: "queued",
      });
      // Original turn must NOT be aborted or replaced while still active.
      expect(
        midEvents.filter((e) => e.kind === "turn_finished"),
      ).toHaveLength(0);
      expect(writtenLines).toHaveLength(1);
      expect(turnTracker.current()).toEqual({
        inputSeq: initialMsg.seq,
        turnId: `msg:${initialMsg.seq}`,
      });

      // Now turn 1's real `result` arrives: persist `turn_finished` before
      // clearing the in-memory tracker so the 25ms inbox poller cannot race
      // ahead and write turn 2's `turn_started` first under heavy load.
      await appendEvent(channelName, {
        kind: "turn_finished",
        by: workerName,
        worker: workerName,
        inputSeq: initialMsg.seq,
        turnId: `msg:${initialMsg.seq}`,
        outcome: "done",
      });
      const finishedFirst = turnTracker.finish();
      expect(finishedFirst).toEqual({
        inputSeq: initialMsg.seq,
        turnId: `msg:${initialMsg.seq}`,
      });

      // Queued interrupt should now start turn 2 and write to stdin.
      await waitForCondition(() => writtenLines.length === 2);
      const secondTurn = turnTracker.current();
      expect(secondTurn).toEqual({
        inputSeq: interruptEv.seq,
        turnId: `msg:${interruptEv.seq}`,
      });
      expect(JSON.parse(writtenLines[1])).toMatchObject({
        event: "user",
        message: {
          content: expect.stringContaining("switch to second task"),
        },
      });

      const finalEvents = await readChannelEvents(channelName);
      const firstFinishIdx = finalEvents.findIndex(
        (e) =>
          e.kind === "turn_finished" &&
          (e as { inputSeq?: number }).inputSeq === initialMsg.seq &&
          (e as { outcome?: string }).outcome === "done",
      );
      const secondStartIdx = finalEvents.findIndex(
        (e) =>
          e.kind === "turn_started" &&
          (e as { inputSeq?: number }).inputSeq === interruptEv.seq,
      );
      expect(firstFinishIdx).toBeGreaterThan(-1);
      expect(secondStartIdx).toBeGreaterThan(firstFinishIdx);

      abort.abort();
      await watcherPromise.catch(() => undefined);
    } finally {
      abort.abort();
      if (prevRoot === undefined) {
        delete process.env.TRELLIS_CHANNEL_ROOT;
      } else {
        process.env.TRELLIS_CHANNEL_ROOT = prevRoot;
      }
      if (prevProject === undefined) {
        delete process.env.TRELLIS_CHANNEL_PROJECT;
      } else {
        process.env.TRELLIS_CHANNEL_PROJECT = prevProject;
      }
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
