"""Property-based tests for conversation history truncation.

# Feature: silicon-agent, Property 13: For any conversation history of length N,
# the messages sent to the LLM SHALL include the system prompt plus at most the
# 200 most recent messages (min(N, 200)), preserving chronological order.

Validates: Requirements 9.1
"""

from __future__ import annotations

from hypothesis import given, settings
from hypothesis import strategies as st

from orchestrator import build_llm_messages

MAX_HISTORY = 200

# A system message distinct from any generated history message.
SYSTEM_MESSAGE = {"role": "system", "content": "SYSTEM_PROMPT"}


def _make_history(n: int) -> list[dict]:
    """Build a history of N distinct, identifiable messages in chronological order.

    Each message carries a unique sequential index so the test can assert that
    the exact tail (and its ordering) is preserved.
    """
    return [
        {"role": "user", "content": f"msg-{i}", "seq": i}
        for i in range(n)
    ]


@settings(max_examples=200)
@given(n=st.integers(min_value=0, max_value=600))
def test_history_truncation_tail_and_order_preserved(n):
    """System prompt is first, history is the last min(N, 200) items, in order.

    # Feature: silicon-agent, Property 13: system prompt + at most 200 most
    # recent messages (min(N, 200)), preserving chronological order.
    Validates: Requirements 9.1
    """
    history = _make_history(n)
    result = build_llm_messages(SYSTEM_MESSAGE, history, max_history=MAX_HISTORY)

    # result[0] is the system message.
    assert result[0] is SYSTEM_MESSAGE

    expected_count = min(n, MAX_HISTORY)
    # len(result) - 1 == min(N, 200).
    assert len(result) - 1 == expected_count

    # The history portion equals the last min(N, 200) items in original order.
    history_portion = result[1:]
    assert history_portion == history[len(history) - expected_count:]

    # Explicitly verify chronological order via the monotonically increasing seq.
    seqs = [m["seq"] for m in history_portion]
    assert seqs == sorted(seqs)
    if expected_count:
        # Tail preserved: the last item kept is the most recent message.
        assert seqs[-1] == n - 1


@settings(max_examples=100)
@given(
    n=st.integers(min_value=0, max_value=600),
    max_history=st.integers(min_value=1, max_value=300),
)
def test_history_truncation_respects_arbitrary_max_history(n, max_history):
    """The truncation generalizes: keeps min(N, max_history) most recent items.

    # Feature: silicon-agent, Property 13: at most max_history most recent
    # messages, preserving chronological order.
    Validates: Requirements 9.1
    """
    history = _make_history(n)
    result = build_llm_messages(SYSTEM_MESSAGE, history, max_history=max_history)

    expected_count = min(n, max_history)
    assert result[0] is SYSTEM_MESSAGE
    assert len(result) - 1 == expected_count
    assert result[1:] == history[len(history) - expected_count:]
