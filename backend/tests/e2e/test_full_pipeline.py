"""End-to-end test for the full SiliconAgent verification pipeline (task 14.4).

This drives :class:`AgentOrchestrator.run` exactly the way the WebSocket handler
does in production -- via an injected async ``emit`` callback and a
:class:`MaaSClient`-shaped LLM client -- but everything external is faked so the
test is deterministic and self-contained:

* The LLM is a *scripted* mock whose ``chat_completion`` returns OpenAI-SDK-shaped
  responses (``response.choices[0].message`` with ``.content`` and ``.tool_calls``;
  each tool call exposes ``.id`` and ``.function.name``/``.function.arguments``).
  The script walks the canonical pipeline one tool call per turn:
  ``write_verilog -> run_lint -> generate_testbench -> run_simulation ->
  run_synthesis -> finish``.
* The EDA tool wrappers (``write_verilog``, ``run_lint``, ``run_simulation``,
  ``run_synthesis``) are patched on the orchestrator module namespace -- where the
  orchestrator looks them up -- to return successful :class:`ToolResult` objects
  (lint clean, simulation passed, synthesis success with a netlist + PPA gate
  count). No external binaries (yosys/verilator/iverilog) or real GMI LLM are used.

The design content written by the scripted ``write_verilog`` call is the existing
4-bit ALU fixture.

Validates: Requirements 14.1 (pipeline order), 14.4 (verified design proceeds to
synthesis and returns code/netlist/PPA), 9.3 (finish carries all artifacts).
"""

from __future__ import annotations

import json

import pytest

import orchestrator as orchestrator_module
from models import ToolResult
from orchestrator import AgentOrchestrator
from session import SessionManager


# --- The existing 4-bit ALU design used as the write_verilog payload ---------

ALU_VERILOG = """\
// Simple 4-bit ALU for testing all tools
/* verilator lint_off DECLFILENAME */
module alu (
    input  wire        clk,
    input  wire        reset,
    input  wire [3:0]  a,
    input  wire [3:0]  b,
    input  wire [1:0]  op,
    output reg  [4:0]  result,
    output wire        zero_flag
);

    always @(posedge clk or posedge reset) begin
        if (reset) begin
            result <= 5'b0;
        end else begin
            case (op)
                2'b00: result <= {1'b0, a} + {1'b0, b};   // ADD
                2'b01: result <= {1'b0, a} - {1'b0, b};   // SUB
                2'b10: result <= {1'b0, a & b};            // AND
                2'b11: result <= {1'b0, a | b};            // OR
                default: result <= 5'b0;
            endcase
        end
    end

    assign zero_flag = (result == 5'b0);

endmodule
"""

ALU_TESTBENCH = """\
import cocotb
from cocotb.triggers import Timer


@cocotb.test()
async def test_add(dut):
    dut.op.value = 0
    dut.a.value = 3
    dut.b.value = 4
    await Timer(1, units="ns")
    assert dut.result.value == 7
"""

# Synthesis netlist + PPA the faked Synthesis_Tool reports. Gate count is kept well
# under the 1000-gate complexity cap so the run is a clean success.
FAKE_NETLIST = {"modules": {"alu": {"cells": {"g1": {}, "g2": {}, "g3": {}}}}}
FAKE_GATE_COUNT = 42
FAKE_PPA = {"gate_count": FAKE_GATE_COUNT, "critical_path_ns": 5.0, "area_um2": None}


# --- OpenAI-SDK-shaped mock objects ------------------------------------------


class _MockFunction:
    """Mirrors ``tool_call.function`` (``.name`` + JSON-string ``.arguments``)."""

    def __init__(self, name: str, arguments: dict) -> None:
        self.name = name
        self.arguments = json.dumps(arguments)


class _MockToolCall:
    """Mirrors an OpenAI SDK tool_call object."""

    def __init__(self, call_id: str, name: str, arguments: dict) -> None:
        self.id = call_id
        self.type = "function"
        self.function = _MockFunction(name, arguments)


class _MockMessage:
    """Mirrors ``response.choices[0].message``."""

    def __init__(self, content: str | None = None, tool_calls=None) -> None:
        self.content = content
        self.tool_calls = tool_calls


class _MockChoice:
    def __init__(self, message: _MockMessage) -> None:
        self.message = message


class _MockResponse:
    def __init__(self, message: _MockMessage) -> None:
        self.choices = [_MockChoice(message)]


def _turn(call_id: str, name: str, arguments: dict, thinking: str = "") -> _MockResponse:
    """Build a single-tool-call assistant turn."""
    return _MockResponse(
        _MockMessage(content=thinking, tool_calls=[_MockToolCall(call_id, name, arguments)])
    )


class _ScriptedMaaSClient:
    """A :class:`MaaSClient`-shaped stand-in that replays a scripted turn list.

    Each call to :meth:`chat_completion` returns the next scripted response. Once the
    script is exhausted it returns a plain assistant message with no tool calls, which
    makes the orchestrator loop stop cleanly (it should never get there in the happy
    path because ``finish`` ends the loop first).
    """

    def __init__(self, responses: list[_MockResponse]) -> None:
        self._responses = list(responses)
        self.requests: list[list[dict]] = []

    async def chat_completion(self, messages, tools=None, timeout: float = 60.0):
        self.requests.append(messages)
        if self._responses:
            return self._responses.pop(0)
        return _MockResponse(_MockMessage(content="(no further action)", tool_calls=None))


