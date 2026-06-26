"""WebSocket handler for the SiliconAgent backend.

Exposes a single WebSocket endpoint at ``/ws`` that bridges the frontend and the
:class:`AgentOrchestrator`. The handler is responsible for the connection
lifecycle and message routing only; the orchestrator owns the agent loop and
streams updates back through an injected ``emit`` callback this module provides.

Responsibilities (Requirements 7.1, 7.2, 7.4, 7.5, 18.2):

* Accept connections at ``/ws`` and parse incoming :class:`ClientMessage` JSON.
* Route client messages to the orchestrator:
    - ``prompt``        -> ``orchestrator.run(...)``
    - ``user_response`` -> delivered to the orchestrator's pending ``ask_user``
    - ``confirm_step``  -> delivered to the orchestrator (Manual_Mode gating)
    - ``save_code``     -> written to the session workspace via ``tools.file_ops``
* Stream :class:`ServerMessage` JSON to the client as events occur. The
  orchestrator emits through the injected ``emit`` callback, which sends over the
  active WebSocket immediately (well within the 100 ms budget) and records the
  message in a 5-minute buffer for reconnection delivery.
* On (re)connect, deliver buffered messages that are < 5 minutes old in ascending
  chronological order BEFORE any new live messages.
* Handle session displacement: when a new connection arrives while a session is
  active, cancel the previous session's in-progress operations (via
  ``SessionManager``) and close the old connection with a displacement reason.

Loose coupling to the orchestrator
-----------------------------------
``orchestrator.py`` is implemented in a parallel task and its constructor /
method surface may shift slightly. To keep this module importable and robust:

* The orchestrator module is imported lazily (only when a prompt is handled), so
  ``import ws_handler`` succeeds even if ``orchestrator.py`` does not yet exist.
* The orchestrator is obtained through an injectable factory and driven through a
  small set of duck-typed adapter calls that tolerate alternative method names.
"""

from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import dataclass, field
from typing import Awaitable, Callable, Optional, Protocol, Sequence

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from pydantic import ValidationError
from starlette.websockets import WebSocketState

from models import (
    ClientMessage,
    ConfirmStepPayload,
    ErrorPayload,
    PromptPayload,
    SaveCodePayload,
    ServerMessage,
    UserResponsePayload,
)
from session import SessionManager, WorkspaceError
from tools.file_ops import write_verilog

logger = logging.getLogger(__name__)

# Buffered messages older than this are never replayed on reconnect (Req 7.5).
BUFFER_TTL_SECONDS: float = 5 * 60.0

# WebSocket close code used when an active connection is displaced by a newer one.
# 4000 is in the application-private range (4000-4999) per RFC 6455.
SESSION_DISPLACED_CODE: int = 4000
SESSION_DISPLACED_REASON: str = "Session displaced by a new connection"

# Callback the orchestrator uses to push a ServerMessage out to the client.
EmitCallback = Callable[[ServerMessage], Awaitable[None]]


# ---------------------------------------------------------------------------
# Serialization helpers (Property 9 — round-trippable type + payload)
# ---------------------------------------------------------------------------


def serialize_server_message(message: ServerMessage) -> dict:
    """Serialize a :class:`ServerMessage` to a JSON-ready ``dict``.

    The result always contains a ``type`` string field and a ``payload`` object
    field. This is the single choke point through which every outbound message is
    serialized, guaranteeing the WebSocket message-format invariant (Req 7.4).
    """
    return message.model_dump(mode="json")


def deserialize_server_message(data: dict) -> ServerMessage:
    """Reconstruct a :class:`ServerMessage` from its serialized ``dict`` form.

    ``deserialize_server_message(serialize_server_message(m))`` reproduces an
    equivalent message (round-trip), which is what Property 9 validates.
    """
    return ServerMessage.model_validate(data)


# ---------------------------------------------------------------------------
# Message buffer (Property 10 — recent messages, ascending chronological order)
# ---------------------------------------------------------------------------


@dataclass
class BufferedMessage:
    """A server message stamped with the time it was produced.

    ``sequence`` provides a stable tiebreaker so that messages sharing an
    identical timestamp keep their original production order.
    """

    timestamp: float
    sequence: int
    message: ServerMessage = field(compare=False)


