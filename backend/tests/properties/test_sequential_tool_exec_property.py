"""Property-based test for sequential tool execution with result appending.

# Feature: silicon-agent, Property 14: For any list of K tool_calls returned by the
# LLM in a single response, the orchestrator SHALL execute them sequentially (tool i
# completes before tool i+1 begins), and after each execution SHALL append a result
# message (success or error) to the conversation history.

**Validates: Requirements 9.2, 9.6**

Strategy
--------
We drive the real :meth:`AgentOrchestrator._process_tool_calls` with a generated list
of K fake ``tool_calls`` (objects exposing ``.id`` and ``.function.name`` /
``.function.arguments`` like the OpenAI SDK shapes). The orchestrator's single-tool
dispatch (:meth:`AgentOrchestrator.execute_tool`) is replaced with an async fake that:

* records the *start* and *completion* order of every invocation,
* asserts strict sequencing (every earlier tool has fully completed before the next
  one begins) using a per-call index plus a shared "currently running" flag and a
  ``sleep`` that yields control to the event loop, so any accidental concurrency would
  surface as an overlap, and
* returns a :class:`ToolResult` whose ``status`` is ``"success"`` or ``"error"`` as
  dictated by the generated example.

Tool names are drawn from the full tool set excluding ``finish`` (stops the loop) and
``ask_user`` (blocks for user input). Error results are injected only on tools whose
failure does not, by a *different* requirement, abort the pipeline (``write_verilog``,
``generate_testbench``, ``read_file``); pipeline-abort behavior (synthesis failure —
Req 14.6 — and the 3-consecutive-failure lint/simulation limit — Req 14.2/14.3) is a
separate property and is intentionally kept out of scope here so this test isolates the
sequential-execution-and-appending guarantee. A dedicated case exercises all-error
runs to confirm an error result is still appended (Requirement 9.6).

K is held well under the 50-call budget so the >50-call guidance path (Req 9.4) and the
``ask_user`` pause are never triggered. Execution mode is the default Agent_Mode, so no
Manual_Mode confirmation pause occurs.
"""

from __future__ import annotations

import asyncio
import json
import tempfile
from pathlib import Path

from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from models import ServerMessage, ToolResult
from orchestrator import AgentOrchestrator

# Tool names the LLM may emit, excluding finish/ask_user.
ALL_TOOL_NAMES = (
    "write_verilog",
    "run_lint",
    "generate_testbench",
    "run_simulation",
    "run_synthesis",
    "read_file",
)

# Tools whose error result does NOT abort the loop (abort handling — synthesis failure
# and the lint/simulation retry limit — is a separate requirement/property). Errors are
# injected only here so this test stays focused on Property 14.
ERROR_SAFE_NAMES = ("write_verilog", "generate_testbench", "read_file")


# --- Fakes ---------------------------------------------------------------------


class _FakeFunction:
    def __init__(self, name: str, arguments: str) -> None:
        self.name = name
        self.arguments = arguments


class _FakeToolCall:
    """Mimics an OpenAI SDK tool_call: ``.id`` and ``.function.name``/``.arguments``."""

    def __init__(self, call_id: str, name: str, arguments: str) -> None:
        self.id = call_id
        self.function = _FakeFunction(name, arguments)


class _FakeSessionManager:
    """Minimal SessionManager stand-in. ``execute_tool`` is replaced, so the workspace
    path is never actually used, but the method is provided for safety."""

    def __init__(self, workspace: Path) -> None:
        self._workspace = workspace

    def get_workspace_path(self) -> Path:
        return self._workspace


class _RecordingExecutor:
    """Async replacement for ``execute_tool`` that records order and verifies strict
    sequencing (no overlap; each tool completes before the next begins)."""

    def __init__(self, error_flags: list[bool]) -> None:
        self.error_flags = error_flags
        self.start_order: list[tuple[int, str]] = []
        self.completion_order: list[tuple[int, str]] = []
        self.completed = 0
        self._running = False
        self.overlap_detected = False
        self.out_of_order = False

    async def __call__(self, tool_name: str, args: dict) -> ToolResult:
        idx = args["idx"]
        # Strict sequencing: every earlier tool must have fully completed by now.
        if self.completed != idx:
            self.out_of_order = True
        # No two invocations may be in-flight at the same time.
        if self._running:
            self.overlap_detected = True
        self._running = True
        self.start_order.append((idx, tool_name))
        # Yield to the event loop: any accidental concurrency would interleave here.
        await asyncio.sleep(0.0005)
        self._running = False
        self.completed += 1
        self.completion_order.append((idx, tool_name))
        if self.error_flags[idx]:
            return ToolResult(status="error", output=f"{tool_name} failed (#{idx})")
        return ToolResult(status="success", output=f"{tool_name} ok (#{idx})")


def _build_orchestrator(executor: _RecordingExecutor, emitted: list[ServerMessage]):
    """Construct an AgentOrchestrator with fake deps and the recording executor."""
    workspace = Path(tempfile.mkdtemp(prefix="silicon_seqtool_prop_"))

    async def emit(message: ServerMessage) -> None:
        emitted.append(message)

    orchestrator = AgentOrchestrator(
        maas_client=object(),  # unused by _process_tool_calls
        session_manager=_FakeSessionManager(workspace),
        emit=emit,
    )
    # Replace single-tool dispatch with the recording fake.
    orchestrator.execute_tool = executor  # type: ignore[assignment]
    return orchestrator


