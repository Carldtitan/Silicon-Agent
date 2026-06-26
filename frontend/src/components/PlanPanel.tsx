/**
 * PlanPanel — a compact "plan card" (checklist) pinned at the top of the chat
 * pane.
 *
 * The backend emits the agent's working plan via `plan` ServerMessages and
 * re-emits the full, updated list as steps progress. This component renders
 * that list with PLAIN-TEXT status markers (no emojis):
 *
 *   - pending      "[ ]"  neutral
 *   - in_progress  "[~]"  highlighted (the step currently being worked on)
 *   - completed    "[x]"  muted + strikethrough
 *
 * It is purely presentational and renders nothing when there are no steps.
 */

import type { PlanStep, PlanStepStatus } from "../types";
import "./PlanPanel.css";

export interface PlanPanelProps {
  steps: PlanStep[];
}

/** Plain-text marker shown before each step title (no emojis). */
const STATUS_MARKERS: Record<PlanStepStatus, string> = {
  pending: "[ ]",
  in_progress: "[~]",
  completed: "[x]",
};

/** Accessible word describing each step status. */
const STATUS_LABELS: Record<PlanStepStatus, string> = {
  pending: "todo",
  in_progress: "doing",
  completed: "done",
};

export function PlanPanel({ steps }: PlanPanelProps) {
  // Render nothing when there is no plan yet (Task 2 requirement).
  if (!steps || steps.length === 0) {
    return null;
  }

  return (
    <section className="plan-panel" aria-label="Plan">
      <header className="plan-panel__header">Plan</header>
      <ol className="plan-panel__list">
        {steps.map((step) => (
          <li
            key={step.id}
            className={`plan-panel__step plan-panel__step--${step.status}`}
            data-status={step.status}
          >
            <span className="plan-panel__marker" aria-hidden="true">
              {STATUS_MARKERS[step.status]}
            </span>
            <span className="plan-panel__title">{step.title}</span>
            <span className="plan-panel__status-word">
              {STATUS_LABELS[step.status]}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

export default PlanPanel;
