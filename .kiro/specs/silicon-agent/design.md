# Design Document: SiliconAgent

## Overview

SiliconAgent is a web-based AI-powered chip design IDE that enables users to design digital circuits through natural language prompts. The system orchestrates an LLM-driven agent loop that generates Verilog code, verifies it through a lint → simulation → synthesis pipeline, and presents results via a three-pane IDE interface with a 3D physical chip layout viewer and a 2D gate-level schematic viewer.

The architecture follows a client-server model:
- **Frontend**: React + Vite SPA deployed as static assets on Vercel/Netlify
- **Backend**: Python FastAPI application running inside a Docker container (Ubuntu 22.04) on GMI Cloud AgentBox, bundling Yosys, Verilator, Icarus Verilog, and cocotb
- **Communication**: WebSocket for real-time agent streaming; REST for health checks
- **LLM**: GMI Cloud Models-as-a-Service accessed through the OpenAI-compatible Python SDK

The system is designed for a single-user, single-session hackathon demo. The agent drives the verification loop itself; the orchestrator enforces only a single overall safety ceiling on total tool calls per prompt-run (AGENT_MAX_TOOL_CALLS, default 60) rather than scripted per-stage retries or a design-complexity cap.

## Architecture

```mermaid
graph TB
    subgraph "Frontend (Vercel/Netlify)"
        UI[React SPA]
        CE[Monaco Editor]
        V3D[React Three Fiber - 3D Viewer]
        V2D[DigitalJS - 2D Schematic]
        CI[Chat Interface]
        PP[Plan Panel]
    end

    subgraph "Backend (GMI AgentBox - Docker)"
        API[FastAPI Server :8080]
        WS[WebSocket Handler /ws]
        AO[Agent Orchestrator]
        LT[Lint Tool - Verilator]
        ST[Simulation Tool - iverilog + cocotb]
        YT[Synthesis Tool - Yosys]
        SM[Session Manager]
        FS[File System /app/workspace]
    end

    subgraph "External"
        LLM[GMI MaaS LLM API]
    end

    UI --> |REST /api/*| API
    UI <--> |WebSocket /ws| WS
    WS --> AO
    AO --> LLM
    AO --> LT
    AO --> ST
    AO --> YT
    AO --> SM
    SM --> FS
    API --> FS
```

### Request Flow

```mermaid
sequenceDiagram
    participant User
    participant Frontend
    participant WebSocket
    participant Orchestrator
    participant LLM as GMI MaaS
    participant Tools as EDA Tools

    User->>Frontend: Enter prompt
    Frontend->>WebSocket: Send prompt message
    WebSocket->>Orchestrator: Start agent loop
    loop Until finish or max iterations
        Orchestrator->>LLM: Chat completion (history + tools)
        LLM-->>Orchestrator: tool_calls / content
        alt tool_calls present
            Orchestrator->>Tools: Execute tool (lint/sim/synth)
            Tools-->>Orchestrator: Tool result
            Orchestrator->>WebSocket: Stream tool_result
            WebSocket->>Frontend: Display result
        else finish called
            Orchestrator->>WebSocket: Send final artifacts
            WebSocket->>Frontend: Update code + visualizations
        end
    end
```

### Key Design Decisions

1. **Single WebSocket connection per session** — simplifies state management and avoids multiplexing complexity for a hackathon demo.
2. **Sequential tool execution** — tools are executed one at a time in the order the LLM requests them. This avoids race conditions on shared file system state.
3. **User-supplied 3D layouts** — the system does not pre-compute, bundle, or serve GDSII_Mesh demo files. The 3D viewer renders only GDSII_Mesh data the user supplies or loads at runtime, and the backend exposes no `/api/precomputed` endpoint. The GDSII_Mesh schema is still defined and used to validate/render provided meshes.
4. **Real sky130 synthesis with generic fallback** — the Docker image bundles the sky130 high-density Liberty file (a single `.lib`, located via `SKY130_LIBERTY`). Synthesis maps to real standard cells via `dfflibmap -liberty <lib>` and `abc -liberty <lib>`, producing real gate count and area. If the Liberty file is absent, synthesis falls back to generic `synth` so zero-setup still works; PPA is real when the PDK is present and approximate on fallback.
5. **cocotb for testbenches** — Python-based testbenches are easier for an LLM to generate than SystemVerilog UVM, and cocotb integrates with Icarus Verilog.

