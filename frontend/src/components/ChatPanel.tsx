/**
 * ChatPanel — the right-pane Chat_Interface (Requirement 5).
 *
 * This component is intentionally presentational and prop-driven so that task
 * 14.1 can wire it to the WebSocket layer (`lastMessage` / `sendMessage`). It
 * does not own a WebSocket connection; instead it receives the already-derived
 * `messages` list and reports user intent through callbacks.
 *
 * Implemented here (task 11.1):
 * - Text input with a 2000-character maximum (Req 5.1, via `clampInput`).
 * - Scrollable message list retaining the 500 most recent messages
 *   (Req 5.1, via `appendBounded` in the parent/owner of `messages`).
 * - Distinct bubbles for user messages, agent responses, and status updates
 *   (Req 5.1, 5.7).
 * - Streaming render of incoming ServerMessages as they arrive (Req 5.5):
 *   messages are passed in via props and rendered immediately.
 * - ask_user handling: the question is shown distinctly and a dedicated answer
 *   composer pauses normal input until the user responds (Req 5.7).
 * - Defaults to Vibe_Mode on initial load (Req 5.8, 5.2).
 *
 * Extension points for later tasks (kept minimal here on purpose):
 * - Mode is controllable: pass `mode` + `onModeChange` to control it, or rely
 *   on the internal default of "vibe". Task 11.3 adds the detailed Spec_Mode
 *   controls; render them via the `specControls` slot or by controlling `mode`.
 * - `executionMode` + `onExecutionModeChange` are accepted for task 11.5's
 *   Agent/Manual toggle; `executionControls` is a render slot for it.
 * - `headerExtras` / `composerExtras` slots allow injecting future controls
 *   without restructuring the component.
 */

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { ChatMode, ExecutionMode } from "../types";
import {
  clampInput,
  MAX_INPUT_LENGTH,
  type ChatMessage,
  type ChatMessageKind,
} from "./chatPanelUtils";
import "./ChatPanel.css";

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface ChatPanelProps {
  /**
   * Chronological list (oldest first) of messages to display. The owner is
   * responsible for bounding this list to 500 entries via `appendBounded`.
   */
  messages: readonly ChatMessage[];

  /** Send a prompt. Called with the (already length-bounded) text and mode. */
  onSendPrompt: (text: string, mode: ChatMode) => void;

  /**
   * The pending agent question awaiting a user answer, or null when none.
   * When set, the panel shows a distinct answer composer and pauses the normal
   * prompt input (Req 5.7).
   */
  askUserQuestion?: string | null;

  /** Submit an answer to the pending `askUserQuestion`. */
  onSubmitAnswer?: (text: string) => void;

  /**
   * Disable all input (e.g. while the WebSocket connection is lost, Req 5.6).
   * Wired by task 14.1; defaults to enabled.
   */
  inputDisabled?: boolean;

  // --- Mode control (extension point for tasks 11.3 / 11.5) ----------------

  /** Controlled chat mode. When omitted, the panel manages its own state. */
  mode?: ChatMode;
  /** Initial mode for uncontrolled usage. Defaults to "vibe" (Req 5.8). */
  defaultMode?: ChatMode;
  /** Notified when the user changes mode. */
  onModeChange?: (mode: ChatMode) => void;

  /** Current execution mode (Agent/Manual). Reserved for task 11.5. */
  executionMode?: ExecutionMode;
  /** Notified when the execution mode changes. Reserved for task 11.5. */
  onExecutionModeChange?: (mode: ExecutionMode) => void;

  // --- Render slots (filled by later tasks) --------------------------------

  /** Extra header controls (e.g. Agent/Manual toggle from task 11.5). */
  executionControls?: ReactNode;
  /** Spec_Mode advanced controls (clock period, cell library, etc.) — task 11.3. */
  specControls?: ReactNode;
  /**
   * Content pinned at the top of the pane, above the message list (e.g. the
   * PlanPanel checklist). Rendered as-is; renders nothing when omitted.
   */
  planSlot?: ReactNode;
  /** Arbitrary extra header content. */
  headerExtras?: ReactNode;
  /** Arbitrary extra composer content. */
  composerExtras?: ReactNode;
}

// ---------------------------------------------------------------------------
// Bubble rendering
// ---------------------------------------------------------------------------

/** Short label shown above non-user bubbles to identify the source. */
const KIND_LABELS: Record<ChatMessageKind, string> = {
  user: "You",
  agent: "Agent",
  thinking: "Thinking",
  tool_call: "Tool call",
  tool_result: "Tool result",
  status: "Status",
  ask_user: "Question",
  error: "Error",
};

