# Requirements Document

## Introduction

SiliconAgent is a web-based AI-powered chip design IDE for the Beta Fund AI Agents Hackathon. Users design chips through natural language prompts; an AI agent generates Verilog code, verifies it through linting, simulation, and synthesis, then presents results via an IDE interface with a 3D physical chip layout viewer and a 2D gate-level schematic viewer. The system deploys on GMI Cloud AgentBox as a Docker container and integrates with GMI Cloud Models-as-a-Service for LLM inference.

## Glossary

- **SiliconAgent**: The complete web-based chip design IDE application comprising a React frontend and a Python FastAPI backend.
- **Frontend**: The React single-page application built with Vite that renders the IDE interface in the browser.
- **Backend**: The Python FastAPI server running in a Docker container on GMI Cloud AgentBox.
- **Agent_Orchestrator**: The backend component that manages the LLM-driven tool-calling loop for autonomous chip design.
- **Code_Editor**: The Monaco Editor instance in the left pane that displays and allows editing of Verilog/SystemVerilog code.
- **Visualization_Pane**: The center pane that renders either the 3D physical chip layout or the 2D gate-level schematic.
- **Chat_Interface**: The right pane providing the natural language prompt input, agent reasoning output, the Plan_Panel, and mode controls.
- **Plan_Panel**: A checklist card rendered inside the Chat_Interface that displays the agent's step-by-step plan, where each step shows a status of pending, in_progress, or completed. It is maintained by the agent via the update_plan tool and replaces the former bottom status bar.
- **Vibe_Mode**: A simplified chat mode for non-engineers where the agent operates fully autonomously from a natural language prompt.
- **Spec_Mode**: An advanced chat mode for engineers exposing clock constraints, cell library selection, and manual pipeline controls.
- **Agent_Mode**: An execution mode where the AI agent autonomously runs the full lint-simulate-synthesize loop without user intervention at each step.
- **Manual_Mode**: An execution mode where the user must confirm each pipeline step before the agent proceeds.
- **GMI_MaaS_Client**: The OpenAI-compatible client configured with GMI Cloud environment variables (GMI_MAAS_BASE_URL, GMI_MAAS_API_KEY) for LLM inference.
- **Lint_Tool**: The Verilator-based linting wrapper that checks Verilog code for syntax errors and synthesizability issues.
- **Simulation_Tool**: The Icarus Verilog + cocotb-based simulation wrapper that runs Python testbenches against Verilog designs.
- **Synthesis_Tool**: The Yosys-based synthesis wrapper that produces a JSON netlist and reports PPA (Power, Performance, Area) metrics.
- **Netlist**: The JSON-formatted gate-level circuit representation output by Yosys synthesis.
- **GDSII_Mesh**: 3D mesh data (JSON format) derived from GDSII physical layout files, representing chip layers as polygons with Z-height information. GDSII_Mesh data is supplied or loaded by the user at runtime; the system does not pre-compute or bundle it.
- **Verification_Pipeline**: The agent-driven sequence of lint, testbench generation, simulation, and synthesis steps.
- **PPA_Metrics**: Power, Performance (critical path delay), and Area (gate count) statistics produced by synthesis.

## Requirements

### Requirement 1: IDE Layout and Panel Structure

**User Story:** As a chip designer, I want a familiar IDE-like layout with resizable panes, so that I can view code, visualizations, and chat simultaneously.

#### Acceptance Criteria

1. WHEN the Frontend loads, THE Frontend SHALL render a three-column resizable layout with a Code_Editor pane on the left (default 33% width), a Visualization_Pane in the center (default 34% width), and a Chat_Interface on the right (default 33% width).
2. THE Frontend SHALL render the agent's execution plan as a Plan_Panel checklist card within the Chat_Interface pane; THE Frontend SHALL NOT render a separate bottom status bar.
3. WHEN a user drags a panel resize handle, THE Frontend SHALL resize adjacent panels while maintaining a minimum panel width of 200 pixels per pane.
4. IF a user drags a panel resize handle such that an adjacent panel would shrink below 200 pixels, THEN THE Frontend SHALL stop the resize operation and keep the adjacent panel at 200 pixels.
5. THE Frontend SHALL use the react-resizable-panels library (PanelGroup, Panel, PanelResizeHandle components) for the split-pane layout.
6. IF the viewport width is less than 600 pixels, THEN THE Frontend SHALL stack the three panes vertically in the order Code_Editor, Visualization_Pane, Chat_Interface, each occupying the full viewport width.

