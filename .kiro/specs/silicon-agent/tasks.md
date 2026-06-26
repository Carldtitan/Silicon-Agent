# Implementation Plan: SiliconAgent

## Spec Revision Note

This task list predates a major design change. The implementation tasks below are left in place for history, but the following items are **removed/superseded** and should not be treated as current requirements:

- **Task 5.4** (fixed pipeline order + scripted lint/sim retries) — superseded by the **agent-driven loop**: the agent decides step order and how to respond to results; no hard-coded retry counts. The orchestrator enforces only a single overall safety ceiling on total tool calls per prompt-run (`AGENT_MAX_TOOL_CALLS`, default 60) and asks the user (via `ask_user`) when exceeded.
- **Task 5.5** (Property 18, pipeline step ordering) — **removed**. Order is no longer rigidly enforced.
- **Task 5.6** (Property 19, pipeline retry limit) — **removed**. No fixed per-stage retry count.
- **Task 5.8** (design complexity constraint / 1000-gate cap) — **removed**. Requirement 19 was deleted; there is no gate-count limit.
- **Task 5.9** (Property 21, gate count threshold) — **removed** along with the complexity constraint.
- **Task 9.5** (StatusBar component) — **superseded** by a **PlanPanel**: the agent declares a step-by-step plan up front via an `update_plan` tool and updates each step's status (pending / in_progress / completed). The plan renders as a checklist card inside the Chat_Interface pane. No emojis, no bottom status bar. A `plan` ServerMessage carries `{ steps: [{ id, title, status }] }`.
- **Task 13.2** (pre-computed GDSII mesh JSON demo files) — **removed**. The system no longer pre-computes or bundles GDSII meshes and the backend serves no `/api/precomputed` endpoint. The 3D viewer renders only GDSII_Mesh data the user supplies/loads. The GDSII_Mesh schema is retained for validation/rendering.
- **Task 13.1** (Docker image) — **updated**: drop the 3 demo JSON files; instead bundle the **sky130 high-density Liberty file** (single `.lib`, env `SKY130_LIBERTY`). Synthesis maps to real standard cells (`dfflibmap` + `abc -liberty`) for real gate count/area, with automatic fallback to generic synth if the Liberty file is absent.

New behavior introduced by this revision:

- **Agent-driven verification loop** with **failure classification**: on a tool failure the agent reads the error output and classifies the root cause as (a) a Verilog design bug, (b) a testbench bug, or (c) a toolchain/environment problem. For (a)/(b) it fixes and re-runs; for (c) it stops and reports the issue to the user, quoting the error.
- **Configurable timeouts** via environment variables: `LINT_TIMEOUT_SECONDS` (30), `SIM_TIMEOUT_SECONDS` (120), `SYNTH_TIMEOUT_SECONDS` (120), `AGENT_TOOL_TIMEOUT_SECONDS` (180). On timeout a tool returns the timeout as a normal result fed back to the agent rather than hard-aborting the pipeline.
- **`update_plan` tool + PlanPanel UI** and a `plan` WebSocket message.
- **sky130 PDK** for real PPA, with generic-synth fallback.

## Overview

SiliconAgent is implemented as a two-part system: a React + Vite frontend (TypeScript) deployed as static assets and a Python FastAPI backend deployed as a Docker container on GMI Cloud AgentBox. The implementation proceeds from foundational setup through backend tools, agent orchestration, frontend components, and finally integration wiring.

## Tasks

