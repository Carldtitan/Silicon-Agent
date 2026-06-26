// Pure, testable helpers for the ChatPanel component.
//
// These helpers are intentionally decoupled from React so they can be unit and
// property tested in isolation (Property 5: chat input and message list
// bounds). The component wires them into its state/render logic.

import type { ServerMessage } from "../types";

// ---------------------------------------------------------------------------
// Bounds
// ---------------------------------------------------------------------------

/** Maximum number of characters accepted by the chat input (Req 5.1). */
export const MAX_INPUT_LENGTH = 2000;

/** Maximum number of messages retained in the scrollable list (Req 5.1). */
export const MAX_MESSAGES = 500;

// ---------------------------------------------------------------------------
// Clock period validation (Spec_Mode)
// ---------------------------------------------------------------------------

/** Minimum accepted clock period in nanoseconds (Req 5.3, 5.4). */
export const CLOCK_PERIOD_MIN = 1;

/** Maximum accepted clock period in nanoseconds (Req 5.3, 5.4). */
export const CLOCK_PERIOD_MAX = 100_000;

/** Result of validating a Spec_Mode clock period input. */
export interface ClockPeriodValidation {
  /** True when the input is an integer within [CLOCK_PERIOD_MIN, CLOCK_PERIOD_MAX]. */
  valid: boolean;
  /** The parsed integer value; present only when `valid` is true. */
  value?: number;
  /** A human-readable error indicating the acceptable range; present only when invalid. */
  error?: string;
}

/** The inline error message describing the acceptable clock period range (Req 5.4). */
export const CLOCK_PERIOD_RANGE_ERROR =
  `Clock period must be an integer between ${CLOCK_PERIOD_MIN} and ${CLOCK_PERIOD_MAX} ns.`;

/**
 * Validate a Spec_Mode clock period value (Req 5.3, 5.4).
 *
 * A value is accepted only if it is an integer in the inclusive range
 * [CLOCK_PERIOD_MIN, CLOCK_PERIOD_MAX]. String inputs are trimmed first and
 * must consist solely of an optionally-signed run of digits — decimals (e.g.
 * "1.5"), exponents ("1e3"), blank strings, and any other non-numeric text are
 * rejected. Numeric inputs that are non-finite or non-integer are likewise
 * rejected. When the input is rejected, {@link CLOCK_PERIOD_RANGE_ERROR} is
 * returned so the UI can show an inline error indicating the acceptable range.
 *
 * This is a pure function so the validation logic can be unit and property
 * tested in isolation (Property 6: clock period input validation).
 */
export function validateClockPeriod(value: string | number): ClockPeriodValidation {
  let num: number;

  if (typeof value === "number") {
    num = value;
  } else {
    const trimmed = value.trim();
    // Reject blanks and anything that is not a pure (optionally signed) integer
    // literal — this rejects decimals, exponents, hex, whitespace-only, etc.
    if (!/^[+-]?\d+$/.test(trimmed)) {
      return { valid: false, error: CLOCK_PERIOD_RANGE_ERROR };
    }
    num = Number(trimmed);
  }

  if (!Number.isFinite(num) || !Number.isInteger(num)) {
    return { valid: false, error: CLOCK_PERIOD_RANGE_ERROR };
  }
  if (num < CLOCK_PERIOD_MIN || num > CLOCK_PERIOD_MAX) {
    return { valid: false, error: CLOCK_PERIOD_RANGE_ERROR };
  }
  return { valid: true, value: num };
}

/**
 * Clamp a user-entered string to at most `max` characters.
 *
 * Input longer than `max` is truncated to the first `max` characters; shorter
 * input is returned unchanged. A negative `max` is treated as 0 (empty string).
 * This backs the 2000-character input limit (Req 5.1).
 */
export function clampInput(text: string, max: number = MAX_INPUT_LENGTH): string {
  if (max <= 0) {
    return "";
  }
  return text.length > max ? text.slice(0, max) : text;
}

/**
 * Cap a chronological message list to at most the `max` most recent entries.
 *
 * The input list is assumed to be in chronological order (oldest first). If the
 * list contains more than `max` entries, the oldest entries are dropped so that
 * exactly the `max` most recent entries remain, still in chronological order
 * (Req 5.1). A list at or under the limit is returned unchanged. A non-positive
 * `max` yields an empty list.
 *
 * The input array is never mutated; a new array is returned only when trimming
 * is required.
 */
