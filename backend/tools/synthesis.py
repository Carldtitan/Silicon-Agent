"""Yosys synthesis tool wrapper.

Synthesizes a Verilog design into a gate-level JSON netlist using Yosys and
derives approximate PPA (Power, Performance, Area) metrics from the result.

Requirements covered: 12.1, 12.2, 12.3, 12.4, 12.5.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import tempfile

from models import PPAMetrics, ToolResult

# --- Constants ---

CLOCK_PERIOD_MIN: float = 0.1
CLOCK_PERIOD_MAX: float = 1000.0

# Configurable via the SYNTH_TIMEOUT_SECONDS environment variable (default 120).
SYNTHESIS_TIMEOUT_SECONDS: float = float(os.environ.get("SYNTH_TIMEOUT_SECONDS", "120"))

# Path to a sky130 (or other) liberty .lib file for real standard-cell mapping.
# When set and the file exists, synthesis performs technology mapping and
# reports real cell counts (and area when available); otherwise it falls back
# to a generic, setup-free flow.
SKY130_LIBERTY: str | None = os.environ.get("SKY130_LIBERTY")

# Maximum size (chars) of Yosys stderr/stdout we retain in a result.
_OUTPUT_TRUNCATE_CHARS: int = 10_000


# --- Clock period validation helper (testable in isolation) ---


def is_clock_period_in_range(clock_period: float) -> bool:
    """Return True iff ``clock_period`` is within the accepted range.

    The Synthesis_Tool accepts a clock period (in nanoseconds) only when it
    falls inside the inclusive range [CLOCK_PERIOD_MIN, CLOCK_PERIOD_MAX]. Any
    value outside this range (including NaN) is rejected.

    Validates: Requirements 12.1
    """
    # NaN comparisons are always False, which correctly rejects NaN.
    return CLOCK_PERIOD_MIN <= clock_period <= CLOCK_PERIOD_MAX


# --- Netlist analysis helpers ---


def _is_sequential_cell(cell_type: str) -> bool:
    """Heuristically classify a Yosys cell type as sequential (state-holding)."""
    lowered = cell_type.lower()
    return "dff" in lowered or "latch" in lowered or "sdff" in lowered


def _count_gates(netlist: dict, stat_output: str) -> int:
    """Extract the total gate (cell) count.

    Prefers the count reported by the Yosys ``stat`` command; falls back to
    counting cells in the JSON netlist if the stat line is unavailable.
    """
    match = re.search(r"Number of cells:\s*(\d+)", stat_output)
    if match:
        return int(match.group(1))

    total = 0
    for module in netlist.get("modules", {}).values():
        total += len(module.get("cells", {}))
    return total


def _parse_chip_area(stat_output: str) -> float | None:
    """Extract the chip area (um^2) from Yosys ``stat -liberty`` output.

    When standard-cell mapping is performed against a liberty file, Yosys
    prints a line like ``Chip area for module '\\top': 1234.567890``. Returns
    the parsed area as a float, or ``None`` when no area line is present.
    """
    match = re.search(r"Chip area[^:]*:\s*([0-9]+(?:\.[0-9]+)?)", stat_output)
    if match:
        try:
            return float(match.group(1))
        except ValueError:
            return None
    return None


def estimate_path_depth(module: dict) -> int:
    """Estimate the longest combinational path depth (in gate levels).

    Builds a directed graph of combinational cells (edge A -> B when a cell A
    drives a net bit consumed by cell B) and computes the longest chain.
    Sequential cells act as path boundaries: a register output starts a fresh
    combinational path. Returns at least 1 to keep downstream division safe.
    """
    cells = module.get("cells", {})
    if not cells:
        return 1

    driver_of_bit: dict[int, str] = {}
    cell_inputs: dict[str, list[int]] = {}
    cell_is_seq: dict[str, bool] = {}

    for name, cell in cells.items():
        cell_is_seq[name] = _is_sequential_cell(cell.get("type", ""))
        directions = cell.get("port_directions", {})
        connections = cell.get("connections", {})
        inputs: list[int] = []
        for port, bits in connections.items():
            direction = directions.get(port)
            if direction == "output":
                for bit in bits:
                    if isinstance(bit, int):
                        driver_of_bit[bit] = name
            elif direction == "input":
                for bit in bits:
                    if isinstance(bit, int):
                        inputs.append(bit)
        cell_inputs[name] = inputs

    memo: dict[str, int] = {}
    visiting: set[str] = set()

    def depth(name: str) -> int:
        if name in memo:
            return memo[name]
        if name in visiting:  # cycle guard
            return 0
        visiting.add(name)
        best = 0
        for bit in cell_inputs.get(name, []):
            driver = driver_of_bit.get(bit)
            if driver is None or driver == name:
                continue
            if cell_is_seq.get(driver):
                # Sequential boundary: combinational path restarts here.
                continue
            best = max(best, depth(driver))
        visiting.discard(name)
        memo[name] = best + 1
        return memo[name]

    max_depth = 0
    for name in cells:
        if cell_is_seq.get(name):
            continue
        max_depth = max(max_depth, depth(name))

    return max(max_depth, 1)


def _select_module(netlist: dict, top_module: str) -> dict:
    """Return the netlist module dict for ``top_module`` (or first available)."""
    modules = netlist.get("modules", {})
    if top_module in modules:
        return modules[top_module]
    # Fall back to the first module if the top name is not present verbatim.
    for module in modules.values():
        return module
    return {}


def _truncate(text: str) -> str:
    if len(text) <= _OUTPUT_TRUNCATE_CHARS:
        return text
    return text[:_OUTPUT_TRUNCATE_CHARS] + "\n...[truncated]"


# --- Main entry point ---


async def run_synthesis(
    filename: str, top_module: str, clock_period: float
) -> ToolResult:
    """Synthesize a Verilog file with Yosys and return netlist + PPA metrics.

    Args:
        filename: Path to the Verilog source file.
        top_module: Name of the top module to synthesize.
        clock_period: Target clock period in nanoseconds (0.1 .. 1000.0).

    Returns:
        ToolResult with status "success", "error", or "timeout".
    """
    # Requirement 12.3: file must exist and be non-empty before invoking Yosys.
    if not os.path.isfile(filename):
        return ToolResult(
            status="error",
            output=f"Verilog file not found: {filename}",
        )
    if os.path.getsize(filename) == 0:
        return ToolResult(
            status="error",
            output=f"Verilog file is empty: {filename}",
        )

    # Requirement 12.1: clock period must be within the accepted range.
    if not is_clock_period_in_range(clock_period):
        return ToolResult(
            status="error",
            output=(
                f"Clock period {clock_period} ns is out of range; must be "
                f"between {CLOCK_PERIOD_MIN} and {CLOCK_PERIOD_MAX} ns."
            ),
        )

    # Run Yosys from the file's directory so paths with spaces don't break the
    # command string, and write the JSON netlist to a temp file we read back.
    work_dir = os.path.dirname(os.path.abspath(filename)) or "."
    source_name = os.path.basename(filename)

    netlist_fd, netlist_path = tempfile.mkstemp(
        suffix=".json", prefix="netlist_", dir=work_dir
    )
    os.close(netlist_fd)
    netlist_name = os.path.basename(netlist_path)

    # When a liberty file is available, perform real standard-cell technology
    # mapping so the reported cell count and area reflect the sky130 PDK
    # (Requirement 12.2). Otherwise fall back to a generic, setup-free flow.
    use_liberty = bool(SKY130_LIBERTY) and os.path.isfile(SKY130_LIBERTY)
    if use_liberty:
        liberty_abs = os.path.abspath(SKY130_LIBERTY)
        # read_verilog -> synth -> dfflibmap -> abc -> stat/write_json, all
        # mapped against the liberty file for real area/cell numbers.
        script = (
            f"read_verilog {source_name}; "
            f"synth -top {top_module}; "
            f"dfflibmap -liberty {liberty_abs!r}; "
            f"abc -liberty {liberty_abs!r}; "
            f"write_json {netlist_name}; "
            f"stat -liberty {liberty_abs!r}"
        )
    else:
        # Requirement 12.1: read_verilog -> synth -top <module> -> write_json.
        script = (
            f"read_verilog {source_name}; "
            f"synth -top {top_module}; "
            f"write_json {netlist_name}; "
            f"stat"
        )

    try:
        try:
            process = await asyncio.create_subprocess_exec(
                "yosys",
                "-p",
                script,
                cwd=work_dir,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
        except FileNotFoundError:
            return ToolResult(
                status="error",
                output=(
                    "Yosys binary not found. Ensure 'yosys' is installed and "
                    "available on PATH."
                ),
            )

        # Requirement 12.5: enforce the configured timeout, terminating on expiry.
        try:
            stdout_b, stderr_b = await asyncio.wait_for(
                process.communicate(), timeout=SYNTHESIS_TIMEOUT_SECONDS
            )
        except asyncio.TimeoutError:
            process.kill()
            await process.wait()
            return ToolResult(
                status="timeout",
                output=(
                    f"Synthesis exceeded the {int(SYNTHESIS_TIMEOUT_SECONDS)}-"
                    "second limit and was terminated."
                ),
            )

        stdout = stdout_b.decode("utf-8", errors="replace")
        stderr = stderr_b.decode("utf-8", errors="replace")

        # Requirement 12.4: surface Yosys stderr on synthesis failure.
        if process.returncode != 0:
            detail = stderr.strip() or stdout.strip() or "unknown error"
            return ToolResult(
                status="error",
                output=f"Yosys synthesis failed:\n{_truncate(detail)}",
            )

        # Parse the JSON netlist produced by write_json.
        try:
            with open(netlist_path, encoding="utf-8") as handle:
                netlist = json.load(handle)
        except (OSError, json.JSONDecodeError) as exc:
            return ToolResult(
                status="error",
                output=f"Failed to read Yosys JSON netlist: {exc}",
            )

        # Requirement 12.2: derive PPA metrics.
        gate_count = _count_gates(netlist, stdout)
        module = _select_module(netlist, top_module)
        path_depth = estimate_path_depth(module)
        critical_path_ns = clock_period / path_depth

        # Real area is only reported when mapping against a liberty file.
        area_um2 = _parse_chip_area(stdout) if use_liberty else None

        metrics = PPAMetrics(
            gate_count=gate_count,
            critical_path_ns=critical_path_ns,
            area_um2=area_um2,
        )

        area_note = (
            f", area {area_um2:.2f} um^2" if area_um2 is not None else ""
        )
        return ToolResult(
            status="success",
            output=(
                f"Synthesis succeeded: {gate_count} cells, estimated critical "
                f"path {critical_path_ns:.4f} ns (depth {path_depth}){area_note}."
            ),
            data={
                "netlist": netlist,
                "ppa": metrics.model_dump(),
            },
        )
    finally:
        # Clean up the temporary netlist file.
        try:
            os.remove(netlist_path)
        except OSError:
            pass
