# Feature: silicon-agent, Property 10: Message buffer delivers recent messages in
# order — For any set of buffered messages with timestamps, after a client
# reconnects, the system SHALL deliver only messages whose timestamp is less than
# 5 minutes old, and those messages SHALL be delivered in strictly ascending
# chronological order.
#
# Validates: Requirements 7.5
"""Property-based tests for ``filter_recent_messages`` (Property 10).

The unit under test is the pure helper ``filter_recent_messages(buffered, now,
max_age_seconds)`` from ``ws_handler.py``. It is the side-effect-free core of the
reconnection-delivery rule: given any collection of :class:`BufferedMessage`
entries it returns the subset that is still fresh (``now - timestamp <
max_age_seconds``), sorted ascending by ``(timestamp, sequence)``.

These tests generate lists of buffered messages whose timestamps straddle the age
window (some older than 5 minutes, some within it) with random sequence numbers,
then assert the three guarantees the property requires:

* age filter — every returned message is strictly younger than the window, and
  nothing at/over the boundary survives;
* ordering — the result is sorted in strictly ascending ``(timestamp, sequence)``
  order;
* completeness — the result equals an independent filter+sort oracle.
"""

from __future__ import annotations

from hypothesis import given, settings
from hypothesis import strategies as st

from models import ServerMessage, ThinkingPayload
from ws_handler import BUFFER_TTL_SECONDS, BufferedMessage, filter_recent_messages


def _make_message(seq: int) -> ServerMessage:
    """Build a simple, valid ServerMessage for a buffer entry's ``.message`` field."""
    return ServerMessage(type="thinking", payload=ThinkingPayload(content=f"thought-{seq}"))


# Reference "current" time. Timestamps are generated relative to this so we can
# deliberately span both sides of the 5-minute window.
NOW = 1_000_000.0


@st.composite
def buffered_messages(draw: st.DrawFn) -> tuple[list[BufferedMessage], float]:
    """Generate a list of BufferedMessage and the ``now`` to evaluate against.

    Ages range from well inside the window (newer than ``now``) to well past it
    (older than 5 minutes), including values right at the boundary, so the strict
    ``<`` comparison is exercised on both sides. ``sequence`` values are random and
    may collide across entries, exercising the tiebreaker.
    """
    count = draw(st.integers(min_value=0, max_value=40))
    # Ages relative to NOW: negative => message stamped in the "future" (still
    # fresh); around BUFFER_TTL_SECONDS => straddles the expiry boundary.
    ages = draw(
        st.lists(
            st.floats(
                min_value=-60.0,
                max_value=BUFFER_TTL_SECONDS + 120.0,
                allow_nan=False,
                allow_infinity=False,
            ),
            min_size=count,
            max_size=count,
        )
    )
    # Bias some ages to land exactly on the boundary to test the strict inequality.
    entries: list[BufferedMessage] = []
    for i, age in enumerate(ages):
        on_boundary = draw(st.booleans())
        effective_age = BUFFER_TTL_SECONDS if on_boundary else age
        seq = draw(st.integers(min_value=0, max_value=10))
        entries.append(
            BufferedMessage(
                timestamp=NOW - effective_age,
                sequence=seq,
                message=_make_message(i),
            )
        )
    # Present the entries to the helper in arbitrary order.
    shuffled = draw(st.permutations(entries))
    return list(shuffled), NOW


def _oracle(buffered: list[BufferedMessage], now: float, max_age: float) -> list[BufferedMessage]:
    """Independent filter+sort reference implementation."""
    fresh = [bm for bm in buffered if now - bm.timestamp < max_age]
    return sorted(fresh, key=lambda bm: (bm.timestamp, bm.sequence))


@settings(max_examples=200)
@given(buffered_messages())
def test_only_recent_messages_returned(data: tuple[list[BufferedMessage], float]) -> None:
    """Every returned message is strictly younger than the window; older ones drop (Property 10)."""
    buffered, now = data
    result = filter_recent_messages(buffered, now)

    for bm in result:
        assert now - bm.timestamp < BUFFER_TTL_SECONDS

    # Nothing at or beyond the boundary survives.
    returned_ids = {id(bm) for bm in result}
    for bm in buffered:
        if now - bm.timestamp >= BUFFER_TTL_SECONDS:
            assert id(bm) not in returned_ids


@settings(max_examples=200)
@given(buffered_messages())
def test_result_sorted_ascending(data: tuple[list[BufferedMessage], float]) -> None:
    """The result is ordered ascending by (timestamp, sequence) (Property 10)."""
    buffered, now = data
    result = filter_recent_messages(buffered, now)

    keys = [(bm.timestamp, bm.sequence) for bm in result]
    assert keys == sorted(keys)


@settings(max_examples=200)
@given(buffered_messages())
def test_matches_independent_oracle(data: tuple[list[BufferedMessage], float]) -> None:
    """The helper returns exactly the filtered+sorted set an oracle computes (Property 10)."""
    buffered, now = data
    result = filter_recent_messages(buffered, now)
    expected = _oracle(buffered, now, BUFFER_TTL_SECONDS)

    # Compare by identity-preserving keys so we verify both membership and order.
    assert [(bm.timestamp, bm.sequence) for bm in result] == [
        (bm.timestamp, bm.sequence) for bm in expected
    ]
    assert len(result) == len(expected)