- [x] 1. Set up project structure and shared interfaces
  - [x] 1.1 Initialize frontend project with React, Vite, and TypeScript
    - Run `npm create vite@latest frontend -- --template react-ts`
    - Install dependencies: `@monaco-editor/react`, `react-resizable-panels`, `@react-three/fiber`, `@react-three/drei`, `three`, `digitaljs`
    - Configure Vite env variables (VITE_WS_URL, VITE_API_URL) with build-time validation that fails if missing
    - Set up project directory structure: `src/components/`, `src/contexts/`, `src/types/`, `src/__tests__/`
    - _Requirements: 17.1, 17.2, 17.3_

  - [x] 1.2 Initialize backend project with FastAPI and Python dependencies
    - Create `backend/` directory with `main.py`, `requirements.txt`, `pyproject.toml`
    - Install dependencies: `fastapi`, `uvicorn`, `websockets`, `openai`, `pydantic`, `cocotb`
    - Create package structure: `backend/tools/`, `backend/tests/`, `backend/precomputed/`
    - Define Pydantic models: `ToolResult`, `PPAMetrics`, `ConversationMessage`, `ServerMessage`, `ClientMessage`
    - _Requirements: 16.1, 16.2_

  - [x] 1.3 Define shared TypeScript types and interfaces
    - Create `src/types/index.ts` with all message types: `ClientMessage`, `ServerMessage`, `ChatMode`, `ExecutionMode`, `PipelineStage`, `StageState`
    - Define `GDSIIMesh`, `Layer`, `Viewer3DProps`, `CodeEditorProps` interfaces
    - Define `WebSocketContextValue` interface
    - _Requirements: 7.4, 3.1, 2.2_

- [x] 2. Implement backend EDA tool wrappers
  - [x] 2.1 Implement Verilator lint tool wrapper
    - Create `backend/tools/lint.py` with `run_lint(filename: str) -> ToolResult`
    - Validate file exists and has `.v` or `.sv` extension before invoking Verilator
    - Execute `verilator --lint-only` with 30-second timeout using `asyncio.create_subprocess_exec`
    - Return structured result with status ("clean" or "error"), diagnostic output truncated to 10,000 chars
    - Handle missing Verilator binary gracefully
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7_

  - [x] 2.2 Write property test for file extension validation (lint tool)
    - **Property 16: File extension validation for lint**
    - **Validates: Requirements 10.5**

  - [x] 2.3 Implement Icarus Verilog + cocotb simulation tool wrapper
    - Create `backend/tools/simulation.py` with `run_simulation(design_file: str, testbench_file: str) -> ToolResult`
    - Validate both files exist before execution
    - Compile with `iverilog`, run with `vvp` and cocotb environment variables
    - Parse cocotb output for pass/fail status, test counts, and failure messages
    - Enforce 120-second timeout, truncate logs (sim output 50,000 chars, failures 2,000 chars each, compiler errors 10,000 chars, Python tracebacks 5,000 chars)
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7_

  - [x] 2.4 Write property test for tool output truncation
    - **Property 15: Tool output truncation**
    - **Validates: Requirements 10.3, 11.2, 11.3, 11.4, 11.5**

  - [x] 2.5 Implement Yosys synthesis tool wrapper — **[UPDATED: sky130 real-cell mapping with generic fallback; configurable SYNTH_TIMEOUT_SECONDS (default 120)]**
    - Create `backend/tools/synthesis.py` with `run_synthesis(filename: str, top_module: str, clock_period: float) -> ToolResult`
    - Validate file exists and is non-empty; validate clock_period in range [0.1, 1000.0]
    - Generate Yosys script: `read_verilog`, `synth -top <module>`, `write_json`
    - Execute Yosys with 60-second timeout
    - Parse JSON netlist output and extract PPA metrics (gate count from `stat`, estimated critical path)
    - _Requirements: 12.1, 12.2, 12.3, 12.4, 12.5_

  - [x] 2.6 Write property test for synthesis clock period validation
    - **Property 17: Synthesis clock period range validation**
    - **Validates: Requirements 12.1**

  - [x] 2.7 Implement file operation tools
    - Create `backend/tools/file_ops.py` with `write_verilog(filename: str, content: str) -> ToolResult` and `read_file(filename: str) -> ToolResult`
    - Sandbox file operations within the session workspace directory
    - Validate filenames to prevent path traversal
    - _Requirements: 9.2_