def _make_tool_calls(specs: list[str]) -> list[_FakeToolCall]:
    """Build fake tool_calls from a list of tool names, embedding a per-call index."""
    calls: list[_FakeToolCall] = []
    for idx, name in enumerate(specs):
        args = {"idx": idx, "filename": f"design_{idx}.v", "content": f"// {idx}"}
        calls.append(_FakeToolCall(f"call_{idx}", name, json.dumps(args)))
    return calls


def _assert_results_appended(orchestrator, tool_calls, executor) -> None:
    """Shared assertions: one ordered tool-role result message per tool_call."""
    tool_messages = [m for m in orchestrator._history if m["role"] == "tool"]

    # Exactly one result message appended per tool_call.
    assert len(tool_messages) == len(tool_calls)

    for i, (msg, call) in enumerate(zip(tool_messages, tool_calls)):
        # Appended in the same order the tool_calls were received.
        assert msg["tool_call_id"] == call.id
        assert msg["name"] == call.function.name
        # Content payload carries the tool result (success or error).
        payload = json.loads(msg["content"])
        assert "status" in payload and "output" in payload
        assert payload["output"]  # non-empty human-readable summary
        expected_status = "error" if executor.error_flags[i] else "success"
        assert payload["status"] == expected_status


# --- Strategies ----------------------------------------------------------------


@st.composite
def tool_call_specs(draw):
    """Generate K tool names (1..12) with per-call error flags.

    Errors are only assigned to tools whose failure does not abort the loop, so the
    orchestrator processes all K calls (keeping the test focused on Property 14).
    Returns ``(names, error_flags)``.
    """
    k = draw(st.integers(min_value=1, max_value=12))
    names: list[str] = []
    error_flags: list[bool] = []
    for _ in range(k):
        name = draw(st.sampled_from(ALL_TOOL_NAMES))
        names.append(name)
        error_flags.append(draw(st.booleans()) if name in ERROR_SAFE_NAMES else False)
    return names, error_flags


# --- Tests ---------------------------------------------------------------------


@settings(max_examples=200, deadline=None, suppress_health_check=[HealthCheck.too_slow])
@given(specs=tool_call_specs())
def test_tool_calls_run_sequentially_and_each_result_appended(specs):
    """K tool_calls run one at a time, in order, each appending a result message.

    # Feature: silicon-agent, Property 14: For any list of K tool_calls, the
    # orchestrator SHALL execute them sequentially (tool i completes before tool
    # i+1 begins) and after each execution SHALL append a result message
    # (success or error) to the conversation history.
    Validates: Requirements 9.2, 9.6
    """
    names, error_flags = specs

    async def _run():
        executor = _RecordingExecutor(error_flags)
        emitted: list[ServerMessage] = []
        orchestrator = _build_orchestrator(executor, emitted)
        tool_calls = _make_tool_calls(names)

        finished = await orchestrator._process_tool_calls(tool_calls)

        # No finish tool present -> loop is not signalled to stop.
        assert finished is False

        expected_order = [(i, names[i]) for i in range(len(names))]
        # Every tool was invoked exactly once, in the order received...
        assert executor.start_order == expected_order
        assert executor.completion_order == expected_order
        # ...strictly sequentially (no overlap; each finished before the next began).
        assert not executor.overlap_detected
        assert not executor.out_of_order

        # A result message was appended for each tool, in order, with correct status.
        _assert_results_appended(orchestrator, tool_calls, executor)

    asyncio.run(_run())


@settings(max_examples=120, deadline=None, suppress_health_check=[HealthCheck.too_slow])
@given(names=st.lists(st.sampled_from(ERROR_SAFE_NAMES), min_size=1, max_size=10))
def test_error_results_are_still_appended(names):
    """Even when every tool returns an error, one error result per call is appended.

    # Feature: silicon-agent, Property 14: after each execution the orchestrator
    # SHALL append a result message (success or error) to the conversation history.
    Validates: Requirements 9.6
    """
    error_flags = [True] * len(names)

    async def _run():
        executor = _RecordingExecutor(error_flags)
        emitted: list[ServerMessage] = []
        orchestrator = _build_orchestrator(executor, emitted)
        tool_calls = _make_tool_calls(names)

        finished = await orchestrator._process_tool_calls(tool_calls)

        # All-error (on non-aborting tools) does not finish the loop.
        assert finished is False
        # All tools executed sequentially and in order.
        assert executor.completion_order == [(i, names[i]) for i in range(len(names))]
        assert not executor.overlap_detected
        assert not executor.out_of_order

        # Every appended result message reports an error status.
        tool_messages = [m for m in orchestrator._history if m["role"] == "tool"]
        assert len(tool_messages) == len(tool_calls)
        for msg in tool_messages:
            assert json.loads(msg["content"])["status"] == "error"

    asyncio.run(_run())