## Components and Interfaces

### Frontend Components

| Component | Library | Responsibility |
|-----------|---------|---------------|
| `App` | React | Root layout with PanelGroup |
| `CodeEditor` | @monaco-editor/react | Verilog editing with syntax highlighting |
| `Viewer3D` | @react-three/fiber + drei | 3D GDSII mesh rendering with OrbitControls |
| `Viewer2D` | DigitalJS (yosys2digitaljs) | 2D gate-level schematic rendering |
| `ChatPanel` | React | Chat messages, mode toggles, input field |
| `PlanPanel` | React | Renders the agent's step-by-step plan checklist (pending/in_progress/completed) inside the chat pane |
| `WebSocketProvider` | React Context | Connection management, message dispatch |

#### WebSocketProvider Interface

```typescript
interface WebSocketContextValue {
  status: "connected" | "reconnecting" | "disconnected";
  sendMessage: (msg: ClientMessage) => void;
  lastMessage: ServerMessage | null;
}

type ClientMessage =
  | { type: "prompt"; payload: { text: string; mode: ChatMode; executionMode: ExecutionMode; clockPeriod?: number } }
  | { type: "confirm_step"; payload: { proceed: boolean } }
  | { type: "user_response"; payload: { text: string } }
  | { type: "save_code"; payload: { filename: string; content: string } };

type ServerMessage =
  | { type: "thinking"; payload: { content: string } }
  | { type: "tool_call"; payload: { tool: string; args: Record<string, unknown> } }
  | { type: "tool_result"; payload: { tool: string; result: ToolResult } }
  | { type: "code_update"; payload: { filename: string; content: string } }
  | { type: "error"; payload: { message: string; code?: string } }
  | { type: "status"; payload: { stage: PipelineStage; state: StageState } }   // retained in protocol; no longer drives an emoji status bar
  | { type: "plan"; payload: { steps: PlanStep[] } }
  | { type: "finish"; payload: { summary: string; artifacts: Artifacts } }
  | { type: "ask_user"; payload: { question: string } };

interface PlanStep {
  id: string;
  title: string;
  status: "pending" | "in_progress" | "completed";
}

type ChatMode = "vibe" | "spec";
type ExecutionMode = "agent" | "manual";
type PipelineStage = "lint" | "simulation" | "synthesis";
type StageState = "idle" | "running" | "passed" | "failed";
```

#### CodeEditor Interface

```typescript
interface CodeEditorProps {
  code: string;
  onSave: (content: string) => void;
  pendingUpdate: string | null;        // Queued agent update when user is typing
  onAcceptUpdate: () => void;
  onDismissUpdate: () => void;
}
```

#### Viewer3D Interface

```typescript
interface GDSIIMesh {
  layers: Layer[];
}

interface Layer {
  name: string;
  color: string;         // hex e.g. "#FF5733"
  z_height: number;      // micrometers
  thickness: number;     // micrometers
  polygons: number[][][]; // array of polygons, each an array of [x, y] pairs
}

interface Viewer3DProps {
  meshData: GDSIIMesh | null;
  visibleLayers: Record<string, boolean>;
  onLayerToggle: (layerName: string) => void;
}
```

### Backend Components

| Component | Responsibility |
|-----------|---------------|
| `main.py` | FastAPI app, route registration, startup checks |
| `ws_handler.py` | WebSocket connection lifecycle, message routing |
| `orchestrator.py` | Agent loop: LLM calls, tool dispatch, conversation management |
| `tools/lint.py` | Verilator lint wrapper |
| `tools/simulation.py` | Icarus Verilog + cocotb simulation wrapper |
| `tools/synthesis.py` | Yosys synthesis wrapper |
| `tools/file_ops.py` | write_verilog, read_file, generate_testbench helpers |
| `session.py` | Session state, workspace directory management |
| `maas_client.py` | GMI MaaS OpenAI SDK wrapper with retry logic |

