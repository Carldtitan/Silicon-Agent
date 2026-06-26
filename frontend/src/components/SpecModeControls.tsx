/**
 * SpecModeControls — the Spec_Mode advanced controls (Requirement 5.3, 5.4).
 *
 * This component is designed to be passed into {@link ChatPanel}'s `specControls`
 * render slot; ChatPanel only renders the slot when `mode === "spec"`, so these
 * controls appear exclusively in Spec_Mode (Req 5.3).
 *
 * It is intentionally presentational and prop-driven so that integration wiring
 * (task 14.x) can connect the callbacks to the WebSocket/orchestrator layer:
 * - Clock period numeric input accepting integers in [1, 100000] ns, with an
 *   inline validation error shown when the value is non-numeric or out of range
 *   (Req 5.4). Validation is delegated to the pure `validateClockPeriod` helper
 *   so it can be property tested (Property 6).
 * - Standard cell library selection dropdown (Req 5.3).
 * - Manual trigger buttons for lint, simulation, and synthesis (Req 5.3).
 *
 * The clock-period validation helper is re-exported here for convenience; its
 * canonical home is `chatPanelUtils.ts`.
 */

import { useId, useState } from "react";
import {
  CLOCK_PERIOD_MAX,
  CLOCK_PERIOD_MIN,
  validateClockPeriod,
} from "./chatPanelUtils";
import "./SpecModeControls.css";

// Re-export the pure helper so consumers/tests can import it from either module.
export {
  validateClockPeriod,
  CLOCK_PERIOD_MIN,
  CLOCK_PERIOD_MAX,
  CLOCK_PERIOD_RANGE_ERROR,
  type ClockPeriodValidation,
} from "./chatPanelUtils";

// ---------------------------------------------------------------------------
// Cell library options
// ---------------------------------------------------------------------------

/** A selectable standard cell library entry for the dropdown (Req 5.3). */
export interface CellLibraryOption {
  /** Stable value sent to the backend. */
  value: string;
  /** Human-readable label shown in the dropdown. */
  label: string;
}

/**
 * Default standard cell libraries offered in Spec_Mode. Consumers may override
 * via the `cellLibraries` prop. "generic" matches the backend's generic Yosys
 * synthesis target used when no technology mapping is selected.
 */
export const DEFAULT_CELL_LIBRARIES: readonly CellLibraryOption[] = [
  { value: "generic", label: "Generic (no tech mapping)" },
  { value: "sky130", label: "SkyWater SKY130" },
  { value: "gf180", label: "GlobalFoundries GF180MCU" },
  { value: "nangate45", label: "Nangate 45nm" },
];

/** Default clock period (ns) seeded into the input on first render. */
export const DEFAULT_CLOCK_PERIOD = 10;

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface SpecModeControlsProps {
  /** Initial clock period value (ns). Defaults to {@link DEFAULT_CLOCK_PERIOD}. */
  clockPeriod?: number;
  /** Notified with the parsed integer whenever a valid clock period is entered. */
  onClockPeriodChange?: (value: number) => void;

  /** Available cell libraries. Defaults to {@link DEFAULT_CELL_LIBRARIES}. */
  cellLibraries?: readonly CellLibraryOption[];
  /** Controlled selected cell library value. */
  cellLibrary?: string;
  /** Notified when the selected cell library changes. */
  onCellLibraryChange?: (value: string) => void;

  /** Manually trigger the lint step (Req 5.3). */
  onTriggerLint?: () => void;
  /** Manually trigger the simulation step (Req 5.3). */
  onTriggerSimulation?: () => void;
  /** Manually trigger the synthesis step (Req 5.3). */
  onTriggerSynthesis?: () => void;

  /** Disable all controls (e.g. while the connection is lost or a run is active). */
  disabled?: boolean;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function SpecModeControls({
  clockPeriod = DEFAULT_CLOCK_PERIOD,
  onClockPeriodChange,
  cellLibraries = DEFAULT_CELL_LIBRARIES,
  cellLibrary,
  onCellLibraryChange,
  onTriggerLint,
  onTriggerSimulation,
  onTriggerSynthesis,
  disabled = false,
}: SpecModeControlsProps) {
  // The raw input text is owned internally so the user can type intermediate,
  // not-yet-valid values; validation derives the inline error and gates the
  // onClockPeriodChange callback (Req 5.4).
  const [clockText, setClockText] = useState<string>(String(clockPeriod));
  const [error, setError] = useState<string | null>(null);

  // Uncontrolled fallback for the cell library selection.
  const [internalLibrary, setInternalLibrary] = useState<string>(
    cellLibrary ?? cellLibraries[0]?.value ?? "generic",
  );
  const selectedLibrary = cellLibrary ?? internalLibrary;

  const errorId = useId();
  const clockId = useId();
  const libraryId = useId();

  function handleClockChange(next: string) {
    setClockText(next);
    const result = validateClockPeriod(next);
    if (result.valid) {
      setError(null);
      onClockPeriodChange?.(result.value!);
    } else {
      setError(result.error ?? null);
    }
  }

  function handleLibraryChange(next: string) {
    if (cellLibrary === undefined) {
      setInternalLibrary(next);
    }
    onCellLibraryChange?.(next);
  }

  return (
    <div className="spec-controls" aria-label="Spec mode controls">
      {/* Clock period numeric input with inline validation (Req 5.3, 5.4). */}
      <div className="spec-controls__field">
        <label className="spec-controls__label" htmlFor={clockId}>
          Clock period (ns)
        </label>
        <input
          id={clockId}
          className={`spec-controls__input${error ? " is-invalid" : ""}`}
          type="number"
          inputMode="numeric"
          step={1}
          min={CLOCK_PERIOD_MIN}
          max={CLOCK_PERIOD_MAX}
          value={clockText}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => handleClockChange(e.target.value)}
        />
        {error ? (
          <p id={errorId} className="spec-controls__error" role="alert">
            {error}
          </p>
        ) : null}
      </div>

      {/* Standard cell library dropdown (Req 5.3). */}
      <div className="spec-controls__field">
        <label className="spec-controls__label" htmlFor={libraryId}>
          Cell library
        </label>
        <select
          id={libraryId}
          className="spec-controls__select"
          value={selectedLibrary}
          disabled={disabled}
          onChange={(e) => handleLibraryChange(e.target.value)}
        >
          {cellLibraries.map((lib) => (
            <option key={lib.value} value={lib.value}>
              {lib.label}
            </option>
          ))}
        </select>
      </div>

      {/* Manual pipeline trigger buttons (Req 5.3). */}
      <div
        className="spec-controls__triggers"
        role="group"
        aria-label="Manual pipeline triggers"
      >
        <button
          type="button"
          className="spec-controls__trigger"
          disabled={disabled}
          onClick={() => onTriggerLint?.()}
        >
          Lint
        </button>
        <button
          type="button"
          className="spec-controls__trigger"
          disabled={disabled}
          onClick={() => onTriggerSimulation?.()}
        >
          Simulate
        </button>
        <button
          type="button"
          className="spec-controls__trigger"
          disabled={disabled}
          onClick={() => onTriggerSynthesis?.()}
        >
          Synthesize
        </button>
      </div>
    </div>
  );
}

export default SpecModeControls;
