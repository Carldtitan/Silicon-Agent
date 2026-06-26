"""Unit tests for the Icarus Verilog + cocotb simulation tool wrapper.

These tests cover behavior that does not require the EDA toolchain to be
installed: file validation, top-level module detection, output truncation,
and graceful handling of a missing simulator.
"""

from __future__ import annotations

from pathlib import Path
from unittest import mock

import pytest

from tools import simulation
from tools.simulation import run_simulation
from tools.util import (
    COMPILER_ERROR_LIMIT,
    FAILURE_MESSAGE_LIMIT,
    SIM_OUTPUT_LIMIT,
    TRACEBACK_LIMIT,
    truncate,
)


# --- File validation (Requirement 11.6) ---


async def test_missing_design_file_reports_design(tmp_path: Path) -> None:
    tb = tmp_path / "tb.py"
    tb.write_text("# testbench\n", encoding="utf-8")

    result = await run_simulation(str(tmp_path / "nope.v"), str(tb))

    assert result.status == "error"
    assert "nope.v" in result.output


async def test_missing_testbench_file_reports_testbench(tmp_path: Path) -> None:
    design = tmp_path / "design.v"
    design.write_text("module m(input a); endmodule\n", encoding="utf-8")

    result = await run_simulation(str(design), str(tmp_path / "missing_tb.py"))

    assert result.status == "error"
    assert "missing_tb.py" in result.output


# --- Tool availability (Requirement 11.1 graceful degradation) ---


async def REDACTED(tmp_path: Path) -> None:
    design = tmp_path / "design.v"
    design.write_text("module m(input a); endmodule\n", encoding="utf-8")
    tb = tmp_path / "tb.py"
    tb.write_text("# testbench\n", encoding="utf-8")

    with mock.patch.object(simulation.shutil, "which", return_value=None):
        result = await run_simulation(str(design), str(tb))

    assert result.status == "error"
    assert "unavailable" in result.output.lower()


# --- Top-level module detection ---


def test_detect_toplevel_single_module() -> None:
    src = "module adder(input a, output y); endmodule"
    assert simulation._detect_toplevel(src) == "adder"


def test_detect_toplevel_picks_uninstantiated() -> None:
    src = (
        "module leaf(input a, output y); endmodule\n"
        "module top(input a, output y); leaf u0(.a(a), .y(y)); endmodule\n"
    )
    assert simulation._detect_toplevel(src) == "top"


def test_detect_toplevel_handles_parameterized_instance() -> None:
    src = (
        "module reg_n #(parameter W=8)(input clk); endmodule\n"
        "module top(input clk); reg_n #(.W(4)) u0(.clk(clk)); endmodule\n"
    )
    assert simulation._detect_toplevel(src) == "top"


def REDACTED() -> None:
    assert simulation._detect_toplevel("// just a comment\n") is None


# --- Results parsing ---


def test_parse_results_all_pass(tmp_path: Path) -> None:
    xml = tmp_path / "results.xml"
    xml.write_text(
        '<testsuites><testsuite name="s">'
        '<testcase name="test_a" classname="tb"/>'
        '<testcase name="test_b" classname="tb"/>'
        "</testsuite></testsuites>",
        encoding="utf-8",
    )
    parsed = simulation._parse_results(xml)
    assert parsed is not None
    total, passed, failures = parsed
    assert total == 2
    assert passed == 2
    assert failures == []


def test_parse_results_with_failure(tmp_path: Path) -> None:
    xml = tmp_path / "results.xml"
    xml.write_text(
        '<testsuites><testsuite name="s">'
        '<testcase name="test_a" classname="tb"/>'
        '<testcase name="test_b" classname="tb">'
        '<failure message="assert 1 == 2">detail line</failure>'
        "</testcase></testsuite></testsuites>",
        encoding="utf-8",
    )
    parsed = simulation._parse_results(xml)
    assert parsed is not None
    total, passed, failures = parsed
    assert total == 2
    assert passed == 1
    assert len(failures) == 1
    assert failures[0][0] == "test_b"
    assert "assert 1 == 2" in failures[0][1]


def test_parse_results_missing_file(tmp_path: Path) -> None:
    assert simulation._parse_results(tmp_path / "absent.xml") is None


# --- Traceback extraction (Requirement 11.5) ---


def test_extract_traceback_present() -> None:
    log = (
        "some cocotb startup output\n"
        "Traceback (most recent call last):\n"
        '  File "tb.py", line 1\n'
        "ImportError: boom\n"
    )
    tb = simulation._extract_traceback(log)
    assert tb is not None
    assert tb.startswith("Traceback (most recent call last):")


def test_extract_traceback_absent() -> None:
    assert simulation._extract_traceback("all good here") is None


# --- Truncation limits (Requirement 11.2-11.5 / Property 15) ---


@pytest.mark.parametrize(
    "limit",
    [SIM_OUTPUT_LIMIT, FAILURE_MESSAGE_LIMIT, COMPILER_ERROR_LIMIT, TRACEBACK_LIMIT],
)
def test_truncate_respects_limit(limit: int) -> None:
    text = "x" * (limit + 5_000)
    result = truncate(text, limit)
    assert len(result) <= limit


def test_truncate_no_change_when_short() -> None:
    assert truncate("hello", 100) == "hello"
