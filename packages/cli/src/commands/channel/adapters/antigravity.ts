import type { AdapterEvent, ParseResult } from "./types.js";

/**
 * Antigravity (`agy`) bidirectional stream-json adapter.
 *
 * Protocol (empirically verified against `agy 1.6.4`):
 *   - CLI flags: `--input-format stream-json --output-format stream-json --dangerously-skip-permissions`
 *                plus optional `--resume <id>` and `--model <id>`.
 *     (`agy` has no `--append-system-prompt` flag and `-p` is not used in
 *      `--input-format stream-json` mode.)
 *   - Stdin NDJSON:
 *       `{"event":"user","message":{"content":"..."}}`
 *   - Stdout NDJSON:
 *       - `init`:        persist `conversation_id` as session id
 *       - `step_update`: buffer `agent_response` `text_delta` per `step_index`,
 *                        flush once on `state === "DONE"`; emit deduplicated
 *                        `progress` for tool steps
 *       - `result`:      flush any remaining buffered text (or fall back to
 *                        `result.response`), then emit `done` (or `error`)
 */

export interface AntigravityCtx {
  /** System prompt captured during handshake (when not resuming), prepended once to the first user message. */
  pendingSystemPrompt?: string;
  /** Buffered `agent_response` text deltas keyed by `step_index`. */
  stepBuffers: Map<number, string>;
  /** Tool `step_index` values for which `progress` has already been emitted in the current turn. */
  emittedToolSteps: Set<number>;
  /** `agent_response` `step_index` values already flushed on `DONE` in the current turn. */
  flushedAgentSteps: Set<number>;
  /** All `message` texts already emitted in the current turn (used to avoid dropping or duplicating `result.response`). */
  emittedTurnTexts: string[];
}

export function createAntigravityCtx(): AntigravityCtx {
  return {
    stepBuffers: new Map(),
    emittedToolSteps: new Set(),
    flushedAgentSteps: new Set(),
    emittedTurnTexts: [],
  };
}

interface AntigravityStepUpdate {
  conversation_id?: string;
  step_index?: number;
  state?: string;
  step_type?: string;
  text_delta?: string;
}

interface AntigravityResultPayload {
  conversation_id?: string;
  status?: string;
  response?: string;
  error?: string;
  duration_seconds?: number;
  num_turns?: number;
}

interface AntigravityRawMsg {
  event?: string;
  conversation_id?: string;
  init?: Record<string, unknown>;
  step_update?: AntigravityStepUpdate;
  result?: AntigravityResultPayload;
}

const NON_TOOL_STEP_TYPES = new Set<string>([
  "user_input",
  "agent_response",
  "system_message",
]);

function clearTurnState(ctx: AntigravityCtx): void {
  ctx.stepBuffers.clear();
  ctx.emittedToolSteps.clear();
  ctx.flushedAgentSteps.clear();
  ctx.emittedTurnTexts = [];
}

/**
 * Parse one line of `agy --output-format stream-json` stdout.
 * Buffers token-level `text_delta` updates per `step_index` in `ctx` so
 * `events.jsonl` receives one cohesive `message` per step rather than
 * fragment-by-fragment events.
 */
export function parseAntigravityLine(
  line: string,
  ctx: AntigravityCtx,
): ParseResult {
  const trimmed = line.trim();
  if (!trimmed) return { events: [] };

  let msg: AntigravityRawMsg;
  try {
    msg = JSON.parse(trimmed) as AntigravityRawMsg;
  } catch {
    // Non-JSON CLI warnings/noise on stdout must not emit a terminal `error`
    // event (stdout.ts finishes the active turn on `kind: "error"`). The
    // supervisor already records every raw stdout line in its `.log` file.
    return { events: [] };
  }

  switch (msg.event) {
    case "init":
      return handleInit(msg);
    case "step_update":
      return handleStepUpdate(msg.step_update, ctx);
    case "result":
      return handleResult(msg.result, ctx);
    default:
      return { events: [] };
  }
}

function handleInit(msg: AntigravityRawMsg): ParseResult {
  if (
    typeof msg.conversation_id === "string" &&
    msg.conversation_id.length > 0
  ) {
    return {
      events: [],
      side: { persistSessionId: msg.conversation_id },
    };
  }
  return { events: [] };
}

