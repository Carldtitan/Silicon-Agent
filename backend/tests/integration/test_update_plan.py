"""Integration test for the update_plan tool and plan protocol.

Verifies that when the LLM calls ``update_plan``, the orchestrator:

* emits a :class:`ServerMessage` of type ``"plan"`` whose payload carries the steps
  with sequential ids assigned (``"s0"``, ``"s1"``, ...), preserving titles/statuses;
* does NOT consume the tool-call budget (``update_plan`` is free, like ``finish`` and
  ``ask_user`` are special-cased in :meth:`AgentOrchestrator._process_tool_calls`).
"""

from __future__ import annotations

import json
import tempfile
from pathlib import Path

import pytest

from models import ServerMessage
from orchestrator import AgentOrchestrator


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
    def __init__(self, workspace: Path) -> None:
        self._workspace = workspace

    def get_workspace_path(self) -> Path:
        return self._workspace


def _build_orchestrator(emitted: list[ServerMessage]) -> AgentOrchestrator:
    workspace = Path(tempfile.mkdtemp(prefix="silicon_update_plan_"))

    async def emit(message: ServerMessage) -> None:
        emitted.append(message)

    return AgentOrchestrator(
        maas_client=object(),  # unused by _process_tool_calls
        session_manager=_FakeSessionManager(workspace),
        emit=emit,
    )


@pytest.mark.asyncio
async def test_update_plan_emits_plan_message_with_ids():
    """update_plan emits a 'plan' ServerMessage with sequential ids assigned."""
    emitted: list[ServerMessage] = []
    orchestrator = _build_orchestrator(emitted)

    steps = [
        {"title": "Write Verilog", "status": "in_progress"},
        {"title": "Lint the design", "status": "pending"},
        {"title": "Simulate", "status": "pending"},
    ]
    call = _FakeToolCall("call_0", "update_plan", json.dumps({"steps": steps}))

    finished = await orchestrator._process_tool_calls([call])

    # update_plan does not finish the loop.
    assert finished is False

    # Exactly one plan message emitted.
    plan_messages = [m for m in emitted if m.type == "plan"]
    assert len(plan_messages) == 1

    payload_steps = plan_messages[0].payload.steps
    assert [s.id for s in payload_steps] == ["s0", "s1", "s2"]
    assert [s.title for s in payload_steps] == [
        "Write Verilog",
        "Lint the design",
        "Simulate",
    ]
    assert [s.status for s in payload_steps] == ["in_progress", "pending", "pending"]

    # A short tool result is appended so the LLM sees the ack.
    tool_messages = [m for m in orchestrator._history if m["role"] == "tool"]
    assert len(tool_messages) == 1
    assert json.loads(tool_messages[0]["content"])["status"] == "success"


@pytest.mark.asyncio
async def test_update_plan_does_not_consume_tool_budget():
    """update_plan calls never increment the tool-call counter."""
    emitted: list[ServerMessage] = []
    orchestrator = _build_orchestrator(emitted)

    steps = [{"title": "Plan a thing", "status": "pending"}]
    calls = [
        _FakeToolCall(f"call_{i}", "update_plan", json.dumps({"steps": steps}))
        for i in range(5)
    ]

    await orchestrator._process_tool_calls(calls)

    # Five update_plan calls, zero budget consumed.
    assert orchestrator._tool_call_count == 0
    assert len([m for m in emitted if m.type == "plan"]) == 5