def filter_recent_messages(
    buffered: Sequence[BufferedMessage],
    now: float,
    max_age_seconds: float = BUFFER_TTL_SECONDS,
) -> list[BufferedMessage]:
    """Return the deliverable subset of ``buffered`` in chronological order.

    This is the pure, side-effect-free core of the reconnection-delivery rule and
    the unit Property 10 exercises:

    * Only messages strictly younger than ``max_age_seconds`` (``now - timestamp <
      max_age_seconds``) are returned.
    * The result is sorted in strictly ascending chronological order, using the
      production ``sequence`` to break ties deterministically.

    Args:
        buffered: Messages recorded so far (any order).
        now: The reference "current" time to measure age against.
        max_age_seconds: Maximum age; defaults to the 5-minute buffer window.

    Returns:
        A new, chronologically ordered list of the messages still fresh enough to
        replay. The input sequence is not mutated.
    """
    recent = [bm for bm in buffered if now - bm.timestamp < max_age_seconds]
    recent.sort(key=lambda bm: (bm.timestamp, bm.sequence))
    return recent


class MessageBuffer:
    """A rolling buffer of recently emitted server messages.

    The buffer is scoped to the endpoint (not a single socket) so a client that
    drops and reconnects can be caught up on everything produced during the gap.
    Old entries are pruned on insertion and on read, so the buffer never grows
    without bound.
    """

    def __init__(
        self,
        ttl_seconds: float = BUFFER_TTL_SECONDS,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._ttl = ttl_seconds
        self._clock = clock
        self._messages: list[BufferedMessage] = []
        self._seq = 0

    def add(self, message: ServerMessage, timestamp: Optional[float] = None) -> BufferedMessage:
        """Record ``message`` and prune anything that has aged out."""
        ts = self._clock() if timestamp is None else timestamp
        entry = BufferedMessage(timestamp=ts, sequence=self._seq, message=message)
        self._seq += 1
        self._messages.append(entry)
        self._prune(ts)
        return entry

    def _prune(self, now: float) -> None:
        self._messages = filter_recent_messages(self._messages, now, self._ttl)

    def recent(self, now: Optional[float] = None) -> list[ServerMessage]:
        """Return fresh messages (< TTL old) in ascending chronological order."""
        reference = self._clock() if now is None else now
        return [bm.message for bm in filter_recent_messages(self._messages, reference, self._ttl)]

    def recent_serialized(self, now: Optional[float] = None) -> list[dict]:
        """Return :meth:`recent` already serialized for transport."""
        return [serialize_server_message(m) for m in self.recent(now)]

    def clear(self) -> None:
        self._messages.clear()


# ---------------------------------------------------------------------------
# Orchestrator adapter (loose coupling)
# ---------------------------------------------------------------------------


class OrchestratorLike(Protocol):
    """Structural type describing the orchestrator surface this module uses."""

    async def run(
        self,
        prompt: str,
        mode: str,
        execution_mode: str,
        clock_period: float | None = None,
    ) -> None: ...


OrchestratorFactory = Callable[[EmitCallback, SessionManager], OrchestratorLike]


def _default_orchestrator_factory(
    emit: EmitCallback, session_manager: SessionManager
) -> OrchestratorLike:
    """Construct the real :class:`AgentOrchestrator`, importing it lazily.

    The orchestrator and the MaaS client are imported and constructed here (rather
    than at module import time) so that ``ws_handler`` and ``main`` can be imported
    and the app can start without the ``GMI_MAAS_*`` credentials present. Because
    this factory is only invoked when a ``prompt`` arrives (see
    :meth:`WebSocketEndpoint._handle_prompt`), the MaaS client is created lazily and
    a missing-configuration error is surfaced to the frontend as an ``error``
    ServerMessage rather than crashing the socket or the process.

    The orchestrator is wired with exactly the collaborators it expects:
    ``AgentOrchestrator(maas_client, session_manager, emit)`` — where ``emit`` is the
    endpoint's ``_emit`` callback, so every event the orchestrator produces
    (thinking, tool_call, tool_result, code_update, error, status, finish, ask_user)
    flows straight back over the active WebSocket (Req 7.2, 9.5).
    """
    from maas_client import MaaSClient  # type: ignore  # lazy: needs GMI_MAAS_* env
    from orchestrator import AgentOrchestrator  # type: ignore  # lazy, optional dep

    # May raise ConfigurationError when GMI_MAAS_* env vars are missing; the caller
    # (_handle_prompt) catches this and emits an error ServerMessage.
    maas_client = MaaSClient()
    return AgentOrchestrator(maas_client, session_manager, emit)


async def _call_first_available(
    target: object, method_names: Sequence[str], *args, **kwargs
) -> bool:
    """Invoke the first method in ``method_names`` that exists on ``target``.

    Supports the loosely-specified delivery surface for ``user_response`` and
    ``confirm_step``: the orchestrator may name these differently, so we try a few
    likely candidates and call the first match (awaiting it if it is a coroutine).

    Returns:
        ``True`` if a method was found and invoked, ``False`` otherwise.
    """
    for name in method_names:
        method = getattr(target, name, None)
        if callable(method):
            result = method(*args, **kwargs)
            if asyncio.iscoroutine(result):
                await result
            return True
    return False


# ---------------------------------------------------------------------------
# Connection lifecycle
# ---------------------------------------------------------------------------


def _error_message(message: str, code: str | None = None) -> ServerMessage:
    """Build a standard error ServerMessage."""
    return ServerMessage(type="error", payload=ErrorPayload(message=message, code=code))


class WebSocketEndpoint:
    """Owns the single active WebSocket connection and its session.

    A new connection displaces any existing one (Req 18.2): the previous session's
    in-progress operations are cancelled and the old socket is closed with a
    displacement reason. The message buffer is endpoint-scoped, so a reconnecting
    client is replayed everything still within the 5-minute window before it
    starts receiving live updates (Req 7.5).
    """

    def __init__(
        self,
        session_manager: Optional[SessionManager] = None,
        orchestrator_factory: Optional[OrchestratorFactory] = None,
        buffer: Optional[MessageBuffer] = None,
    ) -> None:
        self._session_manager = session_manager or SessionManager()
        self._orchestrator_factory = orchestrator_factory or _default_orchestrator_factory
        self._buffer = buffer or MessageBuffer()
        self._active: Optional[WebSocket] = None
        self._orchestrator: Optional[OrchestratorLike] = None
        # Serialises connect/displace so the single-connection invariant holds.
        self._lock = asyncio.Lock()

    # -- public entry point --------------------------------------------------

    async def handle(self, websocket: WebSocket) -> None:
        """Full lifecycle for one incoming WebSocket connection."""
        await self._accept_and_displace(websocket)
        try:
            await self._replay_buffer(websocket)
            await self._receive_loop(websocket)
        except WebSocketDisconnect:
            logger.info("WebSocket client disconnected")
        finally:
            # Only clear active state if THIS socket is still the active one; a
            # displacing connection may have already taken over.
            if self._active is websocket:
                self._active = None

    # -- connection setup ----------------------------------------------------

    async def _accept_and_displace(self, websocket: WebSocket) -> None:
        """Accept ``websocket`` and displace any currently active connection."""
        await websocket.accept()
        async with self._lock:
            previous = self._active
            if previous is not None and previous is not websocket:
                # Req 18.2: cancel the previous session's in-progress operations
                # and close the old connection with a displacement reason. A new
                # connection also starts a fresh agent (new conversation memory).
                await self._session_manager.cancel_active()
                self._orchestrator = None
                await self._safe_close(
                    previous, SESSION_DISPLACED_CODE, SESSION_DISPLACED_REASON
                )
            self._active = websocket

    async def _replay_buffer(self, websocket: WebSocket) -> None:
        """Deliver buffered (< 5 min) messages in order before live traffic."""
        for serialized in self._buffer.recent_serialized():
            await websocket.send_json(serialized)

    # -- inbound message loop ------------------------------------------------

    async def _receive_loop(self, websocket: WebSocket) -> None:
        while True:
            raw = await websocket.receive_text()
            try:
                client_message = ClientMessage.model_validate_json(raw)
            except ValidationError as exc:
                await self._send(websocket, _error_message(f"Invalid message: {exc}", code="bad_message"))
                continue
            await self._route(websocket, client_message)

    async def _route(self, websocket: WebSocket, message: ClientMessage) -> None:
        """Dispatch a validated client message to the right handler."""
        payload = message.payload
        if message.type == "prompt" and isinstance(payload, PromptPayload):
            await self._handle_prompt(payload)
        elif message.type == "user_response" and isinstance(payload, UserResponsePayload):
            await self._handle_user_response(websocket, payload)
        elif message.type == "confirm_step" and isinstance(payload, ConfirmStepPayload):
            await self._handle_confirm_step(websocket, payload)
        elif message.type == "save_code" and isinstance(payload, SaveCodePayload):
            await self._handle_save_code(websocket, payload)
        else:  # pragma: no cover - guarded by ClientMessage validation
            await self._send(websocket, _error_message(f"Unsupported message type: {message.type}"))

    # -- message handlers ----------------------------------------------------

    async def _handle_prompt(self, payload: PromptPayload) -> None:
        """Start the agent loop for a new prompt.

        The orchestrator (and therefore its conversation history) is created once
        per connection and REUSED for every subsequent prompt, so the agent
        remembers the prior chat — earlier prompts, generated code, tool results,
        and failures — within the same session. A new prompt cancels any still
        in-progress work from the previous prompt but does NOT wipe the workspace
        or reset the conversation, so iterative design ("now make it 8-bit",
        "what happened?") works as expected.
        """
        # Cancel any still-running work from a previous prompt, but keep the
        # session, workspace, and orchestrator so conversation + files persist.
        await self._session_manager.cancel_active()

        # First prompt on this connection: establish the session workspace and
        # construct the orchestrator. Subsequent prompts reuse both.
        if self._orchestrator is None:
            try:
                await self._session_manager.create_session()
            except WorkspaceError as exc:
                await self._emit(_error_message(str(exc), code="workspace_error"))
                return

            # Construct the orchestrator lazily. The default factory builds a
            # MaaSClient here, which raises when GMI_MAAS_* credentials are
            # missing; surface that as an error ServerMessage instead of crashing
            # the socket (Req 7.2).
            try:
                self._orchestrator = self._orchestrator_factory(
                    self._emit, self._session_manager
                )
            except Exception as exc:  # noqa: BLE001 - report construction failures
                logger.exception("Failed to construct agent orchestrator")
                await self._emit(
                    _error_message(
                        f"Agent unavailable: {exc}", code="orchestrator_unavailable"
                    )
                )
                return

        orchestrator = self._orchestrator
        task = asyncio.create_task(self._run_orchestrator(orchestrator, payload))
        self._session_manager.register_task(task)

    async def _run_orchestrator(self, orchestrator: OrchestratorLike, payload: PromptPayload) -> None:
        """Drive ``orchestrator.run`` and surface failures as error events."""
        try:
            await orchestrator.run(
                prompt=payload.text,
                mode=payload.mode,
                execution_mode=payload.executionMode,
                clock_period=payload.clockPeriod,
            )
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 - report any orchestrator failure
            logger.exception("Agent orchestrator run failed")
            await self._emit(_error_message(f"Agent execution failed: {exc}", code="agent_error"))

    async def _handle_user_response(self, websocket: WebSocket, payload: UserResponsePayload) -> None:
        """Deliver a user's answer to the orchestrator's pending ask_user."""
        delivered = await self._deliver_to_orchestrator(
            ("resolve_user_response", "deliver_user_response", "submit_user_response", "provide_user_response", "resume_with_response"),
            payload.text,
        )
        if not delivered:
            await self._send(websocket, _error_message("No pending question to answer.", code="no_pending_question"))

    async def _handle_confirm_step(self, websocket: WebSocket, payload: ConfirmStepPayload) -> None:
        """Deliver a Manual_Mode step confirmation to the orchestrator."""
        delivered = await self._deliver_to_orchestrator(
            ("deliver_confirmation", "submit_confirmation", "confirm_step", "resume_with_confirmation"),
            payload.proceed,
        )
        if not delivered:
            await self._send(websocket, _error_message("No step awaiting confirmation.", code="no_pending_step"))

    async def _deliver_to_orchestrator(self, method_names: Sequence[str], value: object) -> bool:
        """Route a user-driven value to the orchestrator via duck typing."""
        if self._orchestrator is None:
            return False
        return await _call_first_available(self._orchestrator, method_names, value)

    async def _handle_save_code(self, websocket: WebSocket, payload: SaveCodePayload) -> None:
        """Persist editor contents to the sandboxed session workspace."""
        workspace_root = self._session_manager.get_workspace_path()
        result = await write_verilog(payload.filename, payload.content, workspace_root=workspace_root)
        if result.status != "success":
            await self._send(
                websocket,
                _error_message(f"Failed to save {payload.filename}: {result.output}", code="save_failed"),
            )

    # -- outbound helpers ----------------------------------------------------

    async def _emit(self, message: ServerMessage) -> None:
        """Buffer ``message`` and push it to the active connection.

        This is the callback handed to the orchestrator. Sending is a direct
        ``await`` with no batching, so messages reach the client effectively
        immediately (Req 7.2, within 100 ms). Every emitted message is buffered
        first so a reconnecting client can be replayed (Req 7.5), even if the send
        fails because the socket has dropped.
        """
        self._buffer.add(message)
        active = self._active
        if active is not None:
            await self._send(active, message, buffer=False)

    async def _send(self, websocket: WebSocket, message: ServerMessage, buffer: bool = False) -> None:
        """Serialize and send ``message`` on ``websocket`` (best effort)."""
        if buffer:
            self._buffer.add(message)
        try:
            await websocket.send_json(serialize_server_message(message))
        except (WebSocketDisconnect, RuntimeError) as exc:
            # Socket dropped mid-send; the message is already buffered for replay.
            logger.warning("Failed to send message over WebSocket: %s", exc)

    @staticmethod
    async def _safe_close(websocket: WebSocket, code: int, reason: str) -> None:
        """Close ``websocket`` without raising if it is already gone."""
        try:
            if websocket.application_state != WebSocketState.DISCONNECTED:
                await websocket.close(code=code, reason=reason)
        except RuntimeError as exc:  # pragma: no cover - defensive
            logger.debug("Ignoring error while closing displaced socket: %s", exc)


# ---------------------------------------------------------------------------
# Router / app wiring
# ---------------------------------------------------------------------------

# A module-level endpoint instance backs the router so all connections share one
# session manager and one reconnection buffer. Tasks 6.4 / 14.2 wire the router
# (and orchestrator factory) into the FastAPI app.
_endpoint = WebSocketEndpoint()


def get_endpoint() -> WebSocketEndpoint:
    """Return the shared endpoint instance (useful for wiring/tests)."""
    return _endpoint


def configure_endpoint(
    session_manager: Optional[SessionManager] = None,
    orchestrator_factory: Optional[OrchestratorFactory] = None,
    buffer: Optional[MessageBuffer] = None,
) -> WebSocketEndpoint:
    """Replace the shared endpoint with one built from the given collaborators.

    Lets later integration wiring (e.g. task 14.2) inject a configured
    ``SessionManager`` and a concrete orchestrator factory without editing this
    module.
    """
    global _endpoint
    _endpoint = WebSocketEndpoint(
        session_manager=session_manager,
        orchestrator_factory=orchestrator_factory,
        buffer=buffer,
    )
    return _endpoint


router = APIRouter()


@router.websocket("/ws")
async def websocket_route(websocket: WebSocket) -> None:
    """WebSocket endpoint at ``/ws`` (Req 7.1)."""
    await _endpoint.handle(websocket)


def register(app) -> None:
    """Register the WebSocket route on a FastAPI ``app``.

    Exposed so ``main.py`` (task 6.4 / 14.2) can wire the endpoint without this
    module importing the app, e.g. ``ws_handler.register(app)``.
    """
    app.include_router(router)