- [x] 3. Implement backend GMI MaaS client and session management
  - [x] 3.1 Implement GMI MaaS client with retry logic
    - Create `backend/maas_client.py` with `MaaSClient` class
    - Initialize from env vars: `GMI_MAAS_BASE_URL`, `GMI_MAAS_API_KEY`, `GMI_MAAS_MODEL`
    - Raise `ConfigurationError` listing all missing variables if any are absent
    - Implement `chat_completion()` with 60-second per-request timeout
    - Handle HTTP 429 with Retry-After header (default 5s), max 3 retries
    - Handle 5xx with exponential backoff, max 3 retries
    - Halt on non-retryable 4xx errors
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6_

  - [x] 3.2 Write property test for environment variable validation
    - **Property 11: Environment variable configuration validation**
    - **Validates: Requirements 8.2**

  - [x] 3.3 Write property test for HTTP error retry policy
    - **Property 12: HTTP error retry policy**
    - **Validates: Requirements 8.4, 8.5, 8.6**

  - [x] 3.4 Implement session manager
    - Create `backend/session.py` with `SessionManager` class
    - Support single active session with workspace at `/app/workspace`
    - Implement `create_session()`: clear previous workspace, generate new session ID
    - Implement `cancel_active()`: cancel in-progress operations
    - Handle workspace cleanup failure by refusing new session
    - _Requirements: 18.1, 18.2, 18.3, 18.4, 18.5_

  - [x] 3.5 Write property test for single active session invariant
    - **Property 20: Single active session invariant**
    - **Validates: Requirements 18.1, 18.2, 18.4**

- [x] 4. Checkpoint - Backend foundations
  - Ensure all tests pass, ask the user if questions arise.

- [x] 5. Implement Agent Orchestrator
  - [x] 5.1 Implement core agent loop
    - Create `backend/orchestrator.py` with `AgentOrchestrator` class
    - Implement `run()` method: build system prompt, attach tool definitions, enter LLM loop
    - On `tool_calls` response: execute tools sequentially, append results to conversation
    - On `finish` tool call: send final artifacts to frontend, stop loop
    - Enforce max 50 tool calls per session; invoke `ask_user` if exceeded
    - Stream intermediate results via WebSocket within 2 seconds
    - Handle tool timeout (120s) and errors by appending error to conversation
    - Handle LLM failure after 3 retries: send error to frontend, pause loop
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7_

  - [x] 5.2 Write property test for conversation history truncation
    - **Property 13: Conversation history truncation**
    - **Validates: Requirements 9.1**

  - [x] 5.3 Write property test for sequential tool execution with result appending
    - **Property 14: Tool call sequential execution with result appending**
    - **Validates: Requirements 9.2, 9.6**

  - [x] 5.4 Implement verification pipeline flow — **[SUPERSEDED: agent-driven loop, no fixed order/retries; AGENT_MAX_TOOL_CALLS=60 ceiling + failure classification]**
    - Implement pipeline ordering: write_verilog → run_lint → generate_testbench → run_simulation → run_synthesis
    - Add retry logic: up to 3 retries for lint failures (LLM fixes code, re-lints)
    - Add retry logic: up to 3 retries for simulation failures (LLM modifies Verilog, re-runs)
    - Abort pipeline after max retries exhausted with error to frontend
    - On synthesis failure after verification passes: return error with Yosys stderr
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.5, 14.6_

  - [x] 5.5 Write property test for pipeline step ordering — **[REMOVED: order no longer enforced]**
    - **Property 18: Pipeline step ordering invariant**
    - **Validates: Requirements 14.1**

  - [x] 5.6 Write property test for pipeline retry limit — **[REMOVED: no fixed retry count]**
    - **Property 19: Pipeline retry limit**
    - **Validates: Requirements 14.2, 14.3**

  - [x] 5.7 Implement execution mode handling (Agent vs Manual)
    - In Agent_Mode: proceed through steps autonomously without pausing
    - In Manual_Mode: pause after each step, send results, wait for user confirmation
    - Handle mid-execution mode switch: complete current step then apply new mode
    - On pipeline failure in Agent_Mode: switch to Manual_Mode automatically
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6_

  - [x] 5.8 Implement design complexity constraint — **[REMOVED: Requirement 19 deleted; no gate-count cap]**
    - Add gate count check after synthesis: if > 1000 gates, flag to user and instruct LLM to simplify
    - Include complexity instruction in system prompt
    - Handle synthesis timeout (120s) with simplification request
    - _Requirements: 19.1, 19.2, 19.3_

  - [x] 5.9 Write property test for gate count threshold — **[REMOVED: complexity constraint deleted]**
    - **Property 21: Design complexity gate count threshold**
    - **Validates: Requirements 19.2**

  - [x] 5.10 Implement testbench generation logic
    - Generate structured verification plan: directed tests, boundary tests, reset behavior test
    - Generate cocotb Python testbenches using @cocotb.test() decorator
    - On simulation failure: modify Verilog design (not testbench) and re-run
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5_

  - [ ] 5.11 Implement agent-driven loop with failure classification — **[NEW]**
    - Let the agent decide step order and how to respond to results (no fixed order, no scripted per-stage retries)
    - Enforce a single overall safety ceiling on total tool calls per prompt-run via `AGENT_MAX_TOOL_CALLS` (default 60); on exceed, warn and call `ask_user`
    - On any tool failure, read the error output and classify root cause: (a) Verilog design bug, (b) testbench bug, (c) toolchain/environment problem; for (a)/(b) fix and re-run, for (c) stop and report to the user quoting the error
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 9.4_

  - [ ] 5.12 Make tool timeouts configurable via environment variables — **[NEW]**
    - `LINT_TIMEOUT_SECONDS` (30), `SIM_TIMEOUT_SECONDS` (120), `SYNTH_TIMEOUT_SECONDS` (120), `AGENT_TOOL_TIMEOUT_SECONDS` (180)
    - On timeout, return the timeout as a normal tool result fed back to the agent (no hard pipeline abort)
    - _Requirements: 9.6, 10.7, 11.7, 12.5_

  - [ ] 5.13 Implement `update_plan` tool — **[NEW]**
    - Add `update_plan` to the tool definitions sent to the LLM
    - Validate `steps` payload `{ id, title, status }` with status in {pending, in_progress, completed}
    - Emit a `plan` ServerMessage to the frontend when the plan is declared or updated
    - _Requirements: 15.1, 15.2, 15.3, 15.5, 8.3_

