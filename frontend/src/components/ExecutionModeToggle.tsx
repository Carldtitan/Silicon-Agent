/**
 * ExecutionModeToggle — the Agent/Manual execution mode toggle (Requirement 6.1, 6.4, 6.5).
 *
 * This component is designed to be passed into {@link ChatPanel}'s
 * `executionControls` render slot. It is intentionally presentational and
 * prop-driven so that integration wiring (task 14.x) can connect it to the
 * WebSocket/orchestrator layer.
 *
 * Implemented here (task 11.5):
 * - A two-button toggle switching between Agent_Mode and Manual_Mode,
 *   defaulting to Agent_Mode on initial load (Req 6.1). The component works
 *   either controlled (pass `mode` + `onChange`) or uncontrolled (internal
 *   state seeded from `defaultMode`, which defaults to "agent").
 * - The current mode is reported via `onChange(mode)` so the prompt-send wiring
 *   in task 14.1 can include `executionMode` in the `prompt` ClientMessage. This
 *   component does not own the WebSocket; it only surfaces the selected mode.
 * - Mid-execution switch confirmation flow (Req 6.4, 6.5): when `isRunning` is
 *   true and the user picks the other mode, the change is NOT applied
 *   immediately. Instead a lightweight inline confirmation is surfaced so the
 *   switch is explicitly acknowledged. On confirm, `onChange` fires with the new
 *   mode and the optional `onConfirmSwitch` callback is invoked so task 14.x can
 *   wire the actual mid-execution semantics (the backend completes the current
 *   step, then applies the new mode — Req 6.4/6.5). When `isRunning` is false,
 *   switches apply immediately with no confirmation.
 *
 * The component keeps mid-execution semantics out of scope on purpose: it only
 * exposes the props (`isRunning`, `onConfirmSwitch`) needed for the orchestrator
 * wiring. Requirement 6.6 (auto-switch to Manual_Mode on pipeline failure) is a
 * backend/orchestrator concern (task 5.7); the parent can reflect that here by
 * driving the controlled `mode` prop.
 */

import { useState } from "react";
import type { ExecutionMode } from "../types";
import "./ExecutionModeToggle.css";

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

/** Human-readable label for each execution mode. */
export const EXECUTION_MODE_LABELS: Record<ExecutionMode, string> = {
  agent: "Agent",
  manual: "Manual",
};

/** Default execution mode on initial load (Req 6.1). */
export const DEFAULT_EXECUTION_MODE: ExecutionMode = "agent";

/** Builds the mid-execution confirmation message for switching to `target`. */
export function midRunConfirmMessage(target: ExecutionMode): string {
  return target === "manual"
    ? "Switch to Manual mode? The current step finishes, then the agent pauses before the next step."
    : "Switch to Agent mode? The agent resumes autonomous execution from the current step.";
}

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface ExecutionModeToggleProps {
  /** Controlled execution mode. When omitted, the toggle manages its own state. */
  mode?: ExecutionMode;
  /** Initial mode for uncontrolled usage. Defaults to "agent" (Req 6.1). */
  defaultMode?: ExecutionMode;
  /**
   * Notified whenever the effective execution mode changes. Task 14.1 uses this
   * to include `executionMode` in the outgoing `prompt` ClientMessage.
   */
  onChange?: (mode: ExecutionMode) => void;

  /**
   * Whether a run is currently active. When true, switching modes surfaces an
   * inline confirmation instead of applying immediately (Req 6.4, 6.5).
   */
  isRunning?: boolean;
  /**
   * Invoked (in addition to `onChange`) when the user confirms a mid-execution
   * switch. Task 14.x wires this to the orchestrator, which completes the
   * current step before applying the new mode.
   */
  onConfirmSwitch?: (mode: ExecutionMode) => void;

  /** Disable the toggle entirely (e.g. while the connection is lost). */
  disabled?: boolean;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

const MODES: readonly ExecutionMode[] = ["agent", "manual"];

export function ExecutionModeToggle({
  mode: controlledMode,
  defaultMode = DEFAULT_EXECUTION_MODE,
  onChange,
  isRunning = false,
  onConfirmSwitch,
  disabled = false,
}: ExecutionModeToggleProps) {
  // Mode state: controlled when `mode` is provided, otherwise internal with an
  // "agent" default (Req 6.1).
  const [internalMode, setInternalMode] = useState<ExecutionMode>(defaultMode);
  const mode = controlledMode ?? internalMode;

  // The mode awaiting mid-execution confirmation, or null when none is pending.
  const [pendingMode, setPendingMode] = useState<ExecutionMode | null>(null);

  function applyMode(next: ExecutionMode) {
    if (controlledMode === undefined) {
      setInternalMode(next);
    }
    onChange?.(next);
  }

  function handleSelect(next: ExecutionMode) {
    if (disabled || next === mode) {
      return;
    }
    if (isRunning) {
      // Defer the switch until the user explicitly acknowledges it (Req 6.4, 6.5).
      setPendingMode(next);
      return;
    }
    applyMode(next);
  }

  function handleConfirm() {
    if (pendingMode == null) {
      return;
    }
    const next = pendingMode;
    setPendingMode(null);
    applyMode(next);
    onConfirmSwitch?.(next);
  }

  function handleCancel() {
    setPendingMode(null);
  }

  return (
    <div className="exec-toggle">
      <div
        className="exec-toggle__group"
        role="group"
        aria-label="Execution mode"
      >
        {MODES.map((m) => (
          <button
            key={m}
            type="button"
            className={`exec-toggle__btn${mode === m ? " is-active" : ""}`}
            aria-pressed={mode === m}
            disabled={disabled}
            onClick={() => handleSelect(m)}
          >
            {EXECUTION_MODE_LABELS[m]}
          </button>
        ))}
      </div>

      {/* Mid-execution switch confirmation (Req 6.4, 6.5). */}
      {pendingMode != null ? (
        <div
          className="exec-toggle__confirm"
          role="alertdialog"
          aria-label="Confirm execution mode switch"
        >
          <p className="exec-toggle__confirm-text">
            {midRunConfirmMessage(pendingMode)}
          </p>
          <div className="exec-toggle__confirm-actions">
            <button
              type="button"
              className="exec-toggle__confirm-btn exec-toggle__confirm-btn--primary"
              onClick={handleConfirm}
            >
              Switch to {EXECUTION_MODE_LABELS[pendingMode]}
            </button>
            <button
              type="button"
              className="exec-toggle__confirm-btn"
              onClick={handleCancel}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default ExecutionModeToggle;
