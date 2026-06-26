"""Property-based tests for the HTTP error retry policy.

# Feature: silicon-agent, Property 12: For any HTTP error response: if the
# status code is 429, the system SHALL retry after the Retry-After header value
# (or 5 seconds if absent), up to 3 retries. If the status code is 4xx (other
# than 429) the request SHALL not be retried. If the status code is 5xx or a
# timeout, the system SHALL retry up to 3 times with exponential backoff before
# halting.

Validates: Requirements 8.4, 8.5, 8.6

These tests exercise the pure decision helper ``decide_retry`` in
``backend.maas_client`` across randomized status codes, attempt numbers,
timeout flags, and optional ``Retry-After`` values.
"""

from __future__ import annotations

from hypothesis import given, settings
from hypothesis import strategies as st

from maas_client import (
    DEFAULT_RETRY_AFTER_SECONDS,
    MAX_RETRIES,
    _BACKOFF_BASE_SECONDS,
    _BACKOFF_CAP_SECONDS,
    decide_retry,
)


def _expected_backoff(attempt: int) -> float:
    """Mirror of the policy's exponential backoff: min(2^(attempt-1), cap)."""
    return min(_BACKOFF_BASE_SECONDS * (2 ** (attempt - 1)), _BACKOFF_CAP_SECONDS)


# Attempt numbers span both within-budget (1..MAX_RETRIES) and exhausted
# (MAX_RETRIES+1 .. 6) ranges so both branches are covered.
attempts = st.integers(min_value=1, max_value=6)

# Optional Retry-After values, including None to exercise the default fallback.
retry_after_values = st.one_of(
    st.none(),
    st.floats(min_value=0.0, max_value=300.0, allow_nan=False, allow_infinity=False),
)


@settings(max_examples=200)
@given(retry_after=retry_after_values, attempt=attempts)
def test_429_retries_with_retry_after_or_default(retry_after, attempt):
    """429 is retryable within budget; delay honors Retry-After else default."""
    decision = decide_retry(
        status_code=429,
        is_timeout=False,
        attempt=attempt,
        retry_after=retry_after,
        max_retries=MAX_RETRIES,
    )

    expected_delay = (
        retry_after if retry_after is not None else DEFAULT_RETRY_AFTER_SECONDS
    )

    if attempt <= MAX_RETRIES:
        assert decision.should_retry is True
        assert decision.delay == expected_delay
        assert decision.reason == "rate_limit"
    else:
        # Retry budget exhausted: no further retry regardless of Retry-After.
        assert decision.should_retry is False


@settings(max_examples=200)
@given(
    status_code=st.integers(min_value=400, max_value=499).filter(lambda c: c != 429),
    attempt=attempts,
    is_timeout=st.booleans(),
    retry_after=retry_after_values,
)
def test_4xx_other_than_429_never_retried(status_code, attempt, is_timeout, retry_after):
    """Any 4xx other than 429 is a client error and must never be retried.

    A genuine HTTP client error is non-retryable even on the first attempt.
    Note: a concurrent timeout flag would change the classification, so this
    property is asserted for true HTTP-status client errors (is_timeout False).
    """
    decision = decide_retry(
        status_code=status_code,
        is_timeout=False,
        attempt=attempt,
        retry_after=retry_after,
        max_retries=MAX_RETRIES,
    )
    assert decision.should_retry is False
    assert decision.reason == "client_error"


@settings(max_examples=200)
@given(
    status_code=st.integers(min_value=500, max_value=599),
    attempt=attempts,
    retry_after=retry_after_values,
)
def test_5xx_retries_with_exponential_backoff(status_code, attempt, retry_after):
    """5xx is retryable within budget using exponential backoff, then halts."""
    decision = decide_retry(
        status_code=status_code,
        is_timeout=False,
        attempt=attempt,
        retry_after=retry_after,
        max_retries=MAX_RETRIES,
    )

    if attempt <= MAX_RETRIES:
        assert decision.should_retry is True
        assert decision.delay == _expected_backoff(attempt)
        assert decision.delay <= _BACKOFF_CAP_SECONDS
        assert decision.reason == "server_error"
    else:
        assert decision.should_retry is False


@settings(max_examples=200)
@given(
    # status_code is None for transport-level timeouts/connection errors.
    status_code=st.one_of(st.none(), st.integers(min_value=400, max_value=599)),
    attempt=attempts,
    retry_after=retry_after_values,
)
def test_timeout_retries_with_exponential_backoff(status_code, attempt, retry_after):
    """A timeout is retryable within budget with exponential backoff.

    The timeout classification takes precedence over a 4xx status, but 429
    still maps to the rate-limit branch first in the policy, so 429 is excluded
    here to isolate the timeout backoff behavior.
    """
    if status_code == 429:
        status_code = None

    decision = decide_retry(
        status_code=status_code,
        is_timeout=True,
        attempt=attempt,
        retry_after=retry_after,
        max_retries=MAX_RETRIES,
    )

    if attempt <= MAX_RETRIES:
        assert decision.should_retry is True
        assert decision.delay == _expected_backoff(attempt)
        assert decision.delay <= _BACKOFF_CAP_SECONDS
        assert decision.reason == "timeout"
    else:
        assert decision.should_retry is False


@settings(max_examples=200)
@given(
    status_code=st.integers(min_value=400, max_value=599),
    attempt=attempts,
    is_timeout=st.booleans(),
    retry_after=retry_after_values,
)
def test_no_retry_once_budget_exhausted(status_code, attempt, is_timeout, retry_after):
    """Across the whole 4xx-5xx range, exceeding max_retries halts retrying."""
    decision = decide_retry(
        status_code=status_code,
        is_timeout=is_timeout,
        attempt=attempt,
        retry_after=retry_after,
        max_retries=MAX_RETRIES,
    )
    if attempt > MAX_RETRIES:
        assert decision.should_retry is False