### Requirement 2: Verilog Code Editor

**User Story:** As a chip designer, I want a code editor with Verilog syntax highlighting, so that I can read and edit generated hardware descriptions clearly.

#### Acceptance Criteria

1. THE Code_Editor SHALL render using Monaco Editor (@monaco-editor/react) with Verilog/SystemVerilog syntax highlighting via a custom Monarch language definition.
2. WHEN the Agent_Orchestrator generates or updates Verilog code AND the user has not made a keystroke in the Code_Editor within the last 2 seconds, THE Code_Editor SHALL update its displayed content within 500 milliseconds of receiving the new code while preserving the current cursor position and scroll offset.
3. IF the Agent_Orchestrator generates or updates Verilog code while the user has made a keystroke within the last 2 seconds, THEN THE Code_Editor SHALL queue the incoming update and display a non-blocking notification indicating that a new agent version is available for the user to accept or dismiss.
4. WHEN a user manually edits code in the Code_Editor and triggers save via Ctrl+S or the save button, THE Frontend SHALL send the updated code to the Backend and display a visual confirmation indicator within 1 second upon successful save or an error notification if the save operation fails.
5. THE Code_Editor SHALL display line numbers, support code folding for Verilog block constructs (module/endmodule, begin/end, function/endfunction, task/endtask), and provide bracket matching.

### Requirement 3: 3D Physical Chip Layout Viewer

**User Story:** As a chip designer, I want to view the physical chip layout in 3D, so that I can understand the spatial arrangement of silicon and metal layers.

#### Acceptance Criteria

1. THE Visualization_Pane SHALL render GDSII_Mesh data supplied to it as colored 3D rectangular layers using React Three Fiber (@react-three/fiber v9 with @react-three/drei), where each layer type (silicon, metal 1, metal 2, vias) is rendered with a distinct, visually differentiable color. THE system SHALL NOT pre-compute or bundle GDSII_Mesh data; the user provides or loads it manually.
2. WHILE the 3D view is active, THE Visualization_Pane SHALL provide OrbitControls allowing orbit (left-click drag), zoom (scroll wheel between 10% and 1000% of default distance), and pan (right-click drag) interactions.
3. WHEN a GDSII_Mesh has been loaded AND the user has not yet initiated any interaction, THE Visualization_Pane SHALL apply automatic Y-axis rotation at a rate of one full revolution per 10 seconds, and WHEN the user initiates any OrbitControls interaction, THE Visualization_Pane SHALL stop the automatic rotation; WHEN the Frontend loads with no GDSII_Mesh data, THE Visualization_Pane SHALL display a placeholder prompting the user to load a layout.
4. WHEN a user toggles individual layer visibility checkboxes, THE Visualization_Pane SHALL show or hide the corresponding chip layers (silicon, metal 1, metal 2, vias) in the 3D scene, with all layers visible by default on initial load.
5. WHEN the user supplies GDSII_Mesh JSON, THE Frontend SHALL parse it into Three.js mesh geometry; THE Backend SHALL NOT expose or serve any pre-computed GDSII_Mesh endpoint.
6. IF the supplied GDSII_Mesh data is malformed or fails to parse, THEN THE Visualization_Pane SHALL display an error message indicating the data could not be loaded and provide a retry/reload option, without crashing or rendering a blank scene.

### Requirement 4: 2D Gate-Level Schematic Viewer

**User Story:** As a chip designer, I want to see a gate-level schematic after synthesis, so that I can understand the logical structure of the synthesized circuit.

