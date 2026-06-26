// Shared TypeScript types and interfaces for SiliconAgent.
//
// These types mirror the WebSocket message protocol and component contracts
// defined in the design document (Components and Interfaces section).

// ---------------------------------------------------------------------------
// Mode and pipeline literal types
// ---------------------------------------------------------------------------

export type ChatMode = "vibe" | "spec";
export type ExecutionMode = "agent" | "manual";
export type PipelineStage = "lint" | "simulation" | "synthesis";
export type StageState = "idle" | "running" | "passed" | "failed";

// ---------------------------------------------------------------------------
// Plan / checklist
// ---------------------------------------------------------------------------

/** Lifecycle status of a single plan step. */
export type PlanStepStatus = "pending" | "in_progress" | "completed";

/**
 * A single step in the agent's working plan. The backend emits the full,
 * updated list of steps via a `plan` ServerMessage as the agent progresses.
 */
export interface PlanStep {
  id: string;
  title: string;
  status: PlanStepStatus;
}

// ---------------------------------------------------------------------------
// Tool results and final artifacts
// ---------------------------------------------------------------------------

/**
 * Structured result returned by a backend EDA tool execution.
 * Mirrors the backend `ToolResult` Pydantic model.
 */
export interface ToolResult {
  status: string; // "success", "error", "timeout", "clean", "fail"
  output: string; // human-readable summary
  data?: Record<string, unknown> | null; // structured data (netlist JSON, metrics, etc.)
}

/**
 * Power, Performance, and Area metrics produced by synthesis.
 * Mirrors the backend `PPAMetrics` Pydantic model.
 */
export interface PPAMetrics {
  gate_count: number; // total cells from Yosys stat
  critical_path_ns: number; // estimated critical path delay
  area_um2?: number | null; // area if technology mapping available
}

/**
 * Final artifacts delivered to the frontend when the agent finishes.
 */
export interface Artifacts {
  code: string; // final Verilog source
  netlist: Record<string, unknown> | null; // Yosys JSON netlist
  metrics: PPAMetrics | null; // PPA metrics
}

// ---------------------------------------------------------------------------
// WebSocket message protocol
// ---------------------------------------------------------------------------

/**
 * Messages sent from the client (frontend) to the server (backend).
 */
export type ClientMessage =
  | {
      type: "prompt";
      payload: {
        text: string;
        mode: ChatMode;
        executionMode: ExecutionMode;
        clockPeriod?: number;
      };
    }
  | { type: "confirm_step"; payload: { proceed: boolean } }
  | { type: "user_response"; payload: { text: string } }
  | { type: "save_code"; payload: { filename: string; content: string } };

/**
 * Messages sent from the server (backend) to the client (frontend).
 */
export type ServerMessage =
  | { type: "thinking"; payload: { content: string } }
  | { type: "tool_call"; payload: { tool: string; args: Record<string, unknown> } }
  | { type: "tool_result"; payload: { tool: string; result: ToolResult } }
  | { type: "code_update"; payload: { filename: string; content: string } }
  | { type: "error"; payload: { message: string; code?: string } }
  | { type: "status"; payload: { stage: PipelineStage; state: StageState } }
  | { type: "plan"; payload: { steps: PlanStep[] } }
  | { type: "finish"; payload: { summary: string; artifacts: Artifacts } }
  | { type: "layout"; payload: { mesh: GDSIIMesh } }
  | { type: "ask_user"; payload: { question: string } };

// ---------------------------------------------------------------------------
// WebSocket context
// ---------------------------------------------------------------------------

export type ConnectionStatus = "connected" | "reconnecting" | "disconnected";

export interface WebSocketContextValue {
  status: ConnectionStatus;
  sendMessage: (msg: ClientMessage) => void;
  lastMessage: ServerMessage | null;
}

// ---------------------------------------------------------------------------
// 3D viewer types (GDSII mesh)
// ---------------------------------------------------------------------------

export interface Layer {
  name: string;
  color: string; // hex e.g. "#FF5733"
  z_height: number; // micrometers
  thickness: number; // micrometers
  polygons: number[][][]; // array of polygons, each an array of [x, y] pairs
}

export interface GDSIIMesh {
  layers: Layer[];
}

export interface Viewer3DProps {
  meshData: GDSIIMesh | null;
  visibleLayers: Record<string, boolean>;
  onLayerToggle: (layerName: string) => void;
}

// ---------------------------------------------------------------------------
// Code editor types
// ---------------------------------------------------------------------------

export interface CodeEditorProps {
  code: string;
  onSave: (content: string) => void;
  pendingUpdate: string | null; // Queued agent update when user is typing
  onAcceptUpdate: () => void;
  onDismissUpdate: () => void;
  /** Monaco language id for syntax highlighting; defaults to Verilog. */
  language?: string;
  /** Label shown in the editor toolbar; defaults to "Verilog". */
  title?: string;
}
