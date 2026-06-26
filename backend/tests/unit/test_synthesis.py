"""Unit tests for the Yosys synthesis tool wrapper helpers and guards."""

import pytest

from tools.synthesis import (
    CLOCK_PERIOD_MAX,
    CLOCK_PERIOD_MIN,
    _count_gates,
    _select_module,
    estimate_path_depth,
    is_clock_period_in_range,
    run_synthesis,
)


# --- Clock period validation helper ---


def test_clock_period_bounds_inclusive():
    assert is_clock_period_in_range(CLOCK_PERIOD_MIN)
    assert is_clock_period_in_range(CLOCK_PERIOD_MAX)
    assert is_clock_period_in_range(10.0)


def test_clock_period_out_of_range_rejected():
    assert not is_clock_period_in_range(CLOCK_PERIOD_MIN - 0.01)
    assert not is_clock_period_in_range(CLOCK_PERIOD_MAX + 0.01)
    assert not is_clock_period_in_range(0.0)
    assert not is_clock_period_in_range(-5.0)


def test_clock_period_nan_rejected():
    assert not is_clock_period_in_range(float("nan"))


# --- Gate count extraction ---


def test_count_gates_prefers_stat_output():
    netlist = {"modules": {"top": {"cells": {"a": {}, "b": {}}}}}
    assert _count_gates(netlist, "Number of cells:    7") == 7


def test_count_gates_falls_back_to_cell_count():
    netlist = {"modules": {"top": {"cells": {"a": {}, "b": {}, "c": {}}}}}
    assert _count_gates(netlist, "no stat line present") == 3


# --- Combinational path depth estimation ---


def _two_gate_chain_with_register():
    return {
        "cells": {
            "g1": {
                "type": "$and",
                "port_directions": {"A": "input", "B": "input", "Y": "output"},
                "connections": {"A": [2], "B": [3], "Y": [4]},
            },
            "g2": {
                "type": "$or",
                "port_directions": {"A": "input", "B": "input", "Y": "output"},
                "connections": {"A": [4], "B": [5], "Y": [6]},
            },
            "r1": {
                "type": "$dff",
                "port_directions": {"D": "input", "Q": "output"},
                "connections": {"D": [6], "Q": [7]},
            },
        }
    }


def test_path_depth_chain():
    # g1 feeds g2, so the longest combinational chain is depth 2.
    assert estimate_path_depth(_two_gate_chain_with_register()) == 2


def test_path_depth_empty_module_is_one():
    assert estimate_path_depth({}) == 1
    assert estimate_path_depth({"cells": {}}) == 1


def test_select_module_prefers_named_then_first():
    netlist = {"modules": {"alu": {"x": 1}, "other": {"y": 2}}}
    assert _select_module(netlist, "alu") == {"x": 1}
    # Unknown name falls back to the first available module.
    assert _select_module(netlist, "missing") in ({"x": 1}, {"y": 2})


# --- Early-return guards (no Yosys binary required) ---


@pytest.mark.asyncio
async def test_missing_file_returns_error(tmp_path):
    result = await run_synthesis(str(tmp_path / "nope.v"), "top", 10.0)
    assert result.status == "error"
    assert "not found" in result.output.lower()


@pytest.mark.asyncio
async def test_empty_file_returns_error(tmp_path):
    empty = tmp_path / "empty.v"
    empty.write_text("")
    result = await run_synthesis(str(empty), "top", 10.0)
    assert result.status == "error"
    assert "empty" in result.output.lower()


@pytest.mark.asyncio
async def test_out_of_range_clock_period_returns_error(tmp_path):
    design = tmp_path / "design.v"
    design.write_text("module top(); endmodule\n")
    result = await run_synthesis(str(design), "top", 5000.0)
    assert result.status == "error"
    assert "range" in result.output.lower()