#### Acceptance Criteria

1. WHEN the Synthesis_Tool completes successfully and produces a netlist containing at least one gate, THE Visualization_Pane SHALL render the resulting Netlist as an interactive 2D gate-level schematic using the yosys2digitaljs converter and DigitalJS renderer within 5 seconds for netlists of up to 10,000 gates.
2. WHEN the 2D schematic is rendered, THE Visualization_Pane SHALL allow the user to pan in any direction and zoom between 25% and 400% of the schematic's default scale.
3. WHEN a user clicks the view toggle button, THE Visualization_Pane SHALL switch between the 3D physical layout view and the 2D schematic view within 1 second.
4. WHEN a user selects the split-view option, THE Visualization_Pane SHALL display both the 3D layout and 2D schematic horizontally adjacent with equal width within the center pane.
5. IF the yosys2digitaljs conversion or DigitalJS rendering fails, THEN THE Visualization_Pane SHALL display an error message indicating the rendering failure reason and retain the previously displayed view if one exists.
6. IF the Synthesis_Tool completes successfully but produces an empty netlist containing zero gates, THEN THE Visualization_Pane SHALL display a message indicating that no gates are available to visualize.

### Requirement 5: Chat Interface with Vibe Mode and Spec Mode

**User Story:** As a user, I want to interact with the AI agent through a chat interface with different complexity modes, so that both non-engineers and engineers can use the tool effectively.

#### Acceptance Criteria

1. THE Chat_Interface SHALL provide a text input field with a maximum length of 2000 characters and a scrollable message list retaining up to the most recent 500 messages, displaying user messages, agent responses, and agent status updates as visually distinct message bubbles.
2. WHEN the user selects Vibe_Mode, THE Chat_Interface SHALL present a simplified interface with only a text input and streaming agent output, hiding advanced configuration controls.
3. WHEN the user selects Spec_Mode, THE Chat_Interface SHALL display additional controls for clock period constraint (numeric input accepting integers from 1 to 100,000 nanoseconds), standard cell library selection (dropdown), and manual trigger buttons for lint, simulation, and synthesis steps.
4. IF the user enters a clock period value that is non-numeric or outside the range of 1 to 100,000, THEN THE Chat_Interface SHALL reject the input and display an inline error message indicating the acceptable range.
5. THE Chat_Interface SHALL stream the agent's thought process and tool call results to the message list within 500 milliseconds of receipt via WebSocket.
6. IF the WebSocket connection is lost, THEN THE Chat_Interface SHALL display a connection-lost indicator to the user and attempt to reconnect automatically at 5-second intervals for up to 5 attempts, disabling the text input until the connection is restored.
7. WHEN the Agent_Orchestrator calls the ask_user tool, THE Chat_Interface SHALL display the question to the user, visually distinguish it from regular messages, and pause agent execution until the user submits a response.
8. WHEN the Chat_Interface loads for the first time, THE Chat_Interface SHALL default to Vibe_Mode.

### Requirement 6: Agent and Manual Execution Mode Toggle

**User Story:** As an engineer, I want to toggle between autonomous agent execution and manual step-by-step control, so that I can intervene at specific pipeline stages when needed.

#### Acceptance Criteria

1. THE Chat_Interface SHALL provide a toggle control to switch between Agent_Mode and Manual_Mode, defaulting to Agent_Mode on initial load.
2. WHILE the system is in Agent_Mode, THE Agent_Orchestrator SHALL proceed through lint, simulation, and synthesis steps autonomously without waiting for user confirmation between steps.
3. WHILE the system is in Manual_Mode, THE Agent_Orchestrator SHALL pause after each pipeline step and display results in the Chat_Interface, waiting for the user to confirm before proceeding to the next step.
4. WHEN the user switches from Agent_Mode to Manual_Mode mid-execution, THE Agent_Orchestrator SHALL complete the currently running step and then pause before the next step.
5. WHEN the user switches from Manual_Mode to Agent_Mode mid-execution, THE Agent_Orchestrator SHALL resume autonomous execution from the current pipeline position without re-running completed steps.
6. IF a pipeline step fails while in Agent_Mode, THEN THE Agent_Orchestrator SHALL automatically switch to Manual_Mode, present the error to the user, and wait for user guidance before continuing.

