"""Agent Orchestrator: the LLM-driven tool-calling loop.

The :class:`AgentOrchestrator` drives an autonomous chip-design session. Given a
user prompt it repeatedly asks the LLM (via :class:`MaaSClient`) what to do next,
executes the tools the LLM requests, feeds the results back into the conversation,
and streams every intermediate step to the frontend through an injected ``emit``
callback. The loop ends when the LLM calls the ``finish`` tool (or stops requesting
tools), when the LLM service is unavailable after retries, or when the user steps in.

Transport is abstracted: the orchestrator never touches a WebSocket directly. It is
handed an async ``emit`` callable that delivers :class:`ServerMessage` objects, so the
WebSocket handler (task 6.1) can wire it without the orchestrator knowing how messages
reach the browser.

This module implements the *core* loop. It is deliberately factored so that the
pieces slot together cleanly:

* ``_build_system_prompt`` — frames the role, tools, and plan protocol.
* ``_process_tool_calls`` / ``_emit_status_for_tool`` — single-tool dispatch with
  status streaming; the loop is fully LLM-driven (no fixed order, no retry limit).
* ``execution_mode`` state and ``pause_for_user`` — the Agent/Manual pausing behavior
  builds on these hooks.
* ``execute_tool`` — dispatches a single tool call to its wrapper.

Two pieces of pure logic are factored out for property testing:
:func:`build_llm_messages` (conversation history truncation, Property 13) and the
sequential, result-appending tool loop in :meth:`_process_tool_calls` (Property 14).

Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7
"""

from __future__ import annotations

import asyncio
import json
import os
from collections.abc import Awaitable, Callable

from maas_client import MaaSClient
from models import (
    AskUserPayload,
    ChatMode,
    CodeUpdatePayload,
    ErrorPayload,
    ExecutionMode,
    FinishPayload,
    Layout3DPayload,
    PipelineStage,
    PlanPayload,
    PlanStepModel,
    ServerMessage,
    StageState,
    StatusPayload,
    ThinkingPayload,
    ToolCallPayload,
    ToolResult,
    ToolResultPayload,
)
from session import SessionManager
from tools.file_ops import PathTraversalError, read_file, resolve_safe_path, write_verilog
from tools.layout import run_layout
from tools.lint import run_lint
from tools.simulation import run_simulation
from tools.synthesis import run_synthesis

#: Async callback used to deliver a ServerMessage to the frontend. Injected so the
#: transport (WebSocket) stays out of the orchestrator.
EmitCallback = Callable[[ServerMessage], Awaitable[None]]


# --- Tool definitions sent to the LLM (design.md "Agent Tool Definitions") ---