#### Agent Orchestrator Interface

```python
class AgentOrchestrator:
    """LLM-driven tool-calling loop."""

    async def run(self, prompt: str, mode: ChatMode, execution_mode: ExecutionMode,
                  clock_period: float | None = None) -> None:
        """Start agent loop. Streams results via WebSocket."""
        ...

    async def execute_tool(self, tool_name: str, args: dict) -> ToolResult:
        """Dispatch a single tool call. Returns structured result."""
        ...

    async def pause_for_user(self, question: str) -> str:
        """Send ask_user to frontend, await user response."""
        ...
```

#### Tool Interface (common contract)

```python
from pydantic import BaseModel

class ToolResult(BaseModel):
    status: str            # "success", "error", "timeout"
    output: str            # human-readable summary
    data: dict | None = None  # structured data (netlist JSON, metrics, etc.)

# Each tool implements:
async def run_lint(filename: str) -> ToolResult: ...
async def run_simulation(design_file: str, testbench_file: str) -> ToolResult: ...
async def run_synthesis(filename: str, top_module: str, clock_period: float) -> ToolResult: ...
async def write_verilog(filename: str, content: str) -> ToolResult: ...
async def read_file(filename: str) -> ToolResult: ...
```

#### MaaS Client Interface

```python
class MaaSClient:
    """OpenAI-compatible client for GMI Cloud MaaS."""

    def __init__(self):
        """Initialize from env vars: GMI_MAAS_BASE_URL, GMI_MAAS_API_KEY, GMI_MAAS_MODEL."""
        ...

    async def chat_completion(self, messages: list[dict], tools: list[dict],
                              timeout: float = 60.0) -> ChatCompletionResponse:
        """Send chat completion with tool definitions. Handles retries for 429/5xx."""
        ...
```

#### REST API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/health` | Health check, returns 200 |
| WebSocket | `/ws` | Bidirectional agent communication |

### Session Manager Interface

```python
class SessionManager:
    """Single-session workspace management."""

    def __init__(self, workspace_root: str = "/app/workspace"):
        ...

    async def create_session(self) -> str:
        """Clear previous workspace, create new session ID."""
        ...

    async def cancel_active(self) -> None:
        """Cancel any in-progress operations for the current session."""
        ...

    def get_workspace_path(self) -> Path:
        """Return path to current session workspace directory."""
        ...
```

## Data Models

### WebSocket Message Protocol

All WebSocket messages are JSON objects with `type` and `payload` fields.

**Client → Server:**

```json
{
  "type": "prompt",
  "payload": {
    "text": "Design a 4-bit counter with synchronous reset",
    "mode": "vibe",
    "executionMode": "agent",
    "clockPeriod": null
  }
}
```

**Server → Client:**

```json
{
  "type": "tool_result",
  "payload": {
    "tool": "run_lint",
    "result": {
      "status": "success",
      "output": "Lint passed with 0 errors, 0 warnings",
      "data": { "errors": 0, "warnings": 0 }
    }
  }
}
```

**Server → Client (plan update):**

```json
{
  "type": "plan",
  "payload": {
    "steps": [
      { "id": "1", "title": "Write Verilog design", "status": "completed" },
      { "id": "2", "title": "Lint the design", "status": "in_progress" },
      { "id": "3", "title": "Generate testbench and simulate", "status": "pending" },
      { "id": "4", "title": "Synthesize and report PPA", "status": "pending" }
    ]
  }
}
```

### GDSII Mesh JSON Schema

```json
{
  "layers": [
    {
      "name": "metal1",
      "color": "#4A90D9",
      "z_height": 0.5,
      "thickness": 0.2,
      "polygons": [
        [[0, 0], [10, 0], [10, 5], [0, 5]],
        [[20, 0], [30, 0], [30, 5], [20, 5]]
      ]
    }
  ]
}
```

### Yosys JSON Netlist (output by `write_json`)

Standard Yosys JSON format consumed by yosys2digitaljs:

```json
{
  "creator": "Yosys ...",
  "modules": {
    "alu": {
      "ports": { ... },
      "cells": { ... },
      "netnames": { ... }
    }
  }
}
```

### PPA Metrics

```python
class PPAMetrics(BaseModel):
    gate_count: int           # total cells from Yosys stat (real sky130 cells when PDK present)
    critical_path_ns: float   # estimated critical path delay
    area_um2: float | None    # real cell area when sky130 Liberty is present; None on generic fallback
    approximate: bool = False # True when synthesis fell back to generic mapping (no PDK)
```

### Conversation Message Format (internal)

```python
class ConversationMessage(BaseModel):
    role: str         # "system", "user", "assistant", "tool"
    content: str | None
    tool_calls: list[dict] | None = None
    tool_call_id: str | None = None
    name: str | None = None  # tool name for role="tool"
```

### Agent Tool Definitions (sent to LLM)

```python
TOOL_DEFINITIONS = [
    {
        "type": "function",
        "function": {
            "name": "write_verilog",
            "description": "Write or overwrite a Verilog source file.",
            "parameters": {
                "type": "object",
                "properties": {
                    "filename": {"type": "string", "description": "Filename with .v extension"},
                    "content": {"type": "string", "description": "Complete Verilog source code"}
                },
                "required": ["filename", "content"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "run_lint",
            "description": "Run Verilator lint-only on a Verilog file.",
            "parameters": {
                "type": "object",
                "properties": {
                    "filename": {"type": "string"}
                },
                "required": ["filename"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "generate_testbench",
            "description": "Write a cocotb Python testbench file.",
            "parameters": {
                "type": "object",
                "properties": {
                    "filename": {"type": "string", "description": "Python file with .py extension"},
                    "content": {"type": "string", "description": "Complete cocotb testbench code"}
                },
                "required": ["filename", "content"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "run_simulation",
            "description": "Run cocotb simulation with Icarus Verilog.",
            "parameters": {
                "type": "object",
                "properties": {
                    "design_file": {"type": "string"},
                    "testbench_file": {"type": "string"}
                },
                "required": ["design_file", "testbench_file"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "run_synthesis",
            "description": "Synthesize Verilog with Yosys. Returns netlist and PPA metrics.",
            "parameters": {
                "type": "object",
                "properties": {
                    "filename": {"type": "string"},
                    "top_module": {"type": "string"},
                    "clock_period": {"type": "number", "description": "Clock period in nanoseconds"}
                },
                "required": ["filename", "top_module", "clock_period"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "read_file",
            "description": "Read contents of a file in the workspace.",
            "parameters": {
                "type": "object",
                "properties": {
                    "filename": {"type": "string"}
                },
                "required": ["filename"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "ask_user",
            "description": "Ask the user a question and wait for their response.",
            "parameters": {
                "type": "object",
                "properties": {
                    "question": {"type": "string"}
                },
                "required": ["question"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "update_plan",
            "description": "Declare or update the agent's step-by-step plan shown as a checklist in the chat pane. Send the full list of steps each time; status is one of pending, in_progress, completed.",
            "parameters": {
                "type": "object",
                "properties": {
                    "steps": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "id": {"type": "string"},
                                "title": {"type": "string"},
                                "status": {"type": "string", "enum": ["pending", "in_progress", "completed"]}
                            },
                            "required": ["id", "title", "status"]
                        }
                    }
                },
                "required": ["steps"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "finish",
            "description": "Signal that the design task is complete. Include summary.",
            "parameters": {
                "type": "object",
                "properties": {
                    "summary": {"type": "string", "description": "Summary of what was accomplished"}
                },
                "required": ["summary"]
            }
        }
    }
]
```


## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Panel resize preserves minimum width

*For any* sequence of panel resize operations (drag deltas) applied to the three-column layout, no panel SHALL have a width below 200 pixels, and the sum of all panel widths SHALL equal the total viewport width.

**Validates: Requirements 1.3, 1.4**

### Property 2: Code editor update preserves cursor state