### Requirement 7: WebSocket Real-Time Communication

**User Story:** As a user, I want real-time streaming of agent updates, so that I can observe the agent's progress without page refreshes.

#### Acceptance Criteria

1. THE Backend SHALL expose a WebSocket endpoint at /ws that accepts connections from the Frontend.
2. WHEN the Agent_Orchestrator produces an update (agent thinking, tool call initiated, tool result received, code generated, error encountered), THE Backend SHALL send a JSON message to the connected WebSocket client within 100 milliseconds of the event occurring.
3. WHEN the WebSocket connection is lost, THE Frontend SHALL attempt to reconnect with exponential backoff (starting at 1 second, maximum 30 seconds, maximum 10 attempts) and display a connection status indicator showing one of: "connected", "reconnecting", or "disconnected".
4. THE WebSocket message format SHALL include a type field (one of: "thinking", "tool_call", "tool_result", "code_update", "error", "status", "finish") and a corresponding payload field.
5. IF the Frontend reconnects after a disconnection, THEN THE Backend SHALL deliver any messages produced during the disconnection period that are less than 5 minutes old, in chronological order, before sending new live messages.
6. IF the Frontend fails to reconnect after the maximum number of attempts (10), THEN THE Frontend SHALL display a persistent "disconnected" indicator and provide a manual reconnect action.

### Requirement 8: LLM Integration via GMI Cloud MaaS

**User Story:** As a system, I want to call LLM models through GMI Cloud's Models-as-a-Service API, so that the agent can generate Verilog and make tool-calling decisions.

#### Acceptance Criteria

1. THE GMI_MaaS_Client SHALL use the OpenAI Python SDK configured with base_url from the GMI_MAAS_BASE_URL environment variable, api_key from the GMI_MAAS_API_KEY environment variable, and model identifier from the GMI_MAAS_MODEL environment variable.
2. IF the GMI_MAAS_BASE_URL, GMI_MAAS_API_KEY, or GMI_MAAS_MODEL environment variable is missing or empty at initialization, THEN THE GMI_MaaS_Client SHALL raise a configuration error indicating which variable is missing and SHALL NOT attempt any API requests.
3. WHEN the Agent_Orchestrator requires an LLM decision, THE GMI_MaaS_Client SHALL send a chat completion request with function/tool definitions for all Agent_Orchestrator tools (write_verilog, run_lint, generate_testbench, run_simulation, run_synthesis, read_file, ask_user, update_plan, finish) and a per-request timeout of 60 seconds.
4. IF the GMI_MaaS_Client receives a rate limit response (HTTP 429), THEN THE Agent_Orchestrator SHALL retry the request after the duration specified in the Retry-After header (or 5 seconds if the header is absent), up to a maximum of 3 retries.
5. IF the GMI_MaaS_Client receives a non-retryable error (HTTP 4xx excluding 429, or HTTP 5xx after 3 retries), THEN THE Agent_Orchestrator SHALL send an error message to the Frontend via WebSocket indicating the HTTP status code and failure reason, and halt the current agent execution.
6. IF the GMI_MaaS_Client does not receive a response within 60 seconds, THEN THE Agent_Orchestrator SHALL treat the request as failed, retry up to 3 times, and if all retries are exhausted, send a timeout error message to the Frontend via WebSocket and halt execution.

### Requirement 9: Agent Orchestrator Loop

**User Story:** As a system, I want an LLM-driven agent loop that autonomously calls tools until the design task is complete, so that chip designs are produced end-to-end from a single prompt.

#### Acceptance Criteria