- [x] 6. Implement backend WebSocket and REST endpoints
  - [x] 6.1 Implement WebSocket handler
    - Create `backend/ws_handler.py` with WebSocket endpoint at `/ws`
    - Parse incoming `ClientMessage` JSON, route to orchestrator
    - Stream `ServerMessage` JSON to client within 100ms of event
    - Implement message buffer: store messages for up to 5 minutes for reconnection delivery
    - On reconnect: deliver buffered messages in chronological order before live messages
    - Handle session displacement: cancel previous session, close old connection
    - _Requirements: 7.1, 7.2, 7.4, 7.5, 18.2_

  - [x] 6.2 Write property test for WebSocket message serialization
    - **Property 9: WebSocket message serialization invariant**
    - **Validates: Requirements 7.4**

  - [x] 6.3 Write property test for message buffer delivery
    - **Property 10: Message buffer delivers recent messages in order**
    - **Validates: Requirements 7.5**

  - [x] 6.4 Implement REST API endpoints — **[UPDATED: `/api/precomputed` removed; no bundled meshes]**
    - Add `GET /api/health` returning 200 when ready
    - Add `GET /api/precomputed/{design_name}` returning GDSII_Mesh JSON (200) or 404 for unknown designs — **[REMOVED]**
    - Startup validation: fail if GMI_MAAS_BASE_URL or GMI_MAAS_API_KEY env vars missing
    - _Requirements: 16.5, 16.6, 16.7, 16.3_

