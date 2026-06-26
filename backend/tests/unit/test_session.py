"""Unit tests for the SessionManager (Requirements 18.1-18.5)."""

from __future__ import annotations

import asyncio

import pytest

from session import SessionManager, WorkspaceError


@pytest.fixture
def workspace(tmp_path):
    return tmp_path / "workspace"


async def test_create_session_returns_id_and_activates(workspace):
    mgr = SessionManager(workspace_root=str(workspace))
    assert mgr.has_active_session() is False

    session_id = await mgr.create_session()

    assert isinstance(session_id, str) and session_id
    assert mgr.active_session_id == session_id
    assert mgr.has_active_session() is True


async def test_get_workspace_path_matches_root(workspace):
    mgr = SessionManager(workspace_root=str(workspace))
    assert mgr.get_workspace_path() == workspace
    await mgr.create_session()
    assert mgr.get_workspace_path() == workspace
    assert workspace.exists()


async def test_create_session_clears_previous_workspace(workspace):
    workspace.mkdir(parents=True)
    stale_file = workspace / "stale.v"
    stale_file.write_text("module old; endmodule", encoding="utf-8")
    nested = workspace / "sub"
    nested.mkdir()
    (nested / "tb.py").write_text("# old testbench", encoding="utf-8")

    mgr = SessionManager(workspace_root=str(workspace))
    await mgr.create_session()

    # Workspace exists but is empty after a fresh session.
    assert workspace.exists()
    assert list(workspace.iterdir()) == []


async def test_new_session_id_differs_and_only_one_active(workspace):
    mgr = SessionManager(workspace_root=str(workspace))
    first = await mgr.create_session()
    second = await mgr.create_session()

    assert first != second
    # Single active session invariant: the active session is always the latest one.
    assert mgr.active_session_id == second


async def test_creating_session_cancels_previous_in_progress_operations(workspace):
    mgr = SessionManager(workspace_root=str(workspace))
    await mgr.create_session()

    started = asyncio.Event()

    async def long_running():
        started.set()
        await asyncio.sleep(3600)

    task = asyncio.create_task(long_running())
    mgr.register_task(task)
    await started.wait()

    # Displacing the session must cancel the previous session's operations first.
    await mgr.create_session()

    assert task.cancelled() or task.done()
    with pytest.raises(asyncio.CancelledError):
        task.result()


async def test_cancel_active_cancels_operations(workspace):
    mgr = SessionManager(workspace_root=str(workspace))
    await mgr.create_session()

    started = asyncio.Event()

    async def long_running():
        started.set()
        await asyncio.sleep(3600)

    task = asyncio.create_task(long_running())
    mgr.register_task(task)
    await started.wait()

    await mgr.cancel_active()

    assert task.cancelled() or task.done()


async def test_workspace_cleanup_failure_refuses_new_session(workspace, monkeypatch):
    mgr = SessionManager(workspace_root=str(workspace))
    await mgr.create_session()

    def boom() -> None:
        raise OSError("permission denied")

    monkeypatch.setattr(mgr, "_clear_workspace", boom)

    with pytest.raises(WorkspaceError):
        await mgr.create_session()

    # On cleanup failure no session is started.
    assert mgr.has_active_session() is False
    assert mgr.active_session_id is None


async def test_create_session_creates_missing_workspace_directory(workspace):
    assert not workspace.exists()
    mgr = SessionManager(workspace_root=str(workspace))
    await mgr.create_session()
    assert workspace.is_dir()


async def test_completed_tasks_are_not_tracked(workspace):
    mgr = SessionManager(workspace_root=str(workspace))
    await mgr.create_session()

    async def quick():
        return 1

    task = asyncio.create_task(quick())
    await task
    mgr.register_task(task)  # already done, should be ignored

    # Should not raise and should complete promptly.
    await mgr.cancel_active()
