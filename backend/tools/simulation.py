"""Icarus Verilog + cocotb simulation tool wrapper.

Runs a cocotb Python testbench against a Verilog design using Icarus Verilog
as the simulator. The flow mirrors what cocotb's runner performs internally:

    1. Compile the Verilog design with ``iverilog`` into a ``.vvp`` image.
    2. Run the image with ``vvp``, loading the cocotb VPI plugin and pointing
       cocotb at the Python testbench module via environment variables
       (``MODULE``, ``TOPLEVEL``, ``TOPLEVEL_LANG``, ``PYTHONPATH``).
    3. Parse cocotb's JUnit-style results XML for pass/fail status, test
       counts, and per-test failure messages.

Implements Requirements 11.1 - 11.7.
"""

from __future__ import annotations

import asyncio
import os
import re
import shutil
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

from models import ToolResult

from .util import (
    COMPILER_ERROR_LIMIT,
    FAILURE_MESSAGE_LIMIT,
    SIM_OUTPUT_LIMIT,
    TRACEBACK_LIMIT,
    truncate,
)

# Total wall-clock budget for compile + simulate (Requirement 11.7).
# Configurable via the SIM_TIMEOUT_SECONDS environment variable (default 120).
SIMULATION_TIMEOUT_SECONDS = float(os.environ.get("SIM_TIMEOUT_SECONDS", "120"))

# Regex to find Verilog module declarations and instantiations.
_MODULE_DECL_RE = re.compile(r"\bmodule\s+([A-Za-z_]\w*)", re.MULTILINE)
_TRACEBACK_MARKER = "Traceback (most recent call last)"


async def run_simulation(design_file: str, testbench_file: str) -> ToolResult:
    """Run a cocotb simulation of ``design_file`` driven by ``testbench_file``.

    Args:
        design_file: Path to the Verilog design source (``.v``).
        testbench_file: Path to the cocotb Python testbench (``.py``).

    Returns:
        A :class:`ToolResult` whose ``status`` is one of ``"success"``,
        ``"error"``, or ``"timeout"``. On success ``data`` reports the test
        counts; on failure ``data`` carries the failing test details.
    """
    # --- Requirement 11.6: validate both files exist before doing anything. ---
    design_path = Path(design_file)
    testbench_path = Path(testbench_file)

    if not design_path.is_file():
        return ToolResult(
            status="error",
            output=f"Design file not found or not readable: {design_file}",
        )
    if not testbench_path.is_file():
        return ToolResult(
            status="error",
            output=f"Testbench file not found or not readable: {testbench_file}",
        )

    # --- Locate the EDA toolchain; fail gracefully if missing. ---
    iverilog = shutil.which("iverilog")
    vvp = shutil.which("vvp")
    if iverilog is None or vvp is None:
        missing = "iverilog" if iverilog is None else "vvp"
        return ToolResult(
            status="error",
            output=(
                f"Simulation tool unavailable: '{missing}' was not found on the "
                "system PATH. Icarus Verilog must be installed to run simulations."
            ),
        )

    cocotb_config = await _resolve_cocotb_plugin()
    if cocotb_config is None:
        return ToolResult(
            status="error",
            output=(
                "Simulation tool unavailable: the cocotb VPI plugin for Icarus "
                "Verilog could not be located. Ensure cocotb is installed."
            ),
        )
    lib_dir, lib_name = cocotb_config

    try:
        design_source = design_path.read_text(encoding="utf-8", errors="replace")
    except OSError as exc:
        return ToolResult(
            status="error",
            output=f"Design file could not be read: {design_file} ({exc})",
        )

    toplevel = _detect_toplevel(design_source)
    if toplevel is None:
        return ToolResult(
            status="error",
            output=(
                f"No Verilog module declaration found in design file: {design_file}"
            ),
        )

    module_name = testbench_path.stem
    build_dir = Path(tempfile.mkdtemp(prefix="sim_build_"))
    sim_image = build_dir / "sim.vvp"
    results_xml = build_dir / "results.xml"

    loop = asyncio.get_event_loop()
    deadline = loop.time() + SIMULATION_TIMEOUT_SECONDS

    try:
        # --- Step 1: compile with iverilog (Requirements 11.1, 11.4). ---
        compile_cmd = [
            iverilog,
            "-o",
            str(sim_image),
            "-g2012",
            "-s",
            toplevel,
            str(design_path),
        ]
        compile_result = await _exec(
            compile_cmd,
            cwd=build_dir,
            timeout=max(0.0, deadline - loop.time()),
        )
        if compile_result is None:
            return _timeout_result()

        compile_rc, compile_out, compile_err = compile_result
        if compile_rc != 0:
            combined = _join_streams(compile_out, compile_err)
            return ToolResult(
                status="error",
                output=truncate(
                    "Verilog compilation failed (iverilog):\n" + combined,
                    COMPILER_ERROR_LIMIT,
                ),
                data={"stage": "compile", "returncode": compile_rc},
            )

        # --- Step 2: run with vvp + cocotb VPI plugin (Requirement 11.1). ---
        run_env = _build_cocotb_env(
            module_name=module_name,
            toplevel=toplevel,
            testbench_dir=testbench_path.resolve().parent,
            results_xml=results_xml,
        )
        run_cmd = [vvp, "-M", lib_dir, "-m", lib_name, str(sim_image)]
        run_result = await _exec(
            run_cmd,
            cwd=build_dir,
            timeout=max(0.0, deadline - loop.time()),
            env=run_env,
        )
        if run_result is None:
            return _timeout_result()

        _run_rc, run_out, run_err = run_result
        combined_log = _join_streams(run_out, run_err)

        # --- Step 3: interpret results. ---
        parsed = _parse_results(results_xml)
        if parsed is None:
            # No usable results file -> testbench failed to load/execute.
            # Surface a Python traceback if present (Requirement 11.5).
            traceback_text = _extract_traceback(combined_log)
            if traceback_text is not None:
                return ToolResult(
                    status="error",
                    output=truncate(
                        "cocotb testbench error:\n" + traceback_text,
                        TRACEBACK_LIMIT,
                    ),
                    data={"stage": "testbench"},
                )
            return ToolResult(
                status="error",
                output=truncate(
                    "Simulation produced no results. Output:\n" + combined_log,
                    SIM_OUTPUT_LIMIT,
                ),
                data={"stage": "simulation"},
            )

        total, passed, failures = parsed

        if failures:
            # --- Requirement 11.3: report each failed test, truncated. ---
            failure_lines = [
                f"{name}: {truncate(message, FAILURE_MESSAGE_LIMIT)}"
                for name, message in failures
            ]
            summary = (
                f"Simulation failed: {len(failures)} of {total} test(s) failed."
            )
            # Include the full simulator log so the actual cocotb error/traceback
            # for each failing test is visible — the per-test results.xml message
            # is generic ("Test failed with RANDOM_SEED=..."); the real cause
            # (assertion error, exception, signal-access error) is printed to the
            # cocotb stdout captured here.
            detail = (
                summary
                + "\n\n"
                + "\n\n".join(failure_lines)
                + "\n\n--- Simulator log ---\n"
                + combined_log
            )
            return ToolResult(
                status="error",
                output=truncate(detail, SIM_OUTPUT_LIMIT),
                data={
                    "total": total,
                    "passed": passed,
                    "failed": len(failures),
                    "failures": [
                        {
                            "name": name,
                            "message": truncate(message, FAILURE_MESSAGE_LIMIT),
                        }
                        for name, message in failures
                    ],
                    "log": truncate(combined_log, SIM_OUTPUT_LIMIT),
                },
            )

        # --- Requirement 11.2: all tests passed. ---
        return ToolResult(
            status="success",
            output=truncate(
                f"Simulation passed: {passed}/{total} test(s) passed.\n\n"
                + combined_log,
                SIM_OUTPUT_LIMIT,
            ),
            data={"total": total, "passed": passed, "failed": 0},
        )
    finally:
        shutil.rmtree(build_dir, ignore_errors=True)