*For any* valid cursor position and scroll offset in the editor, and any incoming code update from the agent (when user has not typed in 2 seconds), after applying the update, the cursor line/column and scroll offset SHALL remain unchanged.

**Validates: Requirements 2.2**

### Property 3: GDSII mesh generation produces one mesh per layer

*For any* valid GDSII_Mesh JSON containing N layers, the 3D renderer SHALL produce exactly N mesh objects, where each mesh is positioned at its layer's specified z_height, extruded to its layer's thickness, and colored with its layer's color.

**Validates: Requirements 3.1, 20.2**

### Property 4: Layer visibility filter

*For any* GDSII_Mesh with N layers and any boolean visibility configuration (a mapping from layer name to true/false), the rendered 3D scene SHALL contain exactly the set of meshes whose corresponding layer has visibility set to true.

**Validates: Requirements 3.4**

### Property 5: Chat input and message list bounds

*For any* string of length L submitted to the chat input, if L > 2000 the input SHALL be rejected or truncated to 2000 characters. *For any* message list of length M, if M > 500 the list SHALL retain only the 500 most recent messages in chronological order.

**Validates: Requirements 5.1**

### Property 6: Clock period input validation

*For any* value V entered in the clock period field, if V is non-numeric or V < 1 or V > 100,000, the system SHALL reject the input and display an error. If V is an integer in [1, 100000], the system SHALL accept it.

**Validates: Requirements 5.4**

### Property 7: Execution mode determines pausing behavior

*For any* pipeline step completed by the Agent Orchestrator: if the current execution mode is Agent_Mode, the orchestrator SHALL proceed to the next step without pausing for user confirmation; if the current execution mode is Manual_Mode, the orchestrator SHALL pause and wait for user confirmation before proceeding.

**Validates: Requirements 6.2, 6.3**

### Property 8: Exponential backoff computation

*For any* reconnection attempt number N (where 1 ≤ N ≤ 10), the computed delay SHALL equal min(2^(N-1), 30) seconds.

**Validates: Requirements 7.3**

### Property 9: WebSocket message serialization invariant

*For any* server event (thinking, tool_call, tool_result, code_update, error, status, plan, finish, ask_user), the serialized JSON message SHALL contain a `type` string field and a `payload` object field. Deserializing then re-serializing SHALL produce an equivalent message (round-trip).

**Validates: Requirements 7.4**

### Property 10: Message buffer delivers recent messages in order

*For any* set of buffered messages with timestamps, after a client reconnects, the system SHALL deliver only messages whose timestamp is less than 5 minutes old, and those messages SHALL be delivered in strictly ascending chronological order.

**Validates: Requirements 7.5**

### Property 11: Environment variable configuration validation

*For any* subset of required environment variables {GMI_MAAS_BASE_URL, GMI_MAAS_API_KEY, GMI_MAAS_MODEL} that is empty or missing, the MaaS client initialization SHALL raise a configuration error whose message names every missing variable.

**Validates: Requirements 8.2**

### Property 12: HTTP error retry policy

*For any* HTTP error response: if the status code is 429, the system SHALL retry after the Retry-After header value (or 5 seconds if absent), up to 3 retries. If the status code is 4xx (other than 429) the request SHALL not be retried. If the status code is 5xx or a timeout, the system SHALL retry up to 3 times with exponential backoff before halting.

**Validates: Requirements 8.4, 8.5, 8.6**

### Property 13: Conversation history truncation

*For any* conversation history of length N, the messages sent to the LLM SHALL include the system prompt plus at most the 200 most recent messages (min(N, 200)), preserving chronological order.

**Validates: Requirements 9.1**

### Property 14: Tool call sequential execution with result appending

*For any* list of K tool_calls returned by the LLM in a single response, the orchestrator SHALL execute them sequentially (tool i completes before tool i+1 begins), and after each execution SHALL append a result message (success or error) to the conversation history.

**Validates: Requirements 9.2, 9.6**

### Property 15: Tool output truncation

*For any* tool output string of length L: lint diagnostics SHALL be truncated to max 10,000 characters; simulation logs SHALL be truncated to max 50,000 characters; individual test failure messages SHALL be truncated to max 2,000 characters; compiler errors SHALL be truncated to max 10,000 characters; Python tracebacks SHALL be truncated to max 5,000 characters.

