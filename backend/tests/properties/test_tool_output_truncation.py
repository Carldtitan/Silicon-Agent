"""Property-based tests for tool output truncation.

# Feature: silicon-agent, Property 15: For any tool output string of length L:
# lint diagnostics SHALL be truncated to max 10,000 characters; simulation logs
# SHALL be truncated to max 50,000 characters; individual test failure messages
# SHALL be truncated to max 2,000 characters; compiler errors SHALL be truncated
# to max 10,000 characters; Python tracebacks SHALL be truncated to max 5,000
# characters.

Validates: Requirements 10.3, 11.2, 11.3, 11.4, 11.5
"""

from __future__ import annotations

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from tools.util import (
    COMPILER_ERROR_LIMIT,
    FAILURE_MESSAGE_LIMIT,
    LINT_OUTPUT_LIMIT,
    SIM_OUTPUT_LIMIT,
    TRACEBACK_LIMIT,
    truncate,
)

# The five real truncation limits enforced by the EDA tool wrappers, each
# mapped to the requirement it validates.
LIMITS = [
    pytest.param(LINT_OUTPUT_LIMIT, id="lint_diagnostics_10000"),       # Req 10.3
    pytest.param(SIM_OUTPUT_LIMIT, id="simulation_logs_50000"),         # Req 11.2
    pytest.param(FAILURE_MESSAGE_LIMIT, id="failure_message_2000"),     # Req 11.3
    pytest.param(COMPILER_ERROR_LIMIT, id="compiler_errors_10000"),     # Req 11.4
    pytest.param(TRACEBACK_LIMIT, id="python_traceback_5000"),          # Req 11.5
]


def test_limit_constants_match_spec():
    """The constants must equal the values mandated by the requirements."""
    assert LINT_OUTPUT_LIMIT == 10_000
    assert SIM_OUTPUT_LIMIT == 50_000
    assert FAILURE_MESSAGE_LIMIT == 2_000
    assert COMPILER_ERROR_LIMIT == 10_000
    assert TRACEBACK_LIMIT == 5_000


@pytest.mark.parametrize("limit", LIMITS)
@settings(max_examples=100)
@given(text=st.text(max_size=120_000))
def test_truncate_never_exceeds_limit(limit, text):
    """For any string of arbitrary length, truncation stays within the limit.

    # Feature: silicon-agent, Property 15: tool output truncated to its limit.
    Validates: Requirements 10.3, 11.2, 11.3, 11.4, 11.5
    """
    result = truncate(text, limit)
    assert len(result) <= limit


@pytest.mark.parametrize("limit", LIMITS)
@settings(max_examples=100)
@given(data=st.data())
def test_truncate_preserves_strings_within_limit(limit, data):
    """Strings already within the limit are returned unchanged.

    # Feature: silicon-agent, Property 15: under-limit output passes through.
    Validates: Requirements 10.3, 11.2, 11.3, 11.4, 11.5
    """
    text = data.draw(st.text(max_size=limit))
    assert len(text) <= limit  # generator invariant
    result = truncate(text, limit)
    assert result == text


@pytest.mark.parametrize("limit", LIMITS)
@settings(max_examples=100)
@given(data=st.data())
def test_truncate_over_limit_is_capped(limit, data):
    """Strings longer than the limit are strictly capped at the limit length.

    # Feature: silicon-agent, Property 15: over-limit output is truncated.
    Validates: Requirements 10.3, 11.2, 11.3, 11.4, 11.5
    """
    # Build a string guaranteed to exceed the limit. Hypothesis cannot
    # directly generate strings of fixed multi-thousand length, so we draw a
    # small, varied prefix and pad it with filler to push past the limit.
    prefix = data.draw(st.text(max_size=200))
    extra = data.draw(st.integers(min_value=1, max_value=5_000))
    text = prefix + "X" * (limit - len(prefix) + extra)
    assert len(text) > limit  # construction invariant
    result = truncate(text, limit)
    assert len(result) <= limit
    assert result != text  # truncation must have changed the string