def _detect_toplevel(verilog_source: str) -> str | None:
    """Best-effort detection of the top-level module name in a design file.

    The top module is taken to be a declared module that is not instantiated
    by any other module in the same file. If that is ambiguous, the first
    declared module is used.
    """
    declared = _MODULE_DECL_RE.findall(verilog_source)
    if not declared:
        return None

    # A module instantiation looks like ``<type> <instance> (`` where <type>
    # is one of the declared module names.
    not_instantiated = []
    for name in declared:
        inst_re = re.compile(
            r"\b" + re.escape(name) + r"\s+[A-Za-z_]\w*\s*(?:#\s*\([^;]*\))?\s*\(",
        )
        if inst_re.search(verilog_source) is None:
            not_instantiated.append(name)

    if len(not_instantiated) == 1:
        return not_instantiated[0]
    if not_instantiated:
        # Prefer the last-declared uninstantiated module (common convention).
        for name in reversed(declared):
            if name in not_instantiated:
                return name
    return declared[0]


async def _resolve_cocotb_plugin() -> tuple[str, str] | None:
    """Return ``(lib_dir, lib_name)`` for the cocotb Icarus VPI plugin.

    Prefers the ``cocotb-config`` CLI; falls back to importing cocotb.
    Returns ``None`` if the plugin cannot be located.
    """
    cocotb_config = shutil.which("cocotb-config")
    if cocotb_config is not None:
        lib_dir = await _capture(cocotb_config, ["--lib-dir"])
        lib_name = await _capture(cocotb_config, ["--lib-name", "vpi", "icarus"])
        if lib_dir and lib_name and Path(lib_dir).is_dir():
            return lib_dir, lib_name

    # Fallback: derive the directory from the installed cocotb package.
    try:
        import cocotb  # noqa: PLC0415  (deferred import: optional dependency)
    except ImportError:
        return None

    pkg_dir = Path(cocotb.__file__).resolve().parent
    for candidate in (pkg_dir / "libs", pkg_dir):
        if candidate.is_dir():
            for entry in candidate.iterdir():
                stem = entry.name
                if "cocotbvpi_icarus" in stem:
                    name = stem
                    if name.startswith("lib"):
                        name = name[3:]
                    name = name.split(".")[0]
                    return str(candidate), name
    return None