- [x] 7. Checkpoint - Backend complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 8. Implement frontend WebSocket and state management
  - [x] 8.1 Implement WebSocketProvider context
    - Create `src/contexts/WebSocketProvider.tsx` with connection management
    - Implement exponential backoff reconnection: starting 1s, max 30s, max 10 attempts (delay = min(2^(N-1), 30))
    - Expose `status`, `sendMessage`, `lastMessage` via React Context
    - Display connection status indicator: "connected", "reconnecting", "disconnected"
    - After max attempts: show persistent "disconnected" with manual reconnect button
    - _Requirements: 7.3, 7.6, 5.5, 5.6_

  - [x] 8.2 Write property test for exponential backoff computation
    - **Property 8: Exponential backoff computation**
    - **Validates: Requirements 7.3**

- [x] 9. Implement frontend IDE layout and panels
  - [x] 9.1 Implement three-column resizable layout — **[UPDATED: no bottom status bar; plan renders as PlanPanel in the Chat_Interface]**
    - Create `src/components/App.tsx` with `react-resizable-panels` (PanelGroup, Panel, PanelResizeHandle)
    - Set default widths: Code_Editor 33%, Visualization_Pane 34%, Chat_Interface 33%
    - Enforce minimum 200px per panel
    - Add responsive stacking for viewport < 600px (vertical order: Code, Visualization, Chat)
    - Add Status_Bar at bottom spanning full width, fixed 32px height
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6_

  - [x] 9.2 Write property test for panel resize minimum width
    - **Property 1: Panel resize preserves minimum width**
    - **Validates: Requirements 1.3, 1.4**

  - [x] 9.3 Implement Monaco Code Editor component
    - Create `src/components/CodeEditor.tsx` with `@monaco-editor/react`
    - Add custom Monarch language definition for Verilog/SystemVerilog syntax highlighting
    - Enable line numbers, code folding (module/endmodule, begin/end, function/endfunction, task/endtask), bracket matching
    - Implement agent update handling: apply if user idle > 2s (preserve cursor/scroll), queue with notification if user recently typed
    - Implement save via Ctrl+S: send to backend, show confirmation or error
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5_

  - [x] 9.4 Write property test for code editor cursor preservation
    - **Property 2: Code editor update preserves cursor state**
    - **Validates: Requirements 2.2**

  - [x] 9.5 Implement Status Bar component — **[SUPERSEDED by PlanPanel: renders agent plan checklist (pending/in_progress/completed) in the Chat_Interface; driven by `plan` messages + `update_plan` tool; no emojis, no bottom bar]**
    - Create `src/components/StatusBar.tsx` with pipeline stage indicators (Lint, Simulation, Synthesis)
    - Show idle (neutral), loading ("Linting..."), passed (✅ with summary), failed (❌ with error truncated to 120 chars)
    - Reset all indicators when new pipeline run starts
    - _Requirements: 15.1, 15.2, 15.3, 15.4, 15.5_

  - [ ] 9.6 Implement PlanPanel component — **[NEW, replaces StatusBar]**
    - Create `src/components/PlanPanel.tsx` rendering the agent plan as a checklist card inside the Chat_Interface
    - Render each step with title and status (pending / in_progress / completed); no emojis
    - Update on `plan` ServerMessages; replace the checklist when the agent revises its plan
    - _Requirements: 15.1, 15.2, 15.3, 15.4, 15.5_

