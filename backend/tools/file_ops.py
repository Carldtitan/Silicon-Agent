"""File operation tools for the agent: writing Verilog sources and reading files.

All file operations are sandboxed within a session workspace directory. Filenames
supplied by the LLM (or any caller) are validated to prevent path traversal: absolute
paths, parent (``..``) segments, and any path that resolves outside the workspace root
are rejected.

The workspace root is injectable so this module integrates cleanly with the
``SessionManager`` (implemented in a parallel task). When no explicit root is provided,
operations fall back to the configurable module default
(``SILICON_AGENT_WORKSPACE`` env var, defaulting to ``/app/workspace``).
"""

from __future__ import annotations

import asyncio
import os
from pathlib import Path, PurePosixPath, PureWindowsPath

from models import ToolResult

# Default workspace root. Configurable via environment variable so deployments and
# tests can override it; the SessionManager will pass an explicit root at call time.
DEFAULT_WORKSPACE_ROOT = os.environ.get("SILICON_AGENT_WORKSPACE", "/app/workspace")

# Maximum bytes returned by read_file to avoid flooding the conversation / transport.
MAX_READ_CHARS = 100_000


class PathTraversalError(ValueError):
    """Raised when a filename would escape the sandboxed workspace directory."""


def get_default_workspace_root() -> Path:
    """Return the module-level default workspace root as a Path."""
    return Path(DEFAULT_WORKSPACE_ROOT)


def _has_parent_segment(filename: str) -> bool:
    """Return True if the filename contains a parent (``..``) path segment.

    Checks both POSIX and Windows separators so the guard behaves consistently
    regardless of the host platform the backend runs on.
    """
    posix_parts = PurePosixPath(filename).parts
    win_parts = PureWindowsPath(filename).parts
    return ".." in posix_parts or ".." in win_parts


def resolve_safe_path(workspace_root: str | os.PathLike[str], filename: str) -> Path:
    """Resolve ``filename`` against ``workspace_root`` and guarantee containment.

    The returned path is the absolute, normalized location the caller may safely
    read from or write to. Any filename that is empty, absolute, contains a ``..``
    segment, contains a NUL byte, or otherwise resolves outside the workspace root
    raises :class:`PathTraversalError`.

    This is the single reusable sandbox helper shared by all file operations.
    """
    if not isinstance(filename, str) or not filename.strip():
        raise PathTraversalError("Filename must be a non-empty string.")

    if "\x00" in filename:
        raise PathTraversalError("Filename must not contain NUL bytes.")

    # Reject absolute paths under either separator convention (covers POSIX
    # leading "/", Windows drive letters like "C:\\", and UNC paths).
    if PurePosixPath(filename).is_absolute() or PureWindowsPath(filename).is_absolute():
        raise PathTraversalError(f"Absolute paths are not allowed: {filename!r}")

    if _has_parent_segment(filename):
        raise PathTraversalError(f"Parent directory segments ('..') are not allowed: {filename!r}")

    root = Path(workspace_root).resolve()

    # Treat backslashes as separators too, so a Windows-style relative path cannot
    # smuggle traversal past the POSIX-based join when running on Linux.
    normalized = filename.replace("\\", "/")
    candidate = (root / normalized).resolve()

    # Final containment check: the resolved path must be the root itself only for
    # directories (not valid for file ops) or a descendant of the root.
    if candidate != root and root not in candidate.parents:
        raise PathTraversalError(
            f"Resolved path escapes the workspace sandbox: {filename!r}"
        )
    if candidate == root:
        raise PathTraversalError("Filename must reference a file, not the workspace root.")

    return candidate


def _resolve_root(workspace_root: str | os.PathLike[str] | None) -> Path:
    return Path(workspace_root) if workspace_root is not None else get_default_workspace_root()


async def write_verilog(
    filename: str,
    content: str,
    workspace_root: str | os.PathLike[str] | None = None,
) -> ToolResult:
    """Write (or overwrite) a Verilog source file inside the session workspace.

    Args:
        filename: Workspace-relative filename (e.g. ``"counter.v"``).
        content: Complete Verilog source to write.
        workspace_root: Optional sandbox root. Defaults to the module workspace.

    Returns:
        ToolResult with status ``"success"`` and the bytes written, or ``"error"``
        with a human-readable message when validation or the write fails.
    """
    root = _resolve_root(workspace_root)

    try:
        target = resolve_safe_path(root, filename)
    except PathTraversalError as exc:
        return ToolResult(status="error", output=f"Invalid filename: {exc}")

    try:
        def _write() -> int:
            target.parent.mkdir(parents=True, exist_ok=True)
            return target.write_text(content, encoding="utf-8")

        bytes_written = await asyncio.to_thread(_write)
    except OSError as exc:
        return ToolResult(status="error", output=f"Failed to write {filename!r}: {exc}")

    return ToolResult(
        status="success",
        output=f"Wrote {bytes_written} characters to {filename}.",
        data={"filename": filename, "bytes_written": bytes_written},
    )


async def read_file(
    filename: str,
    workspace_root: str | os.PathLike[str] | None = None,
) -> ToolResult:
    """Read the contents of a file from the session workspace.

    Args:
        filename: Workspace-relative filename to read.
        workspace_root: Optional sandbox root. Defaults to the module workspace.

    Returns:
        ToolResult with status ``"success"`` and the file contents in ``output``,
        or ``"error"`` when the filename is invalid or the file cannot be read.
    """
    root = _resolve_root(workspace_root)

    try:
        target = resolve_safe_path(root, filename)
    except PathTraversalError as exc:
        return ToolResult(status="error", output=f"Invalid filename: {exc}")

    if not target.exists():
        return ToolResult(status="error", output=f"File not found: {filename}")
    if not target.is_file():
        return ToolResult(status="error", output=f"Not a regular file: {filename}")

    try:
        content = await asyncio.to_thread(target.read_text, "utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        return ToolResult(status="error", output=f"Failed to read {filename!r}: {exc}")

    truncated = len(content) > MAX_READ_CHARS
    body = content[:MAX_READ_CHARS]

    return ToolResult(
        status="success",
        output=body,
        data={
            "filename": filename,
            "size": len(content),
            "truncated": truncated,
        },
    )