async def _capture(executable: str, args: list[str]) -> str | None:
    """Run a short command and return its trimmed stdout, or ``None``."""
    try:
        proc = await asyncio.create_subprocess_exec(
            executable,
            *args,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        stdout, _stderr = await asyncio.wait_for(proc.communicate(), timeout=10.0)
    except (OSError, asyncio.TimeoutError):
        return None
    if proc.returncode != 0:
        return None
    return stdout.decode("utf-8", errors="replace").strip() or None


def _build_cocotb_env(
    *,
    module_name: str,
    toplevel: str,
    testbench_dir: Path,
    results_xml: Path,
) -> dict[str, str]:
    """Construct the environment cocotb needs to find and run the testbench."""
    env = os.environ.copy()
    existing_pythonpath = env.get("PYTHONPATH", "")
    testbench_dir_str = str(testbench_dir)
    env["PYTHONPATH"] = (
        testbench_dir_str + os.pathsep + existing_pythonpath
        if existing_pythonpath
        else testbench_dir_str
    )
    # cocotb test discovery
    env["MODULE"] = module_name
    env["COCOTB_TEST_MODULES"] = module_name  # cocotb 2.x compatibility
    env["TOPLEVEL"] = toplevel
    env["COCOTB_TOPLEVEL"] = toplevel
    env["TOPLEVEL_LANG"] = "verilog"
    env["COCOTB_TOPLEVEL_LANG"] = "verilog"
    # Results file (both legacy and current variable names)
    env["COCOTB_RESULTS_FILE"] = str(results_xml)
    env["RESULTS_FILE"] = str(results_xml)
    return env


async def _exec(
    cmd: list[str],
    *,
    cwd: Path,
    timeout: float,
    env: dict[str, str] | None = None,
) -> tuple[int, str, str] | None:
    """Run ``cmd`` with a timeout.

    Returns ``(returncode, stdout, stderr)`` or ``None`` if the timeout was
    exceeded (in which case the process is terminated).
    """
    if timeout <= 0:
        return None
    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            cwd=str(cwd),
            env=env,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except OSError:
        # Binary disappeared between the PATH check and execution.
        return (127, "", f"Failed to start process: {cmd[0]}")

    try:
        stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError:
        _kill(proc)
        try:
            await asyncio.wait_for(proc.wait(), timeout=5.0)
        except asyncio.TimeoutError:
            pass
        return None

    return (
        proc.returncode if proc.returncode is not None else -1,
        stdout.decode("utf-8", errors="replace"),
        stderr.decode("utf-8", errors="replace"),
    )


def _kill(proc: asyncio.subprocess.Process) -> None:
    """Terminate a subprocess, escalating to kill if needed."""
    try:
        proc.kill()
    except ProcessLookupError:
        pass


def _parse_results(
    results_xml: Path,
) -> tuple[int, int, list[tuple[str, str]]] | None:
    """Parse cocotb's JUnit-style results file.

    Returns ``(total, passed, failures)`` where ``failures`` is a list of
    ``(test_name, message)`` tuples, or ``None`` if the file is absent or
    cannot be parsed.
    """
    if not results_xml.is_file():
        return None
    try:
        tree = ET.parse(results_xml)
    except ET.ParseError:
        return None

    root = tree.getroot()
    testcases = root.iter("testcase")

    total = 0
    failures: list[tuple[str, str]] = []
    for case in testcases:
        total += 1
        name = case.get("name") or "<unnamed test>"
        problem = case.find("failure")
        if problem is None:
            problem = case.find("error")
        if problem is not None:
            message = problem.get("message") or ""
            detail = (problem.text or "").strip()
            full = message if not detail else f"{message}\n{detail}".strip()
            failures.append((name, full or "test failed"))

    if total == 0:
        return None
    passed = total - len(failures)
    return total, passed, failures


def _extract_traceback(log: str) -> str | None:
    """Return the Python traceback portion of ``log`` if one is present."""
    idx = log.find(_TRACEBACK_MARKER)
    if idx == -1:
        return None
    return log[idx:].strip()


def _join_streams(stdout: str, stderr: str) -> str:
    """Combine stdout and stderr into a single log string."""
    parts = [part for part in (stdout.strip(), stderr.strip()) if part]
    return "\n".join(parts)


def _timeout_result() -> ToolResult:
    """Build the standard timeout result (Requirement 11.7)."""
    return ToolResult(
        status="timeout",
        output=(
            "Simulation timed out: execution exceeded the "
            f"{int(SIMULATION_TIMEOUT_SECONDS)}-second limit and was terminated."
        ),
    )
