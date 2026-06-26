"""Integration tests for the WebSocket communication lifecycle (Task 14.3).

These exercise the real ``/ws`` endpoint wired into the FastAPI app through
Starlette's synchronous ``TestClient``. The orchestrator is replaced with a
controllable fake (injected via ``configure_endpoint``) so the lifecycle can be
driven deterministically without GMI MaaS credentials or real EDA tools.

Covered behaviours:

* Connect, exchange messages, disconnect (Req 7.1) — a client connects to
  ``/ws``, sends a ``prompt`` ClientMessage and receives the ServerMessages the
  orchestrator emits through the injected ``emit`` callback.
* Reconnect with buffered delivery (Req 7.3, 7.5) — messages produced while a
  client was connected are replayed, in chronological order, to a client that
  reconnects within the 5-minute window before any new live traffic.
* Session displacement (Req 18.2) — opening a second connection cancels the
  previous session's in-progress operations and closes the old connection with a
  displacement close code.
"""

from __future__ import annotations

import os

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

# Startup env validation must not exit the process during tests.
os.environ.setdefault("SILICON_AGENT_SKIP_ENV_CHECK", "1")

import main  # noqa: E402
import ws_handler  # noqa: E402
from models import (  # noqa: E402
    ClientMessage,
    FinishPayload,
    PromptPayload,
    ServerMessage,
    StatusPayload,
    ThinkingPayload,
)
from session import SessionManager  # noqa: E402
from ws_handler import (  # noqa: E402
    SESSION_DISPLACED_CODE,
    MessageBuffer,
    configure_endpoint,
)


# ---------------------------------------------------------------------------
# Test doubles
# ---------------------------------------------------------------------------


class FakeOrchestrator:
    """A deterministic stand-in for ``AgentOrchestrator``.

    Matches the factory contract ``OrchestratorFactory = Callable[[EmitCallback,
    SessionManager], OrchestratorLike]`` and the surface ``ws_handler`` drives:
    ``run(...)`` plus the duck-typed ``resolve_user_response`` /
    ``deliver_confirmation`` delivery hooks. ``run`` emits a fixed sequence of
    ServerMessages through the injected ``emit`` callback so tests can assert on
    exactly what reaches the socket.
    """

    EMITTED_TYPES = ("thinking", "status", "finish")

    def __init__(self, emit, session_manager) -> None:
        self._emit = emit
        self._session_manager = session_manager
        self.runs: list[tuple] = []
        self.user_responses: list[str] = []
        self.confirmations: list[bool] = []

    async def run(self, prompt, mode, execution_mode, clock_period=None) -> None:
        self.runs.append((prompt, mode, execution_mode, clock_period))
        await self._emit(
            ServerMessage(type="thinking", payload=ThinkingPayload(content=f"Thinking: {prompt}"))
        )
        await self._emit(
            ServerMessage(type="status", payload=StatusPayload(stage="lint", state="running"))
        )
        await self._emit(
            ServerMessage(
                type="finish",
                payload=FinishPayload(summary="Design complete", artifacts={"top": "demo"}),
            )
        )

    async def resolve_user_response(self, text) -> None:
        self.user_responses.append(text)

    async def deliver_confirmation(self, proceed) -> None:
        self.confirmations.append(proceed)


def _make_factory(store: list[FakeOrchestrator]):
    """Return an orchestrator factory that records every instance it builds."""

    def factory(emit, session_manager) -> FakeOrchestrator:
        orchestrator = FakeOrchestrator(emit, session_manager)
        store.append(orchestrator)
        return orchestrator

    return factory


class SpySessionManager(SessionManager):
    """SessionManager that counts ``cancel_active`` invocations (Req 18.2)."""

    def __init__(self, workspace_root: str) -> None:
        super().__init__(workspace_root=workspace_root)
        self.cancel_calls = 0

    async def cancel_active(self) -> None:  # type: ignore[override]
        self.cancel_calls += 1
        await super().cancel_active()


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _prompt_message(text: str = "Build a 4-bit counter") -> dict:
    """Build a serialized ``prompt`` ClientMessage dict to send over the socket."""
    message = ClientMessage(
        type="prompt",
        payload=PromptPayload(text=text, mode="vibe", executionMode="agent"),
    )
    return message.model_dump()