# --- Faked EDA tool wrappers (patched onto the orchestrator namespace) -------


async def _fake_write_verilog(filename, content, workspace_root=None):
    return ToolResult(
        status="success",
        output=f"Wrote {len(content)} characters to {filename}.",
        data={"filename": filename, "bytes_written": len(content)},
    )


async def _fake_run_lint(filename):
    # Verilator clean run -> status "clean" (a successful stage outcome).
    return ToolResult(
        status="clean", output="", data={"filename": filename, "errors": 0, "warnings": 0}
    )


async def _fake_run_simulation(design_file, testbench_file):
    return ToolResult(
        status="success",
        output="Simulation passed: 1/1 test(s) passed.",
        data={"total": 1, "passed": 1, "failed": 0},
    )


async def _fake_run_synthesis(filename, top_module, clock_period):
    return ToolResult(
        status="success",
        output=f"Synthesis succeeded: {FAKE_GATE_COUNT} cells.",
        data={"netlist": FAKE_NETLIST, "ppa": FAKE_PPA},
    )


@pytest.fixture
def patched_tools(monkeypatch):
    """Patch the EDA tool wrappers where the orchestrator resolves them."""
    monkeypatch.setattr(orchestrator_module, "write_verilog", _fake_write_verilog)
    monkeypatch.setattr(orchestrator_module, "run_lint", _fake_run_lint)
    monkeypatch.setattr(orchestrator_module, "run_simulation", _fake_run_simulation)
    monkeypatch.setattr(orchestrator_module, "run_synthesis", _fake_run_synthesis)


@pytest.mark.asyncio
async def test_full_pipeline_runs_lint_sim_synth_and_finishes_with_artifacts(
    patched_tools, tmp_path
):
    # --- Arrange: scripted LLM walking the whole pipeline, one tool per turn. --
    script = [
        _turn(
            "c1",
            "write_verilog",
            {"filename": "alu.v", "content": ALU_VERILOG},
            thinking="Authoring the 4-bit ALU.",
        ),
        _turn("c2", "run_lint", {"filename": "alu.v"}),
        _turn(
            "c3",
            "generate_testbench",
            {"filename": "alu_tb.py", "content": ALU_TESTBENCH},
        ),
        _turn(
            "c4",
            "run_simulation",
            {"design_file": "alu.v", "testbench_file": "alu_tb.py"},
        ),
        _turn(
            "c5",
            "run_synthesis",
            {"filename": "alu.v", "top_module": "alu", "clock_period": 10},
        ),
        _turn("c6", "finish", {"summary": "4-bit ALU designed, verified, and synthesized."}),
    ]
    maas_client = _ScriptedMaaSClient(script)
    session_manager = SessionManager(workspace_root=str(tmp_path))

    emitted = []

    async def emit(message):
        emitted.append(message)

    orchestrator = AgentOrchestrator(maas_client, session_manager, emit)

    # --- Act: run the agent loop end to end in autonomous (agent) mode. -------
    await orchestrator.run(
        prompt="Design a 4-bit ALU.",
        mode="vibe",
        execution_mode="agent",
        clock_period=10,
    )

    # --- Assert: the loop never aborted with an error. ------------------------
    errors = [m for m in emitted if m.type == "error"]
    assert errors == [], f"pipeline emitted unexpected errors: {[e.payload for e in errors]}"

    # --- Assert: each pipeline stage reached the "passed" state (Req 14.4). ---
    status_by_stage: dict[str, list[str]] = {}
    for m in emitted:
        if m.type == "status":
            status_by_stage.setdefault(m.payload.stage, []).append(m.payload.state)

    for stage in ("lint", "simulation", "synthesis"):
        assert stage in status_by_stage, f"no status events for stage {stage!r}"
        states = status_by_stage[stage]
        assert states[-1] == "passed", f"stage {stage!r} did not pass: {states}"
        # A stage is announced "running" before it is reported "passed".
        assert states == ["running", "passed"], f"unexpected {stage!r} states: {states}"

    # --- Assert: the verification pipeline ran in canonical order (Req 14.1). -
    tool_order = [m.payload.tool for m in emitted if m.type == "tool_call"]

    def _idx(name: str) -> int:
        return tool_order.index(name)

    assert _idx("write_verilog") < _idx("run_lint") < _idx("generate_testbench") \
        < _idx("run_simulation") < _idx("run_synthesis"), (
        f"pipeline tools out of order: {tool_order}"
    )

    # --- Assert: exactly one finish message carrying all artifacts (Req 9.3). -
    finishes = [m for m in emitted if m.type == "finish"]
    assert len(finishes) == 1, f"expected one finish message, got {len(finishes)}"
    artifacts = finishes[0].payload.artifacts

    # Verilog code artifact (the 4-bit ALU we wrote).
    assert "code" in artifacts
    assert artifacts["code"]["filename"] == "alu.v"
    assert artifacts["code"]["content"] == ALU_VERILOG

    # Netlist JSON artifact from synthesis.
    assert artifacts["netlist"] == FAKE_NETLIST

    # PPA metrics artifact including the gate count.
    assert "ppa" in artifacts
    assert artifacts["ppa"]["gate_count"] == FAKE_GATE_COUNT

    # The finish summary is forwarded verbatim.
    assert finishes[0].payload.summary == "4-bit ALU designed, verified, and synthesized."
