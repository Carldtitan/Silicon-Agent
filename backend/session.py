"""Session management for SiliconAgent.

The backend supports a SINGLE active design session at a time (Requirement 18).
``SessionManager`` owns the lifecycle of the on-disk workspace directory where all
working files (Verilog sources, testbenches, netlists) live, and enforces the
single-active-session invariant:

* At most one session is active at any point in time.
* Creating a new session while one is active first cancels the previous session's
  in-progress operations, then deletes every file in the workspace, and only then
  generates a new session ID.
* If the workspace cannot be cleared, the new session is refused (a
  :class:`WorkspaceError` is raised) rather than starting on a dirty workspace.

The workspace root is the same directory consumed by ``tools/file_ops.py`` via its
injectable ``workspace_root`` argument: callers obtain it through
:meth:`SessionManager.get_workspace_path` and pass it into the file operations.
"""

from __future__ import annotations

import asyncio
import shutil
import uuid
from pathlib import Path


class WorkspaceError(RuntimeError):
    """Raised when the session workspace cannot be prepared (e.g. cleanup failure).

    When this is raised from :meth:`SessionManager.create_session`, no new session
    is started: the manager is left with no active session so the caller can surface
    a workspace-preparation error to the frontend (Requirement 18.5).
    """


class SessionManager:
    """Single-session workspace management.

    Args:
        workspace_root: Filesystem directory that holds the active session's working
            files. Defaults to ``/app/workspace`` to match the deployment layout and
            the default used by ``tools/file_ops.py``.
    """

    def __init__(self, workspace_root: str = "/app/workspace") -> None:
        self._workspace_root = Path(workspace_root)
        self._session_id: str | None = None
        # In-progress operations registered by the orchestrator. Tracked so a new
        # session (or an explicit cancel) can interrupt them before reusing the
        # workspace.
        self._tasks: set[asyncio.Task] = set()
        # Serialises create/cancel so the single-active-session invariant holds even
        # under concurrent connection events.
        self._lock = asyncio.Lock()

    # --- Introspection ---------------------------------------------------------

    @property
    def workspace_root(self) -> Path:
        """Return the configured workspace root directory."""
        return self._workspace_root

    @property
    def active_session_id(self) -> str | None:
        """Return the current session ID, or ``None`` if no session is active."""
        return self._session_id

    def has_active_session(self) -> bool:
        """Return ``True`` if a session is currently active."""
        return self._session_id is not None

    def get_workspace_path(self) -> Path:
        """Return the path to the current session's workspace directory.

        This is the directory that should be passed as ``workspace_root`` to the
        file operation tools. The path is returned whether or not a session is
        active; the directory is guaranteed to exist after a successful
        :meth:`create_session`.
        """
        return self._workspace_root

    # --- Operation tracking ----------------------------------------------------

    def register_task(self, task: asyncio.Task) -> None:
        """Register an in-progress operation so it can be cancelled later.

        The orchestrator registers the asyncio tasks it spawns for tool execution
        so that :meth:`cancel_active` (and session displacement via
        :meth:`create_session`) can interrupt them. Completed tasks are discarded
        automatically.
        """
        if task.done():
            return
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    # --- Session lifecycle -----------------------------------------------------

    async def create_session(self) -> str:
        """Start a new session, displacing any active one.

        Enforces the single-active-session invariant by, in order:

        1. Cancelling all in-progress operations of the previous session.
        2. Deleting every file/directory inside the workspace root.
        3. Generating and recording a new session ID.

        Returns:
            The newly generated session ID.

        Raises:
            WorkspaceError: If the workspace could not be cleared. In this case no
                new session is started (``active_session_id`` becomes ``None``).
        """
        async with self._lock:
            # Step 1: cancel the previous session's in-progress operations.
            await self._cancel_active_locked()

            # Step 2: clear the workspace BEFORE creating any new working files. A
            # failure here means we refuse to start the new session.
            try:
                await asyncio.to_thread(self._clear_workspace)
            except OSError as exc:
                # The previous session is already cancelled and we cannot prepare a
                # clean workspace, so there is no usable active session.
                self._session_id = None
                raise WorkspaceError(
                    f"Failed to clear session workspace {self._workspace_root}: {exc}"
                ) from exc

            # Step 3: only now establish the new session.
            self._session_id = uuid.uuid4().hex
            return self._session_id

    async def cancel_active(self) -> None:
        """Cancel any in-progress operations for the current session.

        This interrupts tracked operations but does not clear the workspace or end
        the session identity on its own; it is used both directly and as the first
        step of session displacement in :meth:`create_session`.
        """
        async with self._lock:
            await self._cancel_active_locked()

    # --- Internal helpers ------------------------------------------------------

    async def _cancel_active_locked(self) -> None:
        """Cancel and await all tracked in-progress operations. Caller holds lock."""
        pending = [task for task in self._tasks if not task.done()]
        for task in pending:
            task.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
        self._tasks.clear()

    def _clear_workspace(self) -> None:
        """Delete all contents of the workspace root (synchronous).

        Removes every entry inside the workspace root, leaving an empty workspace
        directory. Creates the root if it does not yet exist. Raises ``OSError`` if
        any entry cannot be removed, so the caller can refuse the new session.
        """
        root = self._workspace_root
        if not root.exists():
            root.mkdir(parents=True, exist_ok=True)
            return

        for entry in root.iterdir():
            if entry.is_dir() and not entry.is_symlink():
                shutil.rmtree(entry)
            else:
                entry.unlink()