- [x] 10. Implement frontend visualization components
  - [x] 10.1 Implement 3D physical chip layout viewer — **[UPDATED: renders user-supplied GDSII_Mesh only; no fetch from `/api/precomputed`]**
    - Create `src/components/Viewer3D.tsx` with React Three Fiber + drei
    - Render GDSII_Mesh layers as colored ExtrudeGeometry meshes at correct z_height and thickness
    - Add OrbitControls: orbit (left-click), zoom (10%-1000%), pan (right-click)
    - Implement demo auto-rotation (1 revolution / 10s on Y-axis); stop on user interaction
    - Add layer visibility toggles (checkboxes, all visible by default)
    - Fetch from `/api/precomputed/{name}` with 30s timeout; show error + retry on failure
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6_

  - [x] 10.2 Write property test for GDSII mesh schema validation
    - **Property 22: GDSII mesh schema validation**
    - **Validates: Requirements 20.1, 20.3**

  - [x] 10.3 Write property test for layer visibility filter
    - **Property 4: Layer visibility filter**
    - **Validates: Requirements 3.4**

  - [x] 10.4 Write property test for mesh-per-layer generation
    - **Property 3: GDSII mesh generation produces one mesh per layer**
    - **Validates: Requirements 3.1, 20.2**

  - [x] 10.5 Implement 2D gate-level schematic viewer
    - Create `src/components/Viewer2D.tsx` with yosys2digitaljs + DigitalJS renderer
    - Convert Yosys JSON netlist to DigitalJS format and render
    - Support pan and zoom (25%-400%)
    - Handle rendering within 5 seconds for up to 10,000 gates
    - Show error message on conversion/rendering failure; retain previous view
    - Show "no gates" message for empty netlists
    - _Requirements: 4.1, 4.2, 4.5, 4.6_

  - [x] 10.6 Implement view toggle and split-view
    - Add toggle button switching between 3D and 2D views (within 1 second)
    - Add split-view option displaying both views horizontally adjacent with equal width
    - _Requirements: 4.3, 4.4_

- [x] 11. Implement frontend Chat Interface
  - [x] 11.1 Implement ChatPanel with message display and input
    - Create `src/components/ChatPanel.tsx` with text input (max 2000 chars) and scrollable message list (max 500 messages)
    - Display user messages, agent responses, and status updates as distinct bubbles
    - Stream agent thoughts and tool results within 500ms of receipt
    - Handle `ask_user` messages: display question distinctly, pause until user responds
    - Default to Vibe_Mode on initial load
    - _Requirements: 5.1, 5.2, 5.5, 5.7, 5.8_

  - [x] 11.2 Write property test for chat input and message list bounds
    - **Property 5: Chat input and message list bounds**
    - **Validates: Requirements 5.1**

  - [x] 11.3 Implement Spec Mode controls
    - Add mode toggle (Vibe/Spec) that shows/hides advanced controls
    - Add clock period input (integer, 1-100,000 ns) with inline validation error
    - Add cell library dropdown
    - Add manual trigger buttons for lint, simulation, synthesis
    - _Requirements: 5.3, 5.4_

  - [x] 11.4 Write property test for clock period input validation
    - **Property 6: Clock period input validation**
    - **Validates: Requirements 5.4**

  - [x] 11.5 Implement Agent/Manual mode toggle
    - Add toggle control defaulting to Agent_Mode
    - Send execution mode with prompts to backend
    - Handle mode switch confirmation flow for mid-execution changes
    - _Requirements: 6.1, 6.4, 6.5_

- [x] 12. Checkpoint - Frontend complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 13. Docker containerization and deployment
  - [x] 13.1 Create production Dockerfile — **[UPDATED: bundle sky130 HD Liberty (`SKY130_LIBERTY`) instead of demo JSON files; synthesis maps to real cells with generic fallback]**
    - Base on Ubuntu 22.04
    - Install Yosys, Verilator, Icarus Verilog, Python 3, pip
    - Install Python dependencies (FastAPI, uvicorn, openai, cocotb, pydantic)
    - Copy backend source code and precomputed assets
    - Add 3 pre-computed GDSII_Mesh JSON files under `/app/precomputed/` (4-bit ALU, 8-bit counter, traffic light FSM)
    - Expose port 8080, run `uvicorn main:app --host 0.0.0.0 --port 8080`
    - Application responds within 30 seconds of container start
    - _Requirements: 16.1, 16.2, 16.4, 16.7_

  - [x] 13.2 Create pre-computed GDSII mesh JSON data files — **[REMOVED: no pre-computed/bundled meshes; no `/api/precomputed`; 3D viewer renders user-supplied GDSII_Mesh only]**
    - Create 3 demo JSON files: `alu_4bit.json`, `counter_8bit.json`, `traffic_light.json`
    - Each file follows the GDSII_Mesh schema with layers (silicon, metal1, metal2, vias)
    - Include realistic polygon data representative of small digital circuits
    - _Requirements: 16.4, 20.1, 20.4_

  - [x] 13.3 Configure frontend build and deployment
    - Add build script validating VITE_WS_URL and VITE_API_URL are set (fail build if missing)
    - Configure production build output for static hosting (Vercel/Netlify)
    - Add connection failure handling: 10s timeout, retry 3 times at 5s intervals, show user message
    - _Requirements: 17.1, 17.2, 17.3, 17.4, 17.5_