**Validates: Requirements 10.3, 11.2, 11.3, 11.4, 11.5**

### Property 16: File extension validation for lint

*For any* filename string, the lint tool SHALL accept it only if it ends with `.v` or `.sv` (case-sensitive). All other extensions SHALL be rejected with an unsupported file type error without invoking Verilator.

**Validates: Requirements 10.5**

### Property 17: Synthesis clock period range validation

*For any* clock period value P, the synthesis tool SHALL accept it only if 0.1 ≤ P ≤ 1000.0. Values outside this range SHALL be rejected with an error.

**Validates: Requirements 12.1**

### Removed Properties (spec revision)

> **Note:** Three properties were removed in the spec revision and have no replacements:
> - **Former Property 18** — pipeline step ordering invariant (validated Requirement 14.1). Requirement 14 is now agent-driven and does not enforce a fixed step order.
> - **Former Property 19** — pipeline retry limit (validated Requirements 14.2/14.3). There is no scripted per-stage retry count; a single overall safety ceiling (AGENT_MAX_TOOL_CALLS, default 60) governs run length.
> - **Former Property 21** — design complexity gate-count threshold (validated Requirement 19.2). Requirement 19 (Design Complexity Constraint) was deleted entirely; there is no gate-count cap.

### Property 20: Single active session invariant

*For any* sequence of WebSocket connection events, at every point in time the backend SHALL have at most 1 active session. When a new connection arrives while a session is active, the previous session SHALL be cancelled and its workspace files deleted before the new session begins.

**Validates: Requirements 18.1, 18.2, 18.4**

### Property 22: GDSII mesh schema validation

*For any* JSON object presented as a GDSII_Mesh: if any required field (name, color, z_height, thickness, polygons) is missing from any layer, or if a polygon has fewer than 3 vertices, or if thickness < 0.01, the parser SHALL reject the object and report which field is invalid. If all fields are present and valid, the parser SHALL accept the object.

**Validates: Requirements 20.1, 20.3**

## Error Handling

### Frontend Error Handling

| Scenario | Behavior |
|----------|----------|
| WebSocket disconnect | Show "reconnecting" indicator; exponential backoff (1s → 30s, max 10 attempts); if all fail, show "disconnected" with manual reconnect button |
| GDSII mesh parse failure | Show error message with reload/retry; keep previous visualization if available |
| DigitalJS rendering failure | Show error message; retain previous view |
| Code save failure | Show error notification toast |
| Invalid clock period input | Inline error under input field |
| Message list overflow | Drop oldest messages beyond 500 |

### Backend Error Handling

| Scenario | Behavior |
|----------|----------|
| Missing env vars at startup | Refuse to start; log which variable is missing |
| LLM 429 rate limit | Retry with Retry-After header (default 5s), max 3 retries |
| LLM timeout (60s) | Retry up to 3 times, then halt with error to frontend |
| LLM non-retryable error (4xx) | Halt immediately, send error with status code to frontend |
| Tool execution timeout | Tool terminates process and returns a timeout result (configurable: LINT_TIMEOUT_SECONDS=30, SIM_TIMEOUT_SECONDS=120, SYNTH_TIMEOUT_SECONDS=120, AGENT_TOOL_TIMEOUT_SECONDS=180); the result is fed back to the agent, which decides what to do — no hard pipeline abort |
| Tool execution error | Append error result to conversation; agent reads the error, classifies root cause (design bug / testbench bug / toolchain problem), and decides next step |
| Toolchain/environment failure | Agent stops and reports the issue to the user, quoting the error, instead of blindly retrying |
| Synthesis failure | Return error with Yosys stderr; agent decides how to proceed |
| Session displacement | Cancel previous session operations, close old WebSocket, clean workspace |
| Workspace cleanup failure | Refuse new session, send error to frontend |
| File not found (tool input) | Return error without invoking the EDA tool |
| > AGENT_MAX_TOOL_CALLS (default 60) tool calls without finish | Warn user, invoke ask_user for guidance |

