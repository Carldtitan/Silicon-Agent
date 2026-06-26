"""Property-based test for the WebSocket message serialization invariant.

# Feature: silicon-agent, Property 9: For any server event (thinking, tool_call,
# tool_result, code_update, error, status, finish, ask_user), the serialized JSON
# message SHALL contain a `type` string field and a `payload` object field.
# Deserializing then re-serializing SHALL produce an equivalent message (round-trip).

**Validates: Requirements 7.4**

Strategy
--------
We build valid :class:`ServerMessage` instances of *every* declared variant using
composite Hypothesis strategies, one per ``type``:

* ``thinking``    -> ThinkingPayload{content}
* ``tool_call``   -> ToolCallPayload{tool, args(dict)}
* ``tool_result`` -> ToolResultPayload{tool, result: ToolResult{status, output, data?}}
* ``code_update`` -> CodeUpdatePayload{filename, content}
* ``error``       -> ErrorPayload{message, code?}
* ``status``      -> StatusPayload{stage in lint/simulation/synthesis,
                                   state in idle/running/passed/failed}
* ``finish``      -> FinishPayload{summary, artifacts(dict)}
* ``ask_user``    -> AskUserPayload{question}

For each generated message we assert the serialized form is a dict with a string
``type`` field and a dict ``payload`` field, and that the round-trip
``deserialize_server_message(serialize_server_message(m))`` reconstructs an equal
message (and re-serializes to an identical dict).
"""

from __future__ import annotations

from hypothesis import given, settings
from hypothesis import strategies as st

from models import (
    AskUserPayload,
    CodeUpdatePayload,
    ErrorPayload,
    FinishPayload,
    ServerMessage,
    StatusPayload,
    ThinkingPayload,
    ToolCallPayload,
    ToolResult,
    ToolResultPayload,
)
from ws_handler import deserialize_server_message, serialize_server_message

# ---------------------------------------------------------------------------
# Building blocks
# ---------------------------------------------------------------------------

# JSON-representable leaf values for free-form dict payloads (args / artifacts /
# ToolResult.data). Kept JSON-safe so model_dump(mode="json") round-trips exactly.
_json_leaves = st.one_of(
    st.none(),
    st.booleans(),
    st.integers(min_value=-(10**9), max_value=10**9),
    st.floats(allow_nan=False, allow_infinity=False, width=32),
    st.text(max_size=50),
)


def _json_dicts():
    """A recursive strategy for small JSON-compatible dicts (string keys)."""
    return st.recursive(
        _json_leaves,
        lambda children: st.one_of(
            st.lists(children, max_size=4),
            st.dictionaries(st.text(max_size=20), children, max_size=4),
        ),
        max_leaves=8,
    ).filter(lambda v: isinstance(v, dict)) | st.dictionaries(
        st.text(max_size=20), _json_leaves, max_size=4
    )


_text = st.text(max_size=120)
_PIPELINE_STAGES = ["lint", "simulation", "synthesis"]
_STAGE_STATES = ["idle", "running", "passed", "failed"]


# ---------------------------------------------------------------------------
# Composite strategies — one valid ServerMessage per declared type
# ---------------------------------------------------------------------------


@st.composite
def thinking_messages(draw) -> ServerMessage:
    return ServerMessage(type="thinking", payload=ThinkingPayload(content=draw(_text)))


@st.composite
def tool_call_messages(draw) -> ServerMessage:
    return ServerMessage(
        type="tool_call",
        payload=ToolCallPayload(tool=draw(_text), args=draw(_json_dicts())),
    )


@st.composite
def tool_result_messages(draw) -> ServerMessage:
    result = ToolResult(
        status=draw(st.sampled_from(["success", "error", "timeout"])),
        output=draw(_text),
        data=draw(st.one_of(st.none(), _json_dicts())),
    )
    return ServerMessage(
        type="tool_result",
        payload=ToolResultPayload(tool=draw(_text), result=result),
    )


@st.composite
def code_update_messages(draw) -> ServerMessage:
    return ServerMessage(
        type="code_update",
        payload=CodeUpdatePayload(filename=draw(_text), content=draw(_text)),
    )


@st.composite
def error_messages(draw) -> ServerMessage:
    return ServerMessage(
        type="error",
        payload=ErrorPayload(
            message=draw(_text), code=draw(st.one_of(st.none(), _text))
        ),
    )


@st.composite
def status_messages(draw) -> ServerMessage:
    return ServerMessage(
        type="status",
        payload=StatusPayload(
            stage=draw(st.sampled_from(_PIPELINE_STAGES)),
            state=draw(st.sampled_from(_STAGE_STATES)),
        ),
    )


@st.composite
def finish_messages(draw) -> ServerMessage:
    return ServerMessage(
        type="finish",
        payload=FinishPayload(summary=draw(_text), artifacts=draw(_json_dicts())),
    )


@st.composite
def ask_user_messages(draw) -> ServerMessage:
    return ServerMessage(type="ask_user", payload=AskUserPayload(question=draw(_text)))


def server_messages() -> st.SearchStrategy[ServerMessage]:
    """Any valid ServerMessage, drawn uniformly across all eight variants."""
    return st.one_of(
        thinking_messages(),
        tool_call_messages(),
        tool_result_messages(),
        code_update_messages(),
        error_messages(),
        status_messages(),
        finish_messages(),
        ask_user_messages(),
    )


_ALL_TYPES = {
    "thinking",
    "tool_call",
    "tool_result",
    "code_update",
    "error",
    "status",
    "finish",
    "ask_user",
}


# ---------------------------------------------------------------------------
# Property 9
# ---------------------------------------------------------------------------


@settings(max_examples=200)
@given(message=server_messages())
def test_server_message_serialization_round_trips(message: ServerMessage) -> None:
    """type/payload shape holds and serialize→deserialize→serialize is stable."""
    serialized = serialize_server_message(message)

    # Shape invariant: a string `type` field and a dict `payload` field.
    assert isinstance(serialized, dict)
    assert isinstance(serialized.get("type"), str)
    assert serialized["type"] in _ALL_TYPES
    assert isinstance(serialized.get("payload"), dict)

    # Round-trip invariant: deserialize then compare for model equality.
    restored = deserialize_server_message(serialized)
    assert restored == message

    # And re-serializing produces an equivalent dict.
    assert serialize_server_message(restored) == serialized