1. WHEN the Backend receives a user prompt via WebSocket, THE Agent_Orchestrator SHALL initiate a chat completion request to the LLM with the system prompt, conversation history (up to the most recent 200 messages), and available tool definitions.
2. WHEN the LLM response contains tool_calls, THE Agent_Orchestrator SHALL execute each requested tool sequentially in the order received, append each tool result to the conversation, and upon completing all tool calls make another chat completion request.
3. WHEN the LLM calls the finish tool, THE Agent_Orchestrator SHALL send the final summary and all artifacts (Verilog code, Netlist JSON, PPA_Metrics) to the Frontend and stop the loop.
4. IF the Agent_Orchestrator executes more than the configured tool-call ceiling (AGENT_MAX_TOOL_CALLS, default 60) in a single prompt-run without calling finish, THEN THE Agent_Orchestrator SHALL send a warning to the Frontend and invoke the ask_user tool requesting guidance from the user rather than continuing to loop.
5. THE Agent_Orchestrator SHALL stream each intermediate result (lint output, simulation pass/fail, synthesis stats) to the Frontend within 2 seconds of the result becoming available.
6. IF a tool execution does not complete within the configured agent tool timeout (AGENT_TOOL_TIMEOUT_SECONDS, default 180 seconds) or returns an error, THEN THE Agent_Orchestrator SHALL append a result indicating the tool name and failure/timeout reason to the conversation, and make another chat completion request so the LLM can decide how to proceed.
7. IF a chat completion request to the LLM fails after 3 retry attempts (each with exponential backoff), THEN THE Agent_Orchestrator SHALL send an error message to the Frontend indicating the LLM service is unavailable and pause the loop until the user re-sends a prompt.

### Requirement 10: Verilator Lint Tool

**User Story:** As an agent, I want to lint Verilog code for syntax errors and synthesizability issues, so that errors are caught before simulation.

#### Acceptance Criteria

1. WHEN the Lint_Tool is invoked with a filename, THE Lint_Tool SHALL execute Verilator in lint-only mode (verilator --lint-only) on the specified Verilog file and return a result containing a status field, a diagnostic output field, and the filename that was checked.
2. WHEN Verilator reports zero errors and zero warnings, THE Lint_Tool SHALL return a result with status "clean" and an empty diagnostic output field.
3. WHEN Verilator reports errors or warnings, THE Lint_Tool SHALL return a result with status "error" and include the diagnostic output from Verilator containing file path, line number, and error description, truncated to a maximum of 10,000 characters if the output exceeds that length.
4. IF the specified file does not exist, THEN THE Lint_Tool SHALL return an error indicating the file was not found without invoking Verilator.
5. IF the specified file does not have a .v or .sv extension, THEN THE Lint_Tool SHALL return an error indicating an unsupported file type.
6. IF Verilator is not available on the system PATH or fails to start, THEN THE Lint_Tool SHALL return an error indicating that the linting tool is unavailable.
7. IF execution of Verilator exceeds the configured lint timeout (LINT_TIMEOUT_SECONDS, default 30 seconds), THEN THE Lint_Tool SHALL terminate the Verilator process and return a timeout result; this timeout result is fed back to the agent as a normal tool result for the agent to act on, rather than aborting the run.

### Requirement 11: Simulation Tool (Icarus Verilog + cocotb)

**User Story:** As an agent, I want to run cocotb Python testbenches against Verilog designs, so that functional correctness is verified through simulation.

#### Acceptance Criteria