### Error Message Format

All errors sent to the frontend follow the WebSocket message format:

```json
{
  "type": "error",
  "payload": {
    "message": "Human-readable error description",
    "code": "OPTIONAL_ERROR_CODE"
  }
}
```

Error codes: `LLM_TIMEOUT`, `LLM_RATE_LIMIT`, `LLM_UNAVAILABLE`, `TOOL_TIMEOUT`, `TOOL_ERROR`, `LINT_FAILED`, `SIM_FAILED`, `SYNTH_FAILED`, `SESSION_DISPLACED`, `WORKSPACE_ERROR`, `CONFIG_ERROR`.

## Testing Strategy

### Property-Based Testing

**Library**: [fast-check](https://github.com/dubzzz/fast-check) for frontend TypeScript/JavaScript tests; [Hypothesis](https://hypothesis.readthedocs.io/) for backend Python tests.

**Configuration**: Minimum 100 iterations per property test.

**Tag format**: Each property test tagged with a comment:
```
// Feature: silicon-agent, Property N: <property_text>
```

Property tests target the pure logic layers:
- Message serialization/deserialization (Property 9)
- Exponential backoff computation (Property 8)
- Conversation history truncation (Property 13)
- Tool output truncation (Property 15)
- File extension validation (Property 16)
- Clock period range validation (Property 6, 17)
- GDSII mesh schema validation (Property 22)
- Retry policy logic (Property 12)
- Environment variable validation (Property 11)
- Session invariant (Property 20)
- Chat input bounds (Property 5)
- Message buffer filtering (Property 10)

> Properties 18 (pipeline ordering), 19 (pipeline retry limit), and 21 (gate count threshold) were removed in the spec revision (agent-driven loop; complexity constraint removed) and are no longer tested.

### Unit Tests (Example-Based)

Unit tests cover specific scenarios not suitable for PBT:
- Initial UI state (Vibe_Mode default, Agent_Mode default, empty Plan_Panel)
- Mode toggle visual changes (Vibe → Spec, Agent → Manual)
- Monaco editor configuration (line numbers, folding, bracket matching)
- 3D auto-rotation start/stop behavior
- View toggle between 3D and 2D
- Split-view layout
- Health check endpoint returns 200
- Plan_Panel step status rendering (pending/in_progress/completed)
- Synthesis sky130 mapping vs generic fallback (real vs approximate PPA)
- Agent failure classification (design bug / testbench bug / toolchain problem)

### Integration Tests

Integration tests verify component interactions with mocked external services:
- WebSocket connection lifecycle (connect, message exchange, disconnect, reconnect)
- Agent orchestrator loop with mocked LLM (tool call → execute → result → next call → finish)
- EDA tool wrappers with real Yosys/Verilator/iverilog against the test ALU design
- Frontend ↔ Backend communication for code save round-trip
- Session displacement behavior

### End-to-End Tests

A single E2E test validates the full pipeline using the existing 4-bit ALU test fixtures:
1. Connect WebSocket
2. Send prompt "Analyze the existing 4-bit ALU design"
3. Verify lint passes
4. Verify simulation runs
5. Verify synthesis produces netlist with gate count
6. Verify finish message received with artifacts

### Test File Organization

```
frontend/
  src/__tests__/
    properties/         # fast-check property tests
      message.prop.test.ts
      backoff.prop.test.ts
      validation.prop.test.ts
      mesh.prop.test.ts
    unit/               # example-based tests
      ChatPanel.test.tsx
      CodeEditor.test.tsx
      PlanPanel.test.tsx
      Viewer3D.test.tsx
    integration/
      websocket.test.ts

backend/
  tests/
    properties/         # hypothesis property tests
      test_truncation.py
      test_retry.py
      test_validation.py
      test_pipeline.py
      test_session.py
      test_messages.py
    unit/
      test_lint_tool.py
      test_sim_tool.py
      test_synth_tool.py
    integration/
      test_orchestrator.py
      test_ws_handler.py
    e2e/
      test_full_pipeline.py
```