- [x] 14. Integration wiring and end-to-end flow
  - [x] 14.1 Wire frontend components to WebSocket state — **[UPDATED: 3D viewer uses user-supplied mesh (no precomputed); PlanPanel replaces StatusBar via `plan` messages]**
    - Connect CodeEditor to receive `code_update` messages and send `save_code`
    - Connect Viewer3D/Viewer2D to receive `finish` artifacts (netlist for 2D, precomputed for 3D)
    - Connect StatusBar to receive `status` messages for pipeline stage updates
    - Connect ChatPanel to send `prompt` and receive `thinking`, `tool_result`, `error`, `ask_user`, `finish`
    - _Requirements: 7.2, 7.4, 2.2, 15.2, 15.3, 15.4_

  - [x] 14.2 Wire backend orchestrator to WebSocket handler
    - Connect orchestrator events (thinking, tool_call, tool_result, code_update, error, status, finish) to WebSocket broadcast
    - Ensure all events sent within 100ms of occurrence
    - Handle `confirm_step` and `user_response` messages from frontend to orchestrator
    - _Requirements: 7.2, 9.5, 6.3_

  - [x] 14.3 Write integration tests for WebSocket communication lifecycle
    - Test connect, exchange messages, disconnect, reconnect with buffered delivery
    - Test session displacement behavior
    - _Requirements: 7.1, 7.3, 7.5, 18.2_

  - [x] 14.4 Write end-to-end test for full pipeline
    - Connect WebSocket, send prompt, verify lint/simulation/synthesis complete, verify finish with artifacts
    - Use existing 4-bit ALU test fixtures
    - _Requirements: 14.1, 14.4, 9.3_

- [x] 15. Final checkpoint - All systems integrated
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP
- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation
- Property tests validate universal correctness properties from the design document
- Unit tests validate specific examples and edge cases
- Backend uses Python (FastAPI + Hypothesis for property tests)
- Frontend uses TypeScript (React + fast-check for property tests)
- The 3D viewer renders only user-supplied GDSII_Mesh data; the system does not pre-compute, bundle, or serve meshes (see Spec Revision Note)
- The Docker container bundles all EDA tools (Yosys, Verilator, Icarus Verilog) to run fully self-contained on GMI AgentBox

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2"] },
    { "id": 1, "tasks": ["1.3", "2.1", "2.3", "2.5", "2.7", "3.1", "3.4"] },
    { "id": 2, "tasks": ["2.2", "2.4", "2.6", "3.2", "3.3", "3.5"] },
    { "id": 3, "tasks": ["5.1", "5.4", "5.7", "5.8", "5.10", "6.1", "6.4"] },
    { "id": 4, "tasks": ["5.2", "5.3", "5.5", "5.6", "5.9", "6.2", "6.3", "8.1"] },
    { "id": 5, "tasks": ["8.2", "9.1", "9.3", "9.5"] },
    { "id": 6, "tasks": ["9.2", "9.4", "10.1", "10.5", "10.6", "11.1", "11.3", "11.5"] },
    { "id": 7, "tasks": ["10.2", "10.3", "10.4", "11.2", "11.4", "13.1", "13.2", "13.3"] },
    { "id": 8, "tasks": ["14.1", "14.2"] },
    { "id": 9, "tasks": ["14.3", "14.4"] }
  ]
}
```