1. WHEN the Simulation_Tool is invoked with a Verilog design file (.v) and a cocotb Python testbench file (.py), THE Simulation_Tool SHALL execute the simulation using Icarus Verilog as the simulator with cocotb as the testbench framework.
2. WHEN all cocotb test cases pass, THE Simulation_Tool SHALL return a result indicating pass status with the count of passed tests and the simulation standard output log truncated to a maximum of 50,000 characters.
3. WHEN one or more cocotb test cases fail, THE Simulation_Tool SHALL return a result indicating fail status with the names and failure messages of each failed test, each failure message truncated to a maximum of 2,000 characters.
4. IF the Verilog design file contains syntax errors preventing compilation, THEN THE Simulation_Tool SHALL return the Icarus Verilog compiler error output truncated to a maximum of 10,000 characters.
5. IF the cocotb testbench file contains Python errors preventing execution (including import errors, syntax errors, or runtime exceptions during test collection), THEN THE Simulation_Tool SHALL return the Python error traceback truncated to a maximum of 5,000 characters.
6. IF the specified design file or testbench file does not exist or is not readable, THEN THE Simulation_Tool SHALL return an error indicating which file could not be found or accessed, without attempting simulation.
7. WHEN execution begins, THE Simulation_Tool SHALL complete within the configured simulation timeout (SIM_TIMEOUT_SECONDS, default 120 seconds); IF execution exceeds that timeout, THEN THE Simulation_Tool SHALL terminate the simulation process and return a timeout result indicating the configured limit was exceeded; this timeout result is fed back to the agent as a normal tool result for the agent to act on, rather than aborting the run.

### Requirement 12: Synthesis Tool (Yosys)

**User Story:** As an agent, I want to synthesize Verilog designs into gate-level netlists, so that I can produce schematics and PPA metrics.

#### Acceptance Criteria

1. WHEN the Synthesis_Tool is invoked with a Verilog filename, a top module name, and a clock period in nanoseconds (range: 0.1 to 1000.0), THE Synthesis_Tool SHALL execute Yosys with a synthesis script that reads the specified Verilog file, runs `synth -top <module_name>`, and writes the output using the `write_json` command. IF the sky130 high-density Liberty file (located via the SKY130_LIBERTY environment variable) is present, THEN THE Synthesis_Tool SHALL map the design to real sky130 standard cells using `dfflibmap -liberty <lib>` followed by `abc -liberty <lib>`; IF the Liberty file is absent, THEN THE Synthesis_Tool SHALL fall back to generic synthesis (`synth -top <module_name>` only) so that the tool still works with zero setup.
2. WHEN synthesis completes successfully, THE Synthesis_Tool SHALL return the JSON netlist content and PPA_Metrics containing: gate count (total number of cells reported by Yosys `stat` command) and estimated critical path delay (clock period divided by the longest combinational path depth in gate levels). WHEN the sky130 Liberty file is present, THE Synthesis_Tool SHALL report real standard-cell gate count and area derived from the mapped cells; WHEN synthesis falls back to generic mapping, THE Synthesis_Tool SHALL report approximate PPA and SHALL indicate that the metrics are approximate.
3. IF the specified Verilog file does not exist or is empty (0 bytes), THEN THE Synthesis_Tool SHALL return an error message indicating the file is missing or empty without invoking Yosys.
4. IF synthesis fails due to Verilog syntax errors or unsynthesizable constructs, THEN THE Synthesis_Tool SHALL return the Yosys stderr output identifying the problematic lines or constructs.
5. THE Synthesis_Tool SHALL complete execution within the configured synthesis timeout (SYNTH_TIMEOUT_SECONDS, default 120 seconds); IF execution exceeds that timeout, THEN THE Synthesis_Tool SHALL terminate the Yosys process and return a timeout result indicating the configured limit was exceeded; this timeout result is fed back to the agent as a normal tool result for the agent to act on, rather than aborting the run.

### Requirement 13: Testbench Generation

**User Story:** As an agent, I want to generate cocotb Python testbenches from a verification plan, so that designs are tested against specified scenarios.

#### Acceptance Criteria

1. WHEN the Agent_Orchestrator generates a testbench, THE Agent_Orchestrator SHALL first produce a structured verification plan listing test scenarios including input stimulus descriptions, expected outputs, and edge cases.
2. THE Agent_Orchestrator SHALL generate cocotb Python testbenches based on provided templates (directed tests, random tests, edge case tests) filled with design-specific logic.
3. THE generated testbenches SHALL import cocotb, use the @cocotb.test() decorator for each test case, and drive/sample DUT signals using cocotb's coroutine-based API.
4. WHEN simulation fails, THE Agent_Orchestrator SHALL investigate the failure and decide whether to modify the Verilog design or the testbench based on the root cause it identifies, then re-run simulation.
5. THE verification plan SHALL include at minimum: directed tests for known input/output pairs, boundary value tests for min/max signal values, and at least one reset behavior test.