export function capMessages<T>(messages: readonly T[], max: number = MAX_MESSAGES): T[] {
  if (max <= 0) {
    return [];
  }
  if (messages.length <= max) {
    return messages.slice();
  }
  return messages.slice(messages.length - max);
}

/**
 * Append a message to a chronological list while retaining only the most
 * recent `max` messages.
 *
 * The input list is assumed to be in chronological order (oldest first). The
 * new message is appended to the end (newest), and if the resulting length
 * exceeds `max`, the oldest messages are dropped so that exactly the `max` most
 * recent messages remain, still in chronological order (Req 5.1). Implemented
 * in terms of {@link capMessages}.
 *
 * The input array is never mutated; a new array is always returned.
 */
export function appendBounded<T>(messages: readonly T[], msg: T, max: number = MAX_MESSAGES): T[] {
  if (max <= 0) {
    return [];
  }
  return capMessages([...messages, msg], max);
}

// ---------------------------------------------------------------------------
// Chat message model
// ---------------------------------------------------------------------------

/**
 * Visual category of a chat message. Each kind is rendered as a distinct
 * bubble (Req 5.1, 5.7).
 *
 *   - user        a prompt or answer submitted by the user
 *   - agent       a final/assistant response or finish summary
 *   - thinking    streamed agent thought process
 *   - tool_call   an announced tool invocation
 *   - tool_result a streamed tool execution result
 *   - status      a pipeline stage status update
 *   - ask_user    a question from the agent awaiting a user response
 *   - error       an error surfaced to the user
 */
export type ChatMessageKind =
  | "user"
  | "agent"
  | "thinking"
  | "tool_call"
  | "tool_result"
  | "status"
  | "ask_user"
  | "error";

/** A single entry in the chat message list. */
export interface ChatMessage {
  /** Stable unique id used as the React key. */
  id: string;
  kind: ChatMessageKind;
  /** Human-readable text rendered inside the bubble. */
  text: string;
  /** Receipt time in epoch milliseconds; used to keep chronological order. */
  timestamp: number;
}

// ---------------------------------------------------------------------------
// ServerMessage -> display mapping
// ---------------------------------------------------------------------------

/**
 * The display shape derived from a {@link ServerMessage}: the bubble kind and
 * the text to render. Returns `null` for message types that should not appear
 * as a chat bubble (e.g. `code_update`, which is consumed by the editor).
 *
 * This is a pure function so the mapping can be unit tested independently of
 * React rendering and of how ids/timestamps are assigned.
 */
export function formatServerMessage(
  msg: ServerMessage,
): { kind: ChatMessageKind; text: string } | null {
  switch (msg.type) {
    case "thinking":
      return { kind: "thinking", text: msg.payload.content };
    case "tool_call": {
      const args = formatArgs(msg.payload.args);
      return { kind: "tool_call", text: args ? `${msg.payload.tool}(${args})` : `${msg.payload.tool}()` };
    }
    case "tool_result":
      return { kind: "tool_result", text: `${msg.payload.tool}: ${msg.payload.result.output}` };
    case "status":
      return { kind: "status", text: `${msg.payload.stage}: ${msg.payload.state}` };
    case "error":
      return {
        kind: "error",
        text: msg.payload.code
          ? `[${msg.payload.code}] ${msg.payload.message}`
          : msg.payload.message,
      };
    case "ask_user":
      return { kind: "ask_user", text: msg.payload.question };
    case "finish":
      return { kind: "agent", text: msg.payload.summary };
    case "code_update":
      // Consumed by the CodeEditor (task 14.1), not shown as a chat bubble.
      return null;
    case "plan":
      // Consumed by the PlanPanel checklist, not shown as a chat bubble.
      return null;
    case "layout":
      // Consumed by the 3D viewer (Viewer3D via VisualizationPane), not shown
      // as a chat bubble.
      return null;
    default:
      return null;
  }
}

/** Compactly stringify tool-call arguments for display, ignoring failures. */
function formatArgs(args: Record<string, unknown>): string {
  const keys = Object.keys(args);
  if (keys.length === 0) {
    return "";
  }
  return keys
    .map((k) => {
      const value = args[k];
      const str = typeof value === "string" ? value : JSON.stringify(value);
      const compact = str.length > 60 ? `${str.slice(0, 59)}…` : str;
      return `${k}: ${compact}`;
    })
    .join(", ");
}
