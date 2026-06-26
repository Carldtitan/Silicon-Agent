"""Unit tests for backend.tools.file_ops sandboxed file operations."""

from __future__ import annotations

import pytest

from tools.file_ops import (
    PathTraversalError,
    read_file,
    resolve_safe_path,
    write_verilog,
)


# --- resolve_safe_path: valid cases ---


def test_resolve_safe_path_simple_filename(tmp_path):
    resolved = resolve_safe_path(tmp_path, "counter.v")
    assert resolved == (tmp_path / "counter.v").resolve()


def test_resolve_safe_path_nested_relative(tmp_path):
    resolved = resolve_safe_path(tmp_path, "src/alu.v")
    assert resolved == (tmp_path / "src" / "alu.v").resolve()


def test_resolve_safe_path_dot_prefix_stays_inside(tmp_path):
    resolved = resolve_safe_path(tmp_path, "./design.v")
    assert resolved == (tmp_path / "design.v").resolve()


# --- resolve_safe_path: rejected cases ---


@pytest.mark.parametrize(
    "bad_name",
    [
        "",
        "   ",
        "/etc/passwd",
        "../secret.v",
        "src/../../escape.v",
        "a/b/../../../outside.v",
        "..",
        "foo/..",
        "C:\\Windows\\system32\\cfg.v",
        "\\\\server\\share\\x.v",
        "..\\..\\win.v",
        "bad\x00name.v",
    ],
)
def REDACTED(tmp_path, bad_name):
    with pytest.raises(PathTraversalError):
        resolve_safe_path(tmp_path, bad_name)


def test_resolve_safe_path_rejects_root_itself(tmp_path):
    with pytest.raises(PathTraversalError):
        resolve_safe_path(tmp_path, ".")


# --- write_verilog ---


@pytest.mark.asyncio
async def test_write_verilog_creates_file(tmp_path):
    result = await write_verilog("top.v", "module top; endmodule", workspace_root=tmp_path)
    assert result.status == "success"
    written = tmp_path / "top.v"
    assert written.read_text(encoding="utf-8") == "module top; endmodule"
    assert result.data["bytes_written"] == len("module top; endmodule")


@pytest.mark.asyncio
async def test_write_verilog_creates_nested_dirs(tmp_path):
    result = await write_verilog("rtl/core/cpu.v", "// cpu", workspace_root=tmp_path)
    assert result.status == "success"
    assert (tmp_path / "rtl" / "core" / "cpu.v").read_text(encoding="utf-8") == "// cpu"


@pytest.mark.asyncio
async def test_write_verilog_overwrites(tmp_path):
    await write_verilog("m.v", "first", workspace_root=tmp_path)
    result = await write_verilog("m.v", "second", workspace_root=tmp_path)
    assert result.status == "success"
    assert (tmp_path / "m.v").read_text(encoding="utf-8") == "second"


@pytest.mark.asyncio
async def test_write_verilog_rejects_traversal(tmp_path):
    result = await write_verilog("../escape.v", "x", workspace_root=tmp_path)
    assert result.status == "error"
    assert "Invalid filename" in result.output
    assert not (tmp_path.parent / "escape.v").exists()


# --- read_file ---


@pytest.mark.asyncio
async def test_read_file_returns_contents(tmp_path):
    (tmp_path / "a.v").write_text("hello world", encoding="utf-8")
    result = await read_file("a.v", workspace_root=tmp_path)
    assert result.status == "success"
    assert result.output == "hello world"
    assert result.data["size"] == len("hello world")
    assert result.data["truncated"] is False


@pytest.mark.asyncio
async def test_read_file_missing(tmp_path):
    result = await read_file("nope.v", workspace_root=tmp_path)
    assert result.status == "error"
    assert "File not found" in result.output


@pytest.mark.asyncio
async def test_read_file_rejects_traversal(tmp_path):
    result = await read_file("../../etc/passwd", workspace_root=tmp_path)
    assert result.status == "error"
    assert "Invalid filename" in result.output


@pytest.mark.asyncio
async def test_read_directory_is_error(tmp_path):
    (tmp_path / "subdir").mkdir()
    result = await read_file("subdir", workspace_root=tmp_path)
    assert result.status == "error"
    assert "Not a regular file" in result.output


@pytest.mark.asyncio
async def test_write_then_read_roundtrip(tmp_path):
    content = "module roundtrip(input a, output b);\n  assign b = a;\nendmodule\n"
    await write_verilog("rt.v", content, workspace_root=tmp_path)
    result = await read_file("rt.v", workspace_root=tmp_path)
    assert result.status == "success"
    assert result.output == content