# ---------------------------------------------------------------------------
# Req 7.1 — connect, exchange messages, disconnect
# ---------------------------------------------------------------------------


def test_connect_exchange_messages_and_disconnect(tmp_path):
    """Client connects to /ws, sends a prompt, and receives streamed messages."""
    store: list[FakeOrchestrator] = []
    configure_endpoint(
        session_manager=SessionManager(workspace_root=str(tmp_path)),
        orchestrator_factory=_make_factory(store),
        buffer=MessageBuffer(),
    )

    with TestClient(main.app) as client:
        with client.websocket_connect("/ws") as ws:
            ws.send_json(_prompt_message("Build a 4-bit counter"))

            received = [ws.receive_json() for _ in range(3)]

    types = [msg["type"] for msg in received]
    assert types == ["thinking", "status", "finish"]
    # The prompt reached the orchestrator with the expected arguments.
    assert len(store) == 1
    assert store[0].runs == [("Build a 4-bit counter", "vibe", "agent", None)]
    # Every server message carries the type + payload envelope (Req 7.4 shape).
    for msg in received:
        assert "type" in msg and "payload" in msg


# ---------------------------------------------------------------------------
# Req 7.3 / 7.5 — reconnect replays buffered messages before live traffic
# ---------------------------------------------------------------------------


def test_reconnect_replays_buffered_messages_in_order(tmp_path):
    """Messages produced while connected are replayed in order on reconnect."""
    store: list[FakeOrchestrator] = []
    # Shared, endpoint-scoped buffer so a reconnecting client is caught up.
    configure_endpoint(
        session_manager=SessionManager(workspace_root=str(tmp_path)),
        orchestrator_factory=_make_factory(store),
        buffer=MessageBuffer(),
    )

    with TestClient(main.app) as client:
        # First connection: drive the orchestrator and drain the live stream.
        with client.websocket_connect("/ws") as ws1:
            ws1.send_json(_prompt_message("Build an adder"))
            first_round = [ws1.receive_json() for _ in range(3)]
        assert [m["type"] for m in first_round] == ["thinking", "status", "finish"]

        # Reconnect: the buffered (<5 min) messages must be replayed in
        # chronological order before any new live messages (Req 7.5).
        with client.websocket_connect("/ws") as ws2:
            replayed = [ws2.receive_json() for _ in range(3)]

    assert [m["type"] for m in replayed] == ["thinking", "status", "finish"]
    # The replayed payloads match what was produced in the first session.
    assert replayed[0]["payload"]["content"] == "Thinking: Build an adder"
    assert replayed[2]["payload"]["summary"] == "Design complete"


# ---------------------------------------------------------------------------
# Req 18.2 — a new connection displaces the active one
# ---------------------------------------------------------------------------


def test_second_connection_displaces_and_closes_previous(tmp_path):
    """A second connection cancels the active session and closes the old socket."""
    store: list[FakeOrchestrator] = []
    spy = SpySessionManager(workspace_root=str(tmp_path))
    configure_endpoint(
        session_manager=spy,
        orchestrator_factory=_make_factory(store),
        buffer=MessageBuffer(),
    )

    with TestClient(main.app) as client:
        first = client.websocket_connect("/ws")
        sock1 = first.__enter__()
        try:
            # Opening the second connection should displace the first.
            with client.websocket_connect("/ws") as sock2:
                with pytest.raises(WebSocketDisconnect) as exc_info:
                    sock1.receive_json()
                # Old connection closed with the displacement close code (Req 18.2).
                assert exc_info.value.code == SESSION_DISPLACED_CODE
                # Displacement cancelled the previous session's operations.
                assert spy.cancel_calls >= 1
                # The displacing connection is live and usable.
                sock2.send_json(_prompt_message("Continue"))
                assert sock2.receive_json()["type"] == "thinking"
        finally:
            try:
                first.__exit__(None, None, None)
            except Exception:
                pass


def test_endpoint_registered_at_ws_path():
    """The WebSocket route is registered at /ws (Req 7.1)."""
    ws_paths = [
        route.path
        for route in main.app.router.routes
        if getattr(route, "path", None) == "/ws"
    ]
    assert "/ws" in ws_paths
    # The module-level endpoint is a WebSocketEndpoint instance.
    assert ws_handler.get_endpoint() is not None