TOOL_DEFINITIONS: list[dict] = [
    {
        "type": "function",
        "function": {
            "name": "update_plan",
            "description": "Declare or update your step-by-step plan for the user. Call this FIRST with your planned steps, and again whenever a step's status changes. Keep exactly one step in_progress at a time and mark steps completed as you finish them.",
            "parameters": {
                "type": "object",
                "properties": {
                    "steps": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "title": {"type": "string"},
                                "status": {
                                    "type": "string",
                                    "enum": ["pending", "in_progress", "completed"],
                                },
                            },
                            "required": ["title", "status"],
                        },
                    }
                },
                "required": ["steps"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "write_verilog",
            "description": "Write or overwrite a Verilog source file.",
            "parameters": {
                "type": "object",
                "properties": {
                    "filename": {
                        "type": "string",
                        "description": "Filename with .v extension",
                    },
                    "content": {
                        "type": "string",
                        "description": "Complete Verilog source code",
                    },
                },
                "required": ["filename", "content"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "run_lint",
            "description": "Run Verilator lint-only on a Verilog file.",
            "parameters": {
                "type": "object",
                "properties": {"filename": {"type": "string"}},
                "required": ["filename"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "generate_testbench",
            "description": (
                "Write a cocotb Python testbench file. Call this only after you have "
                "stated a structured verification plan covering directed tests "
                "(known input/output pairs), boundary value tests (min/max signal "
                "values), and at least one reset behavior test. The content MUST "
                "import cocotb, define one @cocotb.test() coroutine per scenario, and "
                "drive/sample DUT signals using cocotb's coroutine API "
                "(await Timer/RisingEdge, dut.<signal>.value)."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "filename": {
                        "type": "string",
                        "description": "Python file with .py extension",
                    },
                    "content": {
                        "type": "string",
                        "description": (
                            "Complete cocotb testbench code: imports cocotb, one "
                            "@cocotb.test() per scenario (directed, boundary, reset), "
                            "driving/sampling DUT signals via cocotb's coroutine API."
                        ),
                    },
                },
                "required": ["filename", "content"],
            },
        },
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
                    "testbench_file": {"type": "string"},
                },
                "required": ["design_file", "testbench_file"],
            },
        },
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
                    "clock_period": {
                        "type": "number",
                        "description": "Clock period in nanoseconds",
                    },
                },
                "required": ["filename", "top_module", "clock_period"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "run_layout",
            "description": "Generate a real physical chip layout (place-and-route with OpenROAD + the sky130 PDK) from a synthesized Verilog design, and produce a 3D layout for the user to view. Call this AFTER synthesis succeeds, using the same top module.",
            "parameters": {
                "type": "object",
                "properties": {
                    "filename": {"type": "string"},
                    "top_module": {"type": "string"},
                },
                "required": ["filename", "top_module"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "read_file",
            "description": "Read contents of a file in the workspace.",
            "parameters": {
                "type": "object",
                "properties": {"filename": {"type": "string"}},
                "required": ["filename"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "ask_user",
            "description": "Ask the user a question and wait for their response.",
            "parameters": {
                "type": "object",
                "properties": {"question": {"type": "string"}},
                "required": ["question"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "finish",
            "description": "Signal that the design task is complete. Include summary.",
            "parameters": {
                "type": "object",
                "properties": {
                    "summary": {
                        "type": "string",
                        "description": "Summary of what was accomplished",
                    }
                },
                "required": ["summary"],
            },
        },
    },
]


# --- Pure helper: conversation history truncation (Property 13, task 5.2) ---


def build_llm_messages(
    system_message: dict,
    history: list[dict],
    max_history: int = 200,
) -> list[dict]:
    """Assemble the message list sent to the LLM.

    The result is the system prompt followed by at most the ``max_history`` most
    recent conversation messages, preserving chronological order. For a history of
    length N this yields ``min(N, max_history)`` history messages.

    This is a pure, side-effect-free function so it can be exercised directly by the
    conversation-history-truncation property test.

    Validates: Requirements 9.1 (Property 13)
    """
    if max_history <= 0:
        recent = []
    elif len(history) > max_history:
        recent = history[-max_history:]
    else:
        recent = list(history)

    # Truncation guard: the most-recent-N slice can begin in the middle of a
    # tool-call group, leaving an orphaned ``role:"tool"`` message whose parent
    # assistant turn (carrying ``tool_calls``) was cut off. OpenAI-compatible
    # providers reject that sequence with HTTP 400 ("a tool message must be a
    # response to a preceding assistant message with tool_calls"). Drop any
    # leading orphaned tool messages so the window always starts on a valid turn.
    start = 0
    while start < len(recent) and recent[start].get("role") == "tool":
        start += 1
    recent = recent[start:]

    return [system_message, *recent]


# --- Testbench generation guidance (task 5.10) ---------------------------------

#: Verification-plan + cocotb authoring guidance injected into the system prompt so
#: the LLM produces a structured plan before, and well-formed cocotb tests at, the
#: ``generate_testbench`` stage (Requirement 13). It mandates the three required test
#: classes (directed, boundary, reset), the cocotb structure (``@cocotb.test()``
#: coroutines using the coroutine-based API), and reiterates the fix-the-design (not
#: the testbench) policy on simulation failure.
TESTBENCH_GUIDANCE: str = (
    "Testbench generation (cocotb):\n"
    "- BEFORE calling generate_testbench, state a structured verification plan in "
    "your reasoning. The plan MUST list, for every scenario, the input stimulus, the "
    "expected output, and any edge case it exercises, and it MUST include at minimum: "
    "(a) directed tests for known input/output pairs, (b) boundary value tests for "
    "the minimum and maximum values of each relevant signal, and (c) at least one "
    "reset behavior test that asserts reset and checks the design returns to its "
    "defined initial state.\n"
    "- Then call generate_testbench with a complete cocotb Python file that: imports "
    "cocotb (and cocotb.triggers such as Timer, RisingEdge/FallingEdge, and "
    "cocotb.clock.Clock when the design is clocked); defines one coroutine per "
    "scenario decorated with @cocotb.test(); drives inputs via dut.<signal>.value = "
    "<value> and samples outputs via dut.<signal>.value; advances time with the "
    "coroutine API (await Timer(...), await RisingEdge(dut.clk), etc.); and asserts "
    "each expected output, raising an assertion failure on mismatch so the simulation "
    "reports the failing scenario.\n"
    "- Map the verification plan one-to-one onto @cocotb.test() coroutines so every "
    "directed, boundary, and reset scenario in the plan has a corresponding test.\n"
    "- If run_simulation reports a failure, the bug is in the DESIGN: fix the Verilog "
    "with write_verilog and re-run run_simulation. Do NOT weaken, edit, or delete the "
    "testbench to make a failing test pass.\n\n"
)


# --- Execution mode pausing (task 5.7) ------------------------------------------

#: Pipeline-stage tools after which Manual_Mode pauses for user confirmation. These
#: are the verification stages surfaced in the status bar (lint, simulation,
#: synthesis); non-stage tools (``write_verilog``, ``read_file``, ...) never trigger a
#: confirmation pause.
PAUSING_STAGES: frozenset[str] = frozenset({"run_lint", "run_simulation", "run_synthesis"})


def should_pause_after_step(tool_name: str, execution_mode: ExecutionMode) -> bool:
    """Return whether the orchestrator should pause after a completed pipeline step.

    This is the decision behind Property 7, factored out as pure logic so it is
    trivially testable: in Agent_Mode the orchestrator proceeds autonomously and
    SHALL never pause; in Manual_Mode it SHALL pause after each pipeline-stage tool
    (:data:`PAUSING_STAGES`) to await the user's confirmation before continuing.

    Pure and side-effect free.

    Validates: Requirements 6.2, 6.3 (Property 7)
    """
    if execution_mode != "manual":
        return False
    return tool_name in PAUSING_STAGES


class AgentOrchestrator:
    """LLM-driven tool-calling loop.

    Args:
        maas_client: Client used to make chat completion requests (with its own
            internal retry handling for 429/5xx/timeout).
        session_manager: Owns the workspace directory; file-based tools are routed
            through :meth:`SessionManager.get_workspace_path`.
        emit: Async callback that delivers a :class:`ServerMessage` to the frontend.
            Keeping the transport abstract lets the WebSocket handler wire it later.
        tool_definitions: Tool/function schema sent to the LLM. Defaults to
            :data:`TOOL_DEFINITIONS`.
    """

    #: Maximum conversation messages (excluding system prompt) sent to the LLM.
    MAX_HISTORY: int = 200
    #: Safety ceiling: maximum TOTAL tool calls per prompt-run before guidance is
    #: requested (Requirement 9.4). Read from env AGENT_MAX_TOOL_CALLS (default 60).
    MAX_TOOL_CALLS: int = int(os.getenv("AGENT_MAX_TOOL_CALLS", "60"))
    #: Per-tool execution backstop timeout in seconds (Requirement 9.6). Read from env
    #: AGENT_TOOL_TIMEOUT_SECONDS (default 180).
    TOOL_TIMEOUT_SECONDS: float = float(os.getenv("AGENT_TOOL_TIMEOUT_SECONDS", "180"))

    #: Tool names that map onto a visible pipeline stage for status streaming.
    _TOOL_STAGES: dict[str, PipelineStage] = {
        "run_lint": "lint",
        "run_simulation": "simulation",
        "run_synthesis": "synthesis",
    }

    #: Tool result statuses that count as a successful stage outcome.
    _SUCCESS_STATUSES: frozenset[str] = frozenset({"success", "clean"})

    def __init__(
        self,
        maas_client: MaaSClient,
        session_manager: SessionManager,
        emit: EmitCallback,
        *,
        tool_definitions: list[dict] | None = None,
    ) -> None:
        self.maas_client = maas_client
        self.session_manager = session_manager
        self.emit = emit
        self.tool_definitions = tool_definitions if tool_definitions is not None else TOOL_DEFINITIONS

        # Session state (reset on each run()).
        self.mode: ChatMode = "vibe"
        self.execution_mode: ExecutionMode = "agent"
        self.clock_period: float | None = None
        self._history: list[dict] = []
        self._tool_call_count: int = 0
        self._tool_call_limit: int = self.MAX_TOOL_CALLS
        self._finished: bool = False
        self._artifacts: dict = {}
        self._user_response_future: asyncio.Future[str] | None = None
        #: Pending Manual_Mode step-confirmation future (task 5.7). Resolved by the
        #: WebSocket handler via :meth:`deliver_confirmation` when a ``confirm_step``
        #: message arrives, or short-circuited to ``True`` when the user switches back
        #: to Agent_Mode mid-pause (Requirement 6.5).
        self._confirmation_future: asyncio.Future[bool] | None = None

    # --- Public API -----------------------------------------------------------

    async def run(
        self,
        prompt: str,
        mode: ChatMode,
        execution_mode: ExecutionMode,
        clock_period: float | None = None,
    ) -> None:
        """Start the agent loop for a single user prompt.

        Builds the system prompt, seeds the conversation with the user prompt, and
        enters the LLM loop. Streams all intermediate results via ``emit``. Returns
        when the LLM finishes, stops requesting tools, the LLM service is
        unavailable, or the loop is otherwise paused.

        Requirements: 9.1, 9.2, 9.3
        """
        self.mode = mode
        self.execution_mode = execution_mode
        self.clock_period = clock_period
        self._tool_call_count = 0
        self._tool_call_limit = self.MAX_TOOL_CALLS
        self._finished = False
        self._artifacts = {}
        self._confirmation_future = None

        self._append_user_message(prompt)
        await self._run_loop()

    async def execute_tool(self, tool_name: str, args: dict) -> ToolResult:
        """Dispatch a single tool call to its wrapper and return a structured result.

        Filenames are routed through the session workspace: file-content tools
        (``write_verilog``, ``generate_testbench``, ``read_file``) receive the
        workspace root and sandbox themselves; path-taking tools (``run_lint``,
        ``run_simulation``, ``run_synthesis``) receive a sandbox-resolved absolute
        path. ``finish`` and ``ask_user`` are handled by the loop, not here.

        Requirements: 9.2
        """
        workspace_root = self.session_manager.get_workspace_path()

        try:
            if tool_name == "write_verilog":
                return await write_verilog(
                    args["filename"], args["content"], workspace_root=workspace_root
                )
            if tool_name == "generate_testbench":
                # A cocotb testbench is a plain text Python file in the workspace.
                # The structured verification plan (directed + boundary + reset tests)
                # and well-formed cocotb content are driven by the system-prompt
                # guidance (TESTBENCH_GUIDANCE) and the tool schema; here we persist
                # the authored testbench to the sandboxed workspace (task 5.10).
                return await write_verilog(
                    args["filename"], args["content"], workspace_root=workspace_root
                )
            if tool_name == "read_file":
                return await read_file(args["filename"], workspace_root=workspace_root)
            if tool_name == "run_lint":
                return await run_lint(self._resolve_workspace_file(args["filename"]))
            if tool_name == "run_simulation":
                return await run_simulation(
                    self._resolve_workspace_file(args["design_file"]),
                    self._resolve_workspace_file(args["testbench_file"]),
                )
            if tool_name == "run_synthesis":
                return await run_synthesis(
                    self._resolve_workspace_file(args["filename"]),
                    args["top_module"],
                    args["clock_period"],
                )
            if tool_name == "run_layout":
                return await run_layout(
                    self._resolve_workspace_file(args["filename"]),
                    args["top_module"],
                )
        except PathTraversalError as exc:
            return ToolResult(status="error", output=f"Invalid filename: {exc}")
        except KeyError as exc:
            return ToolResult(
                status="error",
                output=f"Missing required argument {exc} for tool '{tool_name}'.",
            )

        return ToolResult(status="error", output=f"Unknown tool: '{tool_name}'.")

    async def pause_for_user(self, question: str) -> str:
        """Emit an ``ask_user`` message and await the user's reply.

        Creates a future the WebSocket handler resolves via
        :meth:`resolve_user_response` when the user submits an answer, then returns
        that answer. Requirement 5.7 / 9.4.
        """
        await self._emit_ask_user(question)
        loop = asyncio.get_event_loop()
        self._user_response_future = loop.create_future()
        try:
            return await self._user_response_future
        finally:
            self._user_response_future = None

    def resolve_user_response(self, text: str) -> None:
        """Resolve a pending :meth:`pause_for_user` with the user's reply.

        Called by the WebSocket handler when a ``user_response`` message arrives.
        No-op if the agent is not currently waiting for input.
        """
        future = self._user_response_future
        if future is not None and not future.done():
            future.set_result(text)

    # --- Execution mode (Agent vs Manual, task 5.7) ---------------------------

    def set_execution_mode(self, execution_mode: ExecutionMode) -> None:
        """Set the execution mode, taking effect at the next pause decision.

        The mode can be changed mid-run (e.g. the WebSocket handler relays a toggle
        from the frontend). The currently running step always completes because the
        Agent/Manual pause decision is evaluated only *after* a step finishes
        (Requirement 6.4): switching to Manual_Mode therefore pauses before the next
        step rather than interrupting the current one.

        Switching to Agent_Mode while the orchestrator is paused awaiting a
        confirmation resolves that pending pause as "proceed", so autonomous
        execution resumes from the current pipeline position without re-running
        completed steps (Requirement 6.5).

        Requirements: 6.1, 6.4, 6.5
        """
        self.execution_mode = execution_mode
        if execution_mode == "agent":
            future = self._confirmation_future
            if future is not None and not future.done():
                future.set_result(True)

    async def pause_for_confirmation(self, stage: str) -> bool:
        """Pause after a Manual_Mode pipeline step until the user confirms.

        Emits a question asking whether to proceed and awaits a boolean resolved by
        the WebSocket handler via :meth:`deliver_confirmation` when a ``confirm_step``
        message arrives (its ``proceed`` payload). Returns the user's decision: the
        loop proceeds to the next step on ``True`` and halts on ``False``.

        Mirrors :meth:`pause_for_user` but for step gating rather than free-text
        answers. Requirement 6.3.
        """
        await self._emit_ask_user(
            f"Manual mode: {stage} finished. Proceed to the next step?"
        )
        loop = asyncio.get_event_loop()
        self._confirmation_future = loop.create_future()
        try:
            return await self._confirmation_future
        finally:
            self._confirmation_future = None

    def deliver_confirmation(self, proceed: bool) -> None:
        """Resolve a pending :meth:`pause_for_confirmation` with the user's choice.

        Called by the WebSocket handler when a ``confirm_step`` message arrives. The
        handler tries this name first among its candidate resolvers
        (``deliver_confirmation``/``submit_confirmation``/...), so providing it wires
        the Manual_Mode gating end to end. No-op if no step is awaiting confirmation.
        """
        future = self._confirmation_future
        if future is not None and not future.done():
            future.set_result(bool(proceed))

    def _should_pause_after(self, tool_name: str) -> bool:
        """Whether to pause after ``tool_name`` given the current execution mode.

        Thin instance wrapper over the pure :func:`should_pause_after_step` decision
        (Property 7) so the loop reads cleanly.
        """
        return should_pause_after_step(tool_name, self.execution_mode)

    # --- Core loop ------------------------------------------------------------

    async def _run_loop(self) -> None:
        """Repeatedly call the LLM and process its tool calls until done."""
        while not self._finished:
            messages = self._build_llm_messages()
            try:
                response = await self.maas_client.chat_completion(
                    messages, tools=self.tool_definitions
                )
            except Exception as exc:  # noqa: BLE001 - surfaced to the frontend
                # Requirement 9.7: LLM unavailable after retries -> error + pause.
                await self._handle_llm_failure(exc)
                return

            message = response.choices[0].message
            await self._handle_assistant_message(message)

            if self._finished:
                break
            if not getattr(message, "tool_calls", None):
                # No tool calls: the LLM produced a plain answer with nothing left
                # to execute. Stop to avoid an empty spin loop.
                break

    async def _handle_assistant_message(self, message) -> None:
        """Record the assistant turn, stream its thinking, and run any tool calls."""
        content = getattr(message, "content", None)
        tool_calls = getattr(message, "tool_calls", None)
        reasoning = self._extract_reasoning(message)

        # Reasoning ("thinking") models (e.g. DeepSeek) return a separate
        # reasoning_content field that MUST be echoed back on the next request,
        # or the provider rejects the follow-up with HTTP 400. Persist it on the
        # assistant turn so it is replayed in build_llm_messages.
        self._append_assistant_message(content, tool_calls, reasoning)

        # Stream the model's reasoning to the chat, then any final content.
        if reasoning:
            await self._emit_thinking(reasoning)
        if content:
            await self._emit_thinking(content)

        if tool_calls:
            self._finished = await self._process_tool_calls(tool_calls)

    @staticmethod
    def _extract_reasoning(message) -> str | None:
        """Return the model's reasoning_content, if the provider sent one.

        OpenAI-compatible "thinking" providers (DeepSeek and friends) expose the
        chain-of-thought as a ``reasoning_content`` field on the assistant
        message. Depending on the SDK version it surfaces either as a direct
        attribute or inside ``model_extra``; check both.
        """
        reasoning = getattr(message, "reasoning_content", None)
        if not reasoning:
            extra = getattr(message, "model_extra", None)
            if isinstance(extra, dict):
                reasoning = extra.get("reasoning_content")
        return reasoning or None

    async def _process_tool_calls(self, tool_calls) -> bool:
        """Execute tool calls sequentially, appending each result to the history.

        Tools run one at a time in the order received: tool *i* fully completes (and
        its result is appended to the conversation) before tool *i+1* begins. The
        loop is fully LLM-driven — every tool result (success OR failure) is fed back
        so the model decides what to do next. There is no fixed order and no retry
        limit.

        Special-cased tools: ``finish`` stops the loop; ``ask_user`` pauses for the
        user; ``update_plan`` emits a plan message and does NOT count against the
        tool-call budget. Every other tool is dispatched with a configurable backstop
        timeout and its result — success or error — is fed back to the LLM.

        Returns ``True`` if ``finish`` was called (signalling the loop to stop).

        Requirements: 9.2, 9.3, 9.4, 9.5, 9.6 (Property 14)
        """
        for tool_call in tool_calls:
            name = tool_call.function.name
            args, parse_error = self._parse_args(tool_call.function.arguments)

            await self._emit_tool_call(name, args)

            if name == "finish":
                await self._handle_finish(args)
                return True

            if name == "update_plan":
                # Plan declaration/update: emit the plan and feed back a short ack.
                # Does NOT count against the tool-call budget.
                result = await self._handle_update_plan(args, parse_error)
                await self._emit_tool_result(name, result)
                self._append_tool_result(tool_call, name, result)
                continue

            self._tool_call_count += 1
            await self._maybe_request_guidance()

            if name == "ask_user":
                # ask_user can block far longer than a tool budget; do not time it out.
                answer = await self.pause_for_user(args.get("question", ""))
                result = ToolResult(status="success", output=answer)
            elif parse_error is not None:
                result = ToolResult(status="error", output=parse_error)
            else:
                result = await self._execute_with_status(name, args)

            await self._emit_tool_result(name, result)
            await self._record_artifacts(name, args, result)
            self._append_tool_result(tool_call, name, result)

            # Requirement 6.3: in Manual_Mode, pause after each pipeline stage and
            # wait for the user to confirm before proceeding. In Agent_Mode this is a
            # no-op and execution continues autonomously (Requirement 6.2, Property 7).
            if self._should_pause_after(name):
                proceed = await self.pause_for_confirmation(name)
                if not proceed:
                    # The user declined to continue; stop the loop and hand control
                    # back. A subsequent prompt re-enters the loop where it left off.
                    return True

        return False

    async def _handle_update_plan(self, args: dict, parse_error: str | None) -> ToolResult:
        """Emit a plan ServerMessage and return a short tool result.

        Each step is assigned an id (``"s0"``, ``"s1"``, ... by index). Malformed
        arguments produce an error result fed back to the LLM rather than raising.
        """
        if parse_error is not None:
            return ToolResult(status="error", output=parse_error)

        raw_steps = args.get("steps")
        if not isinstance(raw_steps, list):
            return ToolResult(
                status="error",
                output="update_plan requires a 'steps' array of {title, status} objects.",
            )

        try:
            steps = [
                PlanStepModel(
                    id=f"s{index}",
                    title=step["title"],
                    status=step["status"],
                )
                for index, step in enumerate(raw_steps)
            ]
        except (KeyError, TypeError) as exc:
            return ToolResult(
                status="error",
                output=f"Invalid plan step: {exc}. Each step needs a title and status.",
            )

        await self._emit_plan(steps)
        return ToolResult(status="success", output="Plan updated.")

    async def _execute_with_status(self, name: str, args: dict) -> ToolResult:
        """Run a tool with status streaming and a backstop timeout guard.

        Emits a ``running`` status for pipeline-stage tools before execution and a
        ``passed``/``failed`` status afterward (Requirement 9.5). Timeouts and
        unexpected errors are converted into an error result so the loop can continue
        (Requirement 9.6).
        """
        stage = self._TOOL_STAGES.get(name)
        if stage is not None:
            await self._emit_status(stage, "running")

        result = await self._execute_tool_with_timeout(name, args)

        if stage is not None:
            state: StageState = "passed" if result.status in self._SUCCESS_STATUSES else "failed"
            await self._emit_status(stage, state)

        return result

    async def _execute_tool_with_timeout(self, name: str, args: dict) -> ToolResult:
        """Dispatch a tool, enforcing the per-tool timeout and trapping errors."""
        try:
            return await asyncio.wait_for(
                self.execute_tool(name, args), timeout=self.TOOL_TIMEOUT_SECONDS
            )
        except asyncio.TimeoutError:
            return ToolResult(
                status="timeout",
                output=(
                    f"Tool '{name}' did not complete within "
                    f"{int(self.TOOL_TIMEOUT_SECONDS)} seconds and was abandoned."
                ),
            )
        except Exception as exc:  # noqa: BLE001 - errors feed back to the LLM
            return ToolResult(status="error", output=f"Tool '{name}' failed: {exc}")

    async def _maybe_request_guidance(self) -> None:
        """Warn and ask the user for guidance past the tool-call budget.

        Requirement 9.4: exceeding the safety ceiling (AGENT_MAX_TOOL_CALLS, default
        60) total tool calls without ``finish`` triggers a warning and an ``ask_user``
        request. After guidance is received the budget is extended so the session can
        continue rather than re-prompting every call.
        """
        if self._tool_call_count <= self._tool_call_limit:
            return

        await self._emit_error(
            f"The agent has made more than {self._tool_call_limit} tool calls "
            "without finishing.",
            code="TOOL_BUDGET",
        )
        guidance = await self.pause_for_user(
            "I've run a lot of steps without finishing. How would you like me to "
            "proceed?"
        )
        self._append_user_message(guidance)
        self._tool_call_limit += self.MAX_TOOL_CALLS

    async def _handle_finish(self, args: dict) -> None:
        """Emit the final summary and collected artifacts, ending the loop.

        Requirement 9.3: send the summary plus all artifacts (Verilog code, netlist
        JSON, PPA metrics) gathered during the session to the frontend.
        """
        summary = args.get("summary", "")
        await self._emit_finish(summary, dict(self._artifacts))

    async def _handle_llm_failure(self, exc: Exception) -> None:
        """Surface an LLM service failure to the frontend and pause the loop.

        Requirement 9.7: after the client's own retries are exhausted, report that
        the LLM is unavailable and stop until the user re-sends a prompt.
        """
        await self._emit_error(
            f"The language model service is unavailable: {exc}",
            code="LLM_UNAVAILABLE",
        )

    # --- Conversation history -------------------------------------------------

    def _build_llm_messages(self) -> list[dict]:
        """Build the truncated message list (system prompt + recent history)."""
        system_message = {"role": "system", "content": self._build_system_prompt()}
        return build_llm_messages(system_message, self._history, self.MAX_HISTORY)

    def _append_user_message(self, text: str) -> None:
        self._history.append({"role": "user", "content": text})

    def _append_assistant_message(
        self, content: str | None, tool_calls, reasoning: str | None = None
    ) -> None:
        message: dict = {"role": "assistant", "content": content or ""}
        # Echo the reasoning back to the provider on the next request; thinking
        # models reject follow-ups that omit a prior turn's reasoning_content.
        if reasoning:
            message["reasoning_content"] = reasoning
        if tool_calls:
            message["tool_calls"] = self._serialize_tool_calls(tool_calls)
        self._history.append(message)

    def _append_tool_result(self, tool_call, name: str, result: ToolResult) -> None:
        self._history.append(
            {
                "role": "tool",
                "tool_call_id": getattr(tool_call, "id", None),
                "name": name,
                "content": self._tool_result_content(result),
            }
        )

    # --- Artifact tracking ----------------------------------------------------

    async def _record_artifacts(self, name: str, args: dict, result: ToolResult) -> None:
        """Track artifacts for the final ``finish`` payload and stream code updates."""
        # Stream every file the agent writes (design AND testbench) to the UI so
        # the file explorer / editor can show the full project, not just one file.
        if name in ("write_verilog", "generate_testbench") and result.status in self._SUCCESS_STATUSES:
            filename = args.get("filename")
            content = args.get("content", "")
            if name == "write_verilog":
                self._artifacts["code"] = {"filename": filename, "content": content}
            if filename:
                await self._emit_code_update(filename, content)
        elif name == "run_synthesis" and result.status in self._SUCCESS_STATUSES and result.data:
            if "netlist" in result.data:
                self._artifacts["netlist"] = result.data["netlist"]
            if "ppa" in result.data:
                self._artifacts["ppa"] = result.data["ppa"]
        elif (
            name == "run_layout"
            and result.status == "success"
            and result.data
            and "mesh" in result.data
        ):
            mesh = result.data["mesh"]
            # Persist so the final finish payload carries the layout too.
            self._artifacts["mesh"] = mesh
            await self._emit_layout(mesh)

    # --- System prompt --------------------------------------------------------

    def _build_system_prompt(self) -> str:
        """Build the system prompt that frames the agent's task.

        The loop is fully LLM-driven: the prompt describes the role, the available
        tools (including ``update_plan`` and the plan protocol), a typical — but not
        mandatory — verification flow, and how to reason about tool failures
        (distinguishing design/testbench bugs from toolchain/environment problems).
        The testbench-generation guidance (Requirement 13) is appended.
        """
        return (
            "You are SiliconAgent, an autonomous digital chip-design engineer. You "
            "design Verilog from a natural-language request and verify it end to "
            "end.\n\n"
            "Tools available: update_plan, write_verilog, run_lint, "
            "generate_testbench, run_simulation, run_synthesis, run_layout, "
            "read_file, ask_user, finish.\n\n"
            "START by calling update_plan with your intended steps, and keep it "
            "updated as you work: keep exactly one step in_progress at a time and "
            "mark steps completed as you finish them.\n\n"
            "A typical flow is write Verilog -> lint -> write a cocotb testbench -> "
            "simulate -> synthesize, but YOU decide the order and how to react to "
            "results. There is no fixed retry limit. After synthesis succeeds, call "
            "run_layout (with the same top module) to generate the physical 3D "
            "layout for the user to view. Like everything else this is agent-decided, "
            "but it is part of the normal flow.\n\n"
            "FILE ORGANIZATION: keep the project tidy like a real IDE. Put Verilog "
            "design sources under an rtl/ folder (e.g. rtl/alu.v) and cocotb "
            "testbenches under a tb/ folder (e.g. tb/test_alu.py). Use these folder "
            "paths in every tool call (write_verilog, generate_testbench, run_lint, "
            "run_simulation, run_synthesis).\n\n"
            "When a tool FAILS, read the actual error output and reason about the "
            "ROOT CAUSE before acting. Classify the failure:\n"
            "(a) a bug in your Verilog -> fix the design and re-run;\n"
            "(b) a bug in your testbench -> fix the test and re-run;\n"
            "(c) a TOOLCHAIN/ENVIRONMENT problem (the tool itself can't start, a "
            "missing system library, a crash unrelated to your HDL) -> do NOT keep "
            "retrying the same thing; call finish (or ask_user) and clearly tell the "
            "user this is a tool/environment issue, quoting the exact error so they "
            "can fix their setup.\n\n"
            "Don't loop forever. If you're stuck or unsure, ask the user.\n\n"
            "Call finish with a concise summary when the design is complete (or when "
            "you've hit a blocker you can't resolve).\n\n"
            + TESTBENCH_GUIDANCE
            + f"Current chat mode: {self.mode}. Execution mode: {self.execution_mode}."
        )

    # --- Workspace path resolution -------------------------------------------

    def _resolve_workspace_file(self, filename: str) -> str:
        """Resolve a workspace-relative filename to a sandboxed absolute path.

        Raises :class:`PathTraversalError` if the filename would escape the
        workspace; :meth:`execute_tool` converts that into an error result.
        """
        return str(resolve_safe_path(self.session_manager.get_workspace_path(), filename))

    # --- Emit helpers ---------------------------------------------------------

    async def _emit_thinking(self, content: str) -> None:
        await self.emit(ServerMessage(type="thinking", payload=ThinkingPayload(content=content)))

    async def _emit_tool_call(self, tool: str, args: dict) -> None:
        await self.emit(ServerMessage(type="tool_call", payload=ToolCallPayload(tool=tool, args=args)))

    async def _emit_tool_result(self, tool: str, result: ToolResult) -> None:
        await self.emit(
            ServerMessage(type="tool_result", payload=ToolResultPayload(tool=tool, result=result))
        )

    async def _emit_status(self, stage: PipelineStage, state: StageState) -> None:
        await self.emit(ServerMessage(type="status", payload=StatusPayload(stage=stage, state=state)))

    async def _emit_code_update(self, filename: str, content: str) -> None:
        await self.emit(
            ServerMessage(
                type="code_update", payload=CodeUpdatePayload(filename=filename, content=content)
            )
        )

    async def _emit_error(self, message: str, code: str | None = None) -> None:
        await self.emit(ServerMessage(type="error", payload=ErrorPayload(message=message, code=code)))

    async def _emit_ask_user(self, question: str) -> None:
        await self.emit(ServerMessage(type="ask_user", payload=AskUserPayload(question=question)))

    async def _emit_plan(self, steps: list[PlanStepModel]) -> None:
        await self.emit(ServerMessage(type="plan", payload=PlanPayload(steps=steps)))

    async def _emit_layout(self, mesh: dict) -> None:
        await self.emit(ServerMessage(type="layout", payload=Layout3DPayload(mesh=mesh)))

    async def _emit_finish(self, summary: str, artifacts: dict) -> None:
        await self.emit(
            ServerMessage(type="finish", payload=FinishPayload(summary=summary, artifacts=artifacts))
        )

    # --- Static parsing/serialization helpers ---------------------------------

    @staticmethod
    def _parse_args(raw: str | None) -> tuple[dict, str | None]:
        """Parse a tool call's JSON argument string into a dict.

        Returns ``(args, error)``; on failure ``args`` is empty and ``error`` carries
        a human-readable message that becomes the tool result.
        """
        if not raw:
            return {}, None
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError as exc:
            return {}, f"Could not parse tool arguments as JSON: {exc}"
        if not isinstance(parsed, dict):
            return {}, f"Tool arguments must be a JSON object, got: {type(parsed).__name__}"
        return parsed, None

    @staticmethod
    def _serialize_tool_calls(tool_calls) -> list[dict]:
        """Serialize SDK tool-call objects into OpenAI-format history dicts."""
        serialized: list[dict] = []
        for tool_call in tool_calls:
            serialized.append(
                {
                    "id": getattr(tool_call, "id", None),
                    "type": "function",
                    "function": {
                        "name": tool_call.function.name,
                        "arguments": tool_call.function.arguments,
                    },
                }
            )
        return serialized

    @staticmethod
    def _tool_result_content(result: ToolResult) -> str:
        """Render a tool result as the ``content`` of a tool-role message.

        Only status and human-readable output are sent back to the LLM; bulky
        structured ``data`` (e.g. full netlists) is retained for the finish payload
        rather than spent on context tokens.
        """
        return json.dumps({"status": result.status, "output": result.output})