function handleStepUpdate(
  step: AntigravityStepUpdate | undefined,
  ctx: AntigravityCtx,
): ParseResult {
  if (!step || typeof step !== "object") return { events: [] };

  const stepIndex = typeof step.step_index === "number" ? step.step_index : 0;
  const stepType = typeof step.step_type === "string" ? step.step_type : "";
  const state = typeof step.state === "string" ? step.state : "";

  if (stepType === "agent_response") {
    if (typeof step.text_delta === "string" && step.text_delta.length > 0) {
      ctx.stepBuffers.set(
        stepIndex,
        (ctx.stepBuffers.get(stepIndex) ?? "") + step.text_delta,
      );
    }
    if (state === "DONE") {
      const text = ctx.stepBuffers.get(stepIndex) ?? "";
      ctx.stepBuffers.delete(stepIndex);
      if (!ctx.flushedAgentSteps.has(stepIndex) && text.length > 0) {
        ctx.flushedAgentSteps.add(stepIndex);
        ctx.emittedTurnTexts.push(text);
        return {
          events: [{ kind: "message", payload: { text } }],
        };
      }
    }
    return { events: [] };
  }

  if (
    stepType.length > 0 &&
    !NON_TOOL_STEP_TYPES.has(stepType) &&
    (state === "ACTIVE" || state === "DONE") &&
    !ctx.emittedToolSteps.has(stepIndex)
  ) {
    ctx.emittedToolSteps.add(stepIndex);
    return {
      events: [
        {
          kind: "progress",
          payload: {
            detail: { tool: stepType },
          },
        },
      ],
    };
  }

  return { events: [] };
}

function handleResult(
  result: AntigravityResultPayload | undefined,
  ctx: AntigravityCtx,
): ParseResult {
  if (!result || typeof result !== "object") {
    clearTurnState(ctx);
    return { events: [] };
  }

  const durationMs = Math.round((result.duration_seconds ?? 0) * 1000);
  const status = typeof result.status === "string" ? result.status : "";
  const errorText = typeof result.error === "string" ? result.error : "";
  const responseText =
    typeof result.response === "string" ? result.response : "";

  if (status !== "SUCCESS" || errorText.trim().length > 0) {
    clearTurnState(ctx);
    return {
      events: [
        {
          kind: "error",
          payload: {
            message:
              errorText.trim() ||
              responseText.trim() ||
              "Antigravity reported error",
            duration_ms: durationMs,
          },
        },
      ],
    };
  }

  const events: AdapterEvent[] = [];
  const unflushed = [...ctx.stepBuffers.entries()]
    .filter(([idx, text]) => !ctx.flushedAgentSteps.has(idx) && text.length > 0)
    .sort(([a], [b]) => a - b)
    .map(([, text]) => text);

  if (unflushed.length > 0) {
    const flushedText = unflushed.join("");
    ctx.emittedTurnTexts.push(flushedText);
    events.push({ kind: "message", payload: { text: flushedText } });
  }

  const finalResponse = responseText.trim();
  if (finalResponse.length > 0) {
    const lastEmitted = ctx.emittedTurnTexts.at(-1)?.trim() ?? "";
    const combinedEmitted = ctx.emittedTurnTexts.join("").trim();
    const alreadyEmitted =
      finalResponse === lastEmitted || finalResponse === combinedEmitted;
    if (!alreadyEmitted) {
      ctx.emittedTurnTexts.push(responseText);
      events.push({ kind: "message", payload: { text: responseText } });
    }
  }

  const donePayload: Record<string, unknown> = { duration_ms: durationMs };
  if (typeof result.num_turns === "number") {
    donePayload.num_turns = result.num_turns;
  }
  events.push({ kind: "done", payload: donePayload });

  clearTurnState(ctx);
  return { events };
}

/**
 * Encode a channel user message into `agy` stream-json stdin NDJSON.
 * Prepends `ctx.pendingSystemPrompt` once on the first non-resume message.
 */
export function encodeAntigravityUserMessage(
  text: string,
  ctx: AntigravityCtx,
): string {
  let content = text;
  if (ctx.pendingSystemPrompt) {
    content = `${ctx.pendingSystemPrompt}\n\n---\n\n${text}`;
    ctx.pendingSystemPrompt = undefined;
  }
  return JSON.stringify({ event: "user", message: { content } }) + "\n";
}

/**
 * Encode an interrupt redirect as a regular `user` message (agy stream-json
 * does not define a separate control_request/interrupt frame).
 */
export function encodeAntigravityInterruptMessage(
  text: string,
  ctx: AntigravityCtx,
): string {
  return encodeAntigravityUserMessage(
    `[TRELLIS INTERRUPT - drop current work and follow this new instruction]\n${text}`,
    ctx,
  );
}

/**
 * Build the `agy` CLI args for bidirectional stream-json mode.
 */
export function buildAntigravityArgs(opts: {
  resumeSessionId?: string;
  model?: string;
}): string[] {
  const args = [
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--dangerously-skip-permissions",
  ];
  if (opts.resumeSessionId) args.push("--resume", opts.resumeSessionId);
  if (opts.model) args.push("--model", opts.model);
  return args;
}
