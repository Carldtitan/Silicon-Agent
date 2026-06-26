"""Property-based tests for synthesis clock period range validation.

# Feature: silicon-agent, Property 17: For any clock period value P, the
# synthesis tool SHALL accept it only if 0.1 <= P <= 1000.0. Values outside
# this range SHALL be rejected with an error.

Validates: Requirements 12.1
"""

from __future__ import annotations

import math

from hypothesis import given, settings
from hypothesis import strategies as st

from tools.synthesis import (
    CLOCK_PERIOD_MAX,
    CLOCK_PERIOD_MIN,
    is_clock_period_in_range,
)

# At least 100 iterations per the task requirement.
_SETTINGS = settings(max_examples=200)


@_SETTINGS
@given(
    st.floats(
        min_value=CLOCK_PERIOD_MIN,
        max_value=CLOCK_PERIOD_MAX,
        allow_nan=False,
        allow_infinity=False,
    )
)
def test_in_range_values_are_accepted(clock_period: float) -> None:
    """Any value within [0.1, 1000.0] inclusive is accepted."""
    assert is_clock_period_in_range(clock_period) is True


@_SETTINGS
@given(
    st.floats(allow_nan=False, allow_infinity=False).filter(
        lambda p: p < CLOCK_PERIOD_MIN
    )
)
def test_values_below_minimum_are_rejected(clock_period: float) -> None:
    """Any finite value strictly below the minimum is rejected."""
    assert is_clock_period_in_range(clock_period) is False


@_SETTINGS
@given(
    st.floats(allow_nan=False, allow_infinity=False).filter(
        lambda p: p > CLOCK_PERIOD_MAX
    )
)
def test_values_above_maximum_are_rejected(clock_period: float) -> None:
    """Any finite value strictly above the maximum is rejected."""
    assert is_clock_period_in_range(clock_period) is False


@_SETTINGS
@given(st.floats(allow_nan=True, allow_infinity=True))
def test_acceptance_matches_inclusive_range_definition(clock_period: float) -> None:
    """Acceptance is equivalent to lying within the inclusive range.

    This covers NaN and +/-inf alongside ordinary floats: the helper must
    return True exactly when the value is a real number inside the bounds.
    """
    expected = (
        not math.isnan(clock_period)
        and CLOCK_PERIOD_MIN <= clock_period <= CLOCK_PERIOD_MAX
    )
    assert is_clock_period_in_range(clock_period) is expected


def test_boundary_values_explicit() -> None:
    """Exact boundaries are accepted; just outside them is rejected."""
    assert is_clock_period_in_range(CLOCK_PERIOD_MIN) is True
    assert is_clock_period_in_range(CLOCK_PERIOD_MAX) is True
    assert is_clock_period_in_range(math.nextafter(CLOCK_PERIOD_MIN, 0.0)) is False
    assert is_clock_period_in_range(math.nextafter(CLOCK_PERIOD_MAX, math.inf)) is False


def test_nan_and_infinity_explicit() -> None:
    """NaN and infinities are rejected."""
    assert is_clock_period_in_range(math.nan) is False
    assert is_clock_period_in_range(math.inf) is False
    assert is_clock_period_in_range(-math.inf) is False