### Requirement 14: Verification Pipeline Flow

**User Story:** As a system, I want an agent-driven verification flow that lets the agent decide how to respond to tool results, so that designs are investigated and corrected intelligently rather than by rigid scripted retries.

#### Acceptance Criteria

1. THE Agent_Orchestrator SHALL allow the agent to decide the order of verification steps and how to respond to each result. A typical flow is write Verilog → lint → generate/refine testbench → simulate → synthesize, but this order is NOT rigidly enforced; the agent MAY reorder, repeat, or skip steps as its reasoning dictates.
2. WHEN a tool returns a failure, THE Agent_Orchestrator SHALL investigate the failure and decide whether to fix the Verilog design, fix the testbench, retry, or stop, rather than following a fixed retry count.
3. THE Agent_Orchestrator SHALL NOT enforce a fixed maximum number of per-stage retries; instead, the orchestrator SHALL enforce a single overall safety ceiling on the total number of tool calls per prompt-run, configurable via AGENT_MAX_TOOL_CALLS (default 60).
4. WHEN the total tool calls in a prompt-run exceed AGENT_MAX_TOOL_CALLS, THE Agent_Orchestrator SHALL send a warning to the Frontend and invoke the ask_user tool to ask the user how to proceed, rather than continuing to loop indefinitely.
5. WHEN the agent determines that the design is verified (lint clean and simulation passing) and synthesis has produced results, THE Agent_Orchestrator SHALL return the complete results (code, netlist, PPA_Metrics) to the Frontend.
6. WHEN a tool fails, THE Agent_Orchestrator SHALL read the tool's error output and reason about the root cause, classifying the failure as one of: (a) a Verilog design bug, (b) a testbench bug, or (c) a toolchain/environment problem (for example, a missing binary, a crash unrelated to the design, or a timeout). For (a) and (b) the agent SHALL attempt an appropriate fix and re-run; for (c) the agent SHALL stop and report the issue to the user, quoting the relevant error output, instead of blindly retrying.

### Requirement 15: Plan Panel and Agent Reasoning Display

**User Story:** As a user, I want to see the agent's step-by-step plan and reasoning, so that I understand what it intends to do and can follow its progress.

#### Acceptance Criteria

1. THE Agent_Orchestrator SHALL declare a step-by-step plan up front by calling the update_plan tool, and THE Chat_Interface SHALL render that plan as a Plan_Panel checklist card, where each step shows a title and a status of pending, in_progress, or completed. No emojis SHALL be used.
2. WHEN the agent begins working on a step, THE Agent_Orchestrator SHALL update that step's status to in_progress via update_plan, and THE Plan_Panel SHALL reflect the new status.
3. WHEN the agent finishes a step, THE Agent_Orchestrator SHALL update that step's status to completed via update_plan, and THE Plan_Panel SHALL reflect the new status.
4. THE Agent_Orchestrator SHALL write out its reasoning as chat messages in the Chat_Interface as it works.
5. WHEN the agent revises its plan, THE Agent_Orchestrator SHALL send an updated plan via update_plan, and THE Plan_Panel SHALL replace the displayed checklist with the revised steps.

### Requirement 16: Docker Container Deployment on GMI AgentBox

**User Story:** As a deployment operator, I want the backend packaged as a Docker container with all required tools, so that it runs on GMI Cloud AgentBox without additional configuration.

#### Acceptance Criteria

1. THE Backend Docker image SHALL be based on Ubuntu 22.04 and include Yosys, Verilator, Icarus Verilog, Python 3, cocotb, the FastAPI application, and the sky130 high-density Liberty file (a single `.lib`) referenced via the SKY130_LIBERTY environment variable for real standard-cell synthesis.
2. THE Backend Docker container SHALL expose port 8080 and run uvicorn bound to 0.0.0.0:8080 serving the FastAPI application, and SHALL respond to HTTP requests within 30 seconds of container start.
3. IF the GMI_MAAS_BASE_URL or GMI_MAAS_API_KEY environment variable is not set at startup, THEN THE Backend SHALL fail to start and log an error message indicating which required environment variable is missing.
4. THE Backend Docker container SHALL include a health-check endpoint (GET /api/health) that returns a 200 status code when the application is ready to serve requests.

