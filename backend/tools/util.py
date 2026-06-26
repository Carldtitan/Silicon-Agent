"""Shared utilities for EDA tool wrappers.

Centralizes output truncation so that lint, simulation, and synthesis
wrappers enforce consistent limits. Property 15 (tool output truncation)
validates these limits across tools, so the limits live here as the single
source of truth.
"""

from __future__ import annotations

# --- Truncation limits (in characters) ---
# Lint diagnostics (Requirement 10.3)
LINT_OUTPUT_LIMIT = 10_000
# Simulation standard output log (Requirement 11.2)
SIM_OUTPUT_LIMIT = 50_000
# Individual test failure message (Requirement 11.3)
FAILURE_MESSAGE_LIMIT = 2_000
# Compiler (iverilog) error output (Requirement 11.4)
COMPILER_ERROR_LIMIT = 10_000
# Python traceback from testbench errors (Requirement 11.5)
TRACEBACK_LIMIT = 5_000

_TRUNCATION_NOTICE = "\n...[truncated]"


def truncate(text: str, limit: int) -> str:
    """Truncate ``text`` so the result is at most ``limit`` characters.

    When truncation occurs, a short notice is appended, but the returned
    string is still guaranteed to be no longer than ``limit`` characters.

    Args:
        text: The string to truncate.
        limit: Maximum number of characters allowed in the result.

    Returns:
        ``text`` unchanged when it already fits within ``limit``; otherwise a
        truncated string of length ``<= limit``.

    Raises:
        ValueError: If ``limit`` is negative.
    """
    if limit < 0:
        raise ValueError("limit must be non-negative")
    if len(text) <= limit:
        return text
    # Reserve room for the notice only if it fits; otherwise hard-cut.
    if limit > len(_TRUNCATION_NOTICE):
        return text[: limit - len(_TRUNCATION_NOTICE)] + _TRUNCATION_NOTICE
    return text[:limit]