function MessageBubble({ message }: { message: ChatMessage }) {
  return (
    <div
      className={`chat-bubble chat-bubble--${message.kind}`}
      data-kind={message.kind}
      role="listitem"
    >
      <span className="chat-bubble__label">{KIND_LABELS[message.kind]}</span>
      <div className="chat-bubble__text">{message.text}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function ChatPanel({
  messages,
  onSendPrompt,
  askUserQuestion = null,
  onSubmitAnswer,
  inputDisabled = false,
  mode: controlledMode,
  defaultMode = "vibe",
  onModeChange,
  executionControls,
  specControls,
  planSlot,
  headerExtras,
  composerExtras,
}: ChatPanelProps) {
  // Mode state: controlled if `mode` is provided, otherwise internal with a
  // "vibe" default (Req 5.8).
  const [internalMode, setInternalMode] = useState<ChatMode>(defaultMode);
  const mode = controlledMode ?? internalMode;

  const [draft, setDraft] = useState("");
  const [answerDraft, setAnswerDraft] = useState("");

  const listRef = useRef<HTMLDivElement | null>(null);
  const isAsking = askUserQuestion != null;

  // Auto-scroll to the newest message as messages stream in (Req 5.5).
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length, askUserQuestion]);

  // Clear the answer draft once a question has been resolved.
  useEffect(() => {
    if (!isAsking) {
      setAnswerDraft("");
    }
  }, [isAsking]);

  function handleModeToggle(next: ChatMode) {
    if (controlledMode === undefined) {
      setInternalMode(next);
    }
    onModeChange?.(next);
  }

  function handleSend() {
    const text = clampInput(draft.trim());
    if (text.length === 0 || inputDisabled || isAsking) {
      return;
    }
    onSendPrompt(text, mode);
    setDraft("");
  }

  function handleAnswer() {
    const text = clampInput(answerDraft.trim());
    if (text.length === 0 || inputDisabled || !onSubmitAnswer) {
      return;
    }
    onSubmitAnswer(text);
    setAnswerDraft("");
  }

  return (
    <section className="chat-panel" aria-label="Chat interface">
      {/* Header: mode affordance + extension slots (tasks 11.3 / 11.5). */}
      <header className="chat-panel__header">
        <div className="chat-panel__mode" role="group" aria-label="Chat mode">
          <button
            type="button"
            className={`chat-panel__mode-btn${mode === "vibe" ? " is-active" : ""}`}
            aria-pressed={mode === "vibe"}
            onClick={() => handleModeToggle("vibe")}
          >
            Vibe
          </button>
          <button
            type="button"
            className={`chat-panel__mode-btn${mode === "spec" ? " is-active" : ""}`}
            aria-pressed={mode === "spec"}
            onClick={() => handleModeToggle("spec")}
          >
            Spec
          </button>
        </div>
        {executionControls}
        {headerExtras}
      </header>

      {/* Spec_Mode advanced controls slot — populated by task 11.3. */}
      {mode === "spec" && specControls ? (
        <div className="chat-panel__spec-controls">{specControls}</div>
      ) : null}

      {/* Plan checklist pinned at the top of the pane (above the messages). */}
      {planSlot}

      {/* Scrollable message list (Req 5.1, 5.5). */}
      <div
        className="chat-panel__messages"
        ref={listRef}
        role="list"
        aria-label="Conversation"
        aria-live="polite"
      >
        {messages.length === 0 ? (
          <p className="chat-panel__empty">
            Describe the chip you want to design to get started.
          </p>
        ) : (
          messages.map((message) => (
            <MessageBubble key={message.id} message={message} />
          ))
        )}
      </div>

      {/* ask_user composer: shown distinctly and pauses normal input (Req 5.7). */}
      {isAsking ? (
        <div className="chat-panel__ask" role="form" aria-label="Answer the agent's question">
          <p className="chat-panel__ask-question">{askUserQuestion}</p>
          <div className="chat-panel__composer">
            <textarea
              className="chat-panel__input"
              aria-label="Your answer"
              placeholder="Type your answer…"
              maxLength={MAX_INPUT_LENGTH}
              value={answerDraft}
              disabled={inputDisabled}
              onChange={(e) => setAnswerDraft(clampInput(e.target.value))}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleAnswer();
                }
              }}
            />
            <button
              type="button"
              className="chat-panel__send"
              onClick={handleAnswer}
              disabled={inputDisabled || answerDraft.trim().length === 0}
            >
              Answer
            </button>
          </div>
        </div>
      ) : (
        /* Normal prompt composer (Req 5.1, 5.2). */
        <div className="chat-panel__composer-wrap">
          {composerExtras}
          <div className="chat-panel__composer">
            <textarea
              className="chat-panel__input"
              aria-label="Message the agent"
              placeholder={
                inputDisabled ? "Reconnecting…" : "Describe the chip you want to design…"
              }
              maxLength={MAX_INPUT_LENGTH}
              value={draft}
              disabled={inputDisabled}
              onChange={(e) => setDraft(clampInput(e.target.value))}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
            />
            <button
              type="button"
              className="chat-panel__send"
              onClick={handleSend}
              disabled={inputDisabled || draft.trim().length === 0}
            >
              Send
            </button>
          </div>
          <div className="chat-panel__counter" aria-hidden="true">
            {draft.length}/{MAX_INPUT_LENGTH}
          </div>
        </div>
      )}
    </section>
  );
}

export default ChatPanel;