### Requirement 17: Frontend Deployment

**User Story:** As a deployment operator, I want the frontend deployed as a static site independent of the backend, so that it loads quickly and costs nothing to host.

#### Acceptance Criteria

1. THE Frontend SHALL be built as a static single-page application using React with Vite, producing only static assets (HTML, CSS, JavaScript) that require no server-side runtime and are directly deployable to Vercel or Netlify without custom server configuration.
2. THE Frontend SHALL configure the Backend WebSocket URL and API base URL through environment variables (VITE_WS_URL, VITE_API_URL) set at build time.
3. IF the environment variables VITE_WS_URL or VITE_API_URL are not set at build time, THEN THE Frontend build process SHALL fail with an error message indicating which variable is missing.
4. IF the Frontend is built with production environment variables, THEN THE Frontend SHALL use the GMI AgentBox public URL values from VITE_WS_URL and VITE_API_URL for WebSocket and REST API communication.
5. IF the Frontend cannot establish a connection to the Backend WebSocket or REST API within 10 seconds, THEN THE Frontend SHALL display a user-visible message indicating the connection failure and retry the connection up to 3 times with a 5-second interval between attempts.

### Requirement 18: Single-Session Constraint

**User Story:** As a system, I want to support a single active design session at a time, so that resource contention is avoided within the hackathon container.

#### Acceptance Criteria

1. THE Backend SHALL maintain state for at most one active design session at a time.
2. IF a new WebSocket connection is established while an existing session is active, THEN THE Backend SHALL cancel any in-progress operations on the previous session, close the previous WebSocket connection with a message indicating session displacement, and initialize a new session for the incoming connection.
3. THE Backend SHALL store all working files (Verilog sources, testbenches, netlists) in a temporary workspace directory.
4. WHEN a new session begins, THE Backend SHALL delete all files from the previous session's workspace directory before creating any new working files, ensuring no artifacts from the prior session remain.
5. IF the Backend fails to clear the previous workspace directory, THEN THE Backend SHALL refuse to start the new session and SHALL send an error message indicating the workspace could not be prepared.

> **Spec revision note:** Requirement 19 (Design Complexity Constraint / 1000-gate cap) was intentionally removed. The system no longer imposes a gate-count limit; the agent-driven loop and the AGENT_MAX_TOOL_CALLS safety ceiling (Requirement 14) govern run length instead.

### Requirement 20: GDSII Mesh Data Format

**User Story:** As a frontend developer, I want a defined JSON schema for 3D chip layouts, so that the renderer can parse and display any GDSII_Mesh supplied to it consistently.

#### Acceptance Criteria

1. THE GDSII_Mesh JSON format SHALL contain an array of layer objects, each with a name (string, maximum 64 characters), color (6-character hex string prefixed with #), z_height (number in micrometers representing the layer's vertical position), thickness (number in micrometers representing the extrusion depth, minimum 0.01), and polygons (array of polygon objects where each polygon is an array of [x, y] coordinate pairs in micrometers, with a minimum of 3 vertices per polygon and a maximum of 10,000 polygons per layer).
2. WHEN the Frontend parses a valid GDSII_Mesh JSON file, THE Frontend SHALL generate one Three.js ExtrudeGeometry mesh per layer, extruded to the layer's specified thickness, positioned at the specified z_height on the vertical axis, and rendered with the specified color.
3. IF the Frontend receives a GDSII_Mesh JSON file that is malformed or missing any required field (name, color, z_height, thickness, or polygons), THEN THE Frontend SHALL reject the file without rendering and display an error message indicating which field is missing or invalid.
