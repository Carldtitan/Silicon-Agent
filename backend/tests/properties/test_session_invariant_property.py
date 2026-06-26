"""Property-based test for the single active session invariant.

# Feature: silicon-agent, Property 20: For any sequence of WebSocket connection
# events, at every point in time the backend SHALL have at most 1 active session.
# When a new connection arrives while a session is active, the previous session
# SHALL be cancelled and its workspace files deleted before the new session begins.

**Validates: Requirements 18.1, 18.2, 18.4**

Strategy
--------
We model WebSocket connection lifecycle events as an abstract event sequence and
drive a real ``SessionManager`` through them, asserting the single-active-session
invariant holds *throughout* the sequence (not just at the end):

* ``create``   -> a new connection arrives (``create_session``); we assert a fresh,
                  unique id is issued, it replaces the previous one, any previously
                  registered in-progress operations are cancelled, and the workspace
                  is empty immediately afterwards.
* ``register`` -> the orchestrator spawns a long-running operation for the active
                  session (``register_task``).
* ``write``    -> working files are written into the workspace (so a subsequent
                  ``create`` can be observed to delete them).
* ``cancel``   -> the active session's operations are cancelled (``cancel_active``).

Each Hypothesis example runs against its own fresh temporary workspace directory
(never ``/app/workspace``). The async manager is driven via ``asyncio.run`` so the
test function itself is synchronous, giving each example an isolated event loop.
"""

from __future__ import annotations

import asyncio
import shutil
import tempfile
from pathlib import Path

from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from session import SessionManager

EVENTS = ["create", "register", "write", "cancel"]

event_sequences = st.lists(st.sampled_from(EVENTS), min_size=0, max_size=25)


async def _make_long_running_task() -> asyncio.Task:
    """Create and start a task that blocks until cancelled, returning once running."""
    started = asyncio.Event()

    async def _block() -> None:
        started.set()
        await asyncio.sleep(3600)

    task = asyncio.create_task(_block())
    # Ensure the coroutine has actually begun executing before we register it, so it
    # is genuinely "in progress" when a displacing session arrives.
    await started.wait()
    return task


async def _drive_events(events: list[str], workspace_root: Path) -> None:
    """Drive a SessionManager through ``events`` asserting invariants throughout."""
    mgr = SessionManager(workspace_root=str(workspace_root))
    seen_ids: set[str] = set()
    # Operations registered for the current session that are still in-progress.
    in_progress: list[asyncio.Task] = []
    write_counter = 0

    def assert_single_active() -> None:
        sid = mgr.active_session_id
        # At most one active session: the id is either a single string or None.
        assert sid is None or isinstance(sid, str)
        assert mgr.has_active_session() == (sid is not None)

    # Invariant holds from the very start (no session active yet).
    assert mgr.active_session_id is None
    assert_single_active()

    try:
        for event in events:
            if event == "create":
                prev_id = mgr.active_session_id
                displaced_tasks = list(in_progress)

                new_id = await mgr.create_session()

                # A brand-new, unique id is issued for every session.
                assert isinstance(new_id, str) and new_id
                assert new_id not in seen_ids, "session id was reused"
                seen_ids.add(new_id)

                # The new session replaces the previous active id.
                assert mgr.active_session_id == new_id
                if prev_id is not None:
                    assert new_id != prev_id

                # Displacing an active session cancels its in-progress operations
                # before the new session begins.
                for task in displaced_tasks:
                    assert task.cancelled() or task.done()
                in_progress = []

                # The workspace is empty immediately after a successful create:
                # all prior-session artifacts have been deleted.
                assert workspace_root.exists()
                assert list(workspace_root.iterdir()) == [], (
                    "workspace not cleared on new session"
                )

            elif event == "register":
                task = await _make_long_running_task()
                mgr.register_task(task)
                in_progress.append(task)

            elif event == "write":
                # Simulate working files (Verilog/testbench/netlist) being created
                # in the active workspace between sessions.
                wp = mgr.get_workspace_path()
                wp.mkdir(parents=True, exist_ok=True)
                write_counter += 1
                (wp / f"design_{write_counter}.v").write_text(
                    "module m; endmodule", encoding="utf-8"
                )
                # Occasionally nest a directory to exercise recursive deletion.
                if write_counter % 3 == 0:
                    sub = wp / f"sub_{write_counter}"
                    sub.mkdir(exist_ok=True)
                    (sub / "tb.py").write_text("# testbench", encoding="utf-8")

            elif event == "cancel":
                displaced_tasks = list(in_progress)
                await mgr.cancel_active()
                for task in displaced_tasks:
                    assert task.cancelled() or task.done()
                in_progress = []

            # The single-active-session invariant holds after every single event.
            assert_single_active()
    finally:
        # Clean up any tasks still pending so the event loop closes without leaks.
        await mgr.cancel_active()


@settings(max_examples=200, deadline=None, suppress_health_check=[HealthCheck.too_slow])
@given(events=event_sequences)
def test_single_active_session_invariant(events: list[str]) -> None:
    workspace_root = Path(tempfile.mkdtemp(prefix="silicon_session_prop_"))
    try:
        asyncio.run(_drive_events(events, workspace_root))
    finally:
        shutil.rmtree(workspace_root, ignore_errors=True)
