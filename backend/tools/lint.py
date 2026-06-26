"""Verilator-based lint tool wrapper.

Provides ``run_lint`` which checks a Verilog/SystemVerilog source file for
syntax errors and synthesizability issues by invoking ``verilator --lint-only``.

Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7
"""

from __future__ import annotations

import asyncio
import os

from models import ToolResult

# --- Constants ---

#: File extensions accepted by the lint tool. Matching is case-sensitive
#: (see Property 16 / Requirement 10.5).
SUPPORTED_EXTENSIONS: tuple[str, ...] = (".v", ".sv")

#: Maximum number of characters of diagnostic output retained (Requirement 10.3).
MAX_DIAGNOSTIC_CHARS: int = 10_000

#: Wall-clock timeout for the Verilator process in seconds (Requirement 10.7).
#: Configurable via the LINT_TIMEOUT_SECONDS environment variable (default 30).
LINT_TIMEOUT_SECONDS: float = float(os.environ.get("LINT_TIMEOUT_SECONDS", "30"))


def has_supported_extension(filename: str) -> bool:
    """Return True if ``filename`` ends with a supported Verilog extension.

    Matching is case-sensitive: only lowercase ``.v`` and ``.sv`` are accepted,
    as required by Requirement 10.5 / Property 16. This is intentionally a
    standalone, side-effect-free helper so it can be exercised in isolation.
    """
    return filename.endswith(SUPPORTED_EXTENSIONS)


def _truncate(text: str, limit: int = MAX_DIAGNOSTIC_CHARS) -> str:
    """Truncate ``text`` to at most ``limit`` characters."""
    if len(text) <= limit:
        return text
    return text[:limit]


async def run_lint(filename: str) -> ToolResult:
    """Lint a Verilog/SystemVerilog file with ``verilator --lint-only``.

    Args:
        filename: Path to the Verilog/SystemVerilog file to check.

    Returns:
        A :class:`ToolResult` whose ``status`` is one of:
            - ``"clean"``: Verilator reported zero errors and zero warnings.
            - ``"error"``: the file was rejected, missing, the tool was
              unavailable, or Verilator reported diagnostics.
            - ``"timeout"``: Verilator did not finish within the time limit.
        ``data`` always carries the ``filename`` that was checked.
    """
    # Requirement 10.5: reject unsupported file types before touching the FS.
    if not has_supported_extension(filename):
        return ToolResult(
            status="error",
            output=(
                f"Unsupported file type: '{filename}'. "
                "Expected a file with a .v or .sv extension."
            ),
            data={"filename": filename},
        )

    # Requirement 10.4: file must exist; do not invoke Verilator otherwise.
    if not os.path.isfile(filename):
        return ToolResult(
            status="error",
            output=f"File not found: '{filename}'.",
            data={"filename": filename},
        )

    # Requirement 10.1: execute Verilator in lint-only mode.
    try:
        process = await asyncio.create_subprocess_exec(
            "verilator",
            "--lint-only",
            filename,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except FileNotFoundError:
        # Requirement 10.6: Verilator missing from PATH.
        return ToolResult(
            status="error",
            output="Linting tool unavailable: 'verilator' was not found on the system PATH.",
            data={"filename": filename},
        )
    except OSError as exc:
        # Requirement 10.6: Verilator failed to start for some other reason.
        return ToolResult(
            status="error",
            output=f"Linting tool unavailable: failed to start Verilator ({exc}).",
            data={"filename": filename},
        )

    # Requirement 10.7: enforce a 30-second timeout, terminating on overrun.
    try:
        stdout_bytes, stderr_bytes = await asyncio.wait_for(
            process.communicate(), timeout=LINT_TIMEOUT_SECONDS
        )
    except asyncio.TimeoutError:
        process.kill()
        # Reap the killed process so it does not linger as a zombie.
        try:
            await process.communicate()
        except Exception:
            pass
        return ToolResult(
            status="timeout",
            output=(
                f"Linting timed out after {int(LINT_TIMEOUT_SECONDS)} seconds; "
                "the Verilator process was terminated."
            ),
            data={"filename": filename},
        )

    stdout = stdout_bytes.decode("utf-8", errors="replace")
    stderr = stderr_bytes.decode("utf-8", errors="replace")
    diagnostics = "\n".join(part for part in (stdout, stderr) if part.strip()).strip()

    # Requirement 10.2: a clean run (rc == 0 and no diagnostics) -> "clean".
    if process.returncode == 0 and not diagnostics:
        return ToolResult(
            status="clean",
            output="",
            data={"filename": filename, "errors": 0, "warnings": 0},
        )

    # Requirement 10.3: errors/warnings -> "error" with truncated diagnostics.
    truncated = _truncate(diagnostics)
    return ToolResult(
        status="error",
        output=truncated,
        data={
            "filename": filename,
            "returncode": process.returncode,
            "truncated": len(diagnostics) > MAX_DIAGNOSTIC_CHARS,
        },
    )
