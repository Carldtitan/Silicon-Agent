"""Pydantic data models for SiliconAgent backend."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel


# --- Core Data Models ---


class ToolResult(BaseModel):
    """Result from any EDA tool execution."""

    status: str  # "success", "error", "timeout"
    output: str  # human-readable summary
    data: dict | None = None  # structured data (netlist JSON, metrics, etc.)


class PPAMetrics(BaseModel):
    """Power, Performance, Area metrics from synthesis."""

    gate_count: int  # total cells from Yosys stat
    critical_path_ns: float  # estimated critical path delay
    area_um2: float | None = None  # area if technology mapping available


class ConversationMessage(BaseModel):
    """Internal conversation history message format."""

    role: str  # "system", "user", "assistant", "tool"
    content: str | None = None
    tool_calls: list[dict] | None = None
    tool_call_id: str | None = None
    name: str | None = None  # tool name for role="tool"


# --- WebSocket Message Types ---

# Chat and execution modes
ChatMode = Literal["vibe", "spec"]
ExecutionMode = Literal["agent", "manual"]
PipelineStage = Literal["lint", "simulation", "synthesis"]
StageState = Literal["idle", "running", "passed", "failed"]


# Client → Server messages


class PromptPayload(BaseModel):
    """Payload for a user prompt message."""

    text: str
    mode: ChatMode
    executionMode: ExecutionMode
    clockPeriod: int | None = None


class ConfirmStepPayload(BaseModel):
    """Payload for confirming a pipeline step."""

    proceed: bool


class UserResponsePayload(BaseModel):
    """Payload for a user response to an ask_user question."""

    text: str


class SaveCodePayload(BaseModel):
    """Payload for saving code from the editor."""

    filename: str
    content: str


class ClientMessage(BaseModel):
    """Message sent from frontend to backend via WebSocket."""

    type: Literal["prompt", "confirm_step", "user_response", "save_code"]
    payload: PromptPayload | ConfirmStepPayload | UserResponsePayload | SaveCodePayload


# Server → Client messages


class ThinkingPayload(BaseModel):
    """Payload for agent thinking/reasoning content."""

    content: str


class ToolCallPayload(BaseModel):
    """Payload when a tool call is initiated."""

    tool: str
    args: dict


class ToolResultPayload(BaseModel):
    """Payload when a tool call completes."""

    tool: str
    result: ToolResult


class CodeUpdatePayload(BaseModel):
    """Payload for code generation/update events."""

    filename: str
    content: str


class ErrorPayload(BaseModel):
    """Payload for error events."""

    message: str
    code: str | None = None


class StatusPayload(BaseModel):
    """Payload for pipeline stage status updates."""

    stage: PipelineStage
    state: StageState


class FinishPayload(BaseModel):
    """Payload when the agent completes its task."""

    summary: str
    artifacts: dict


class AskUserPayload(BaseModel):
    """Payload when the agent needs user input."""

    question: str


class PlanStepModel(BaseModel):
    """A single step in the agent's declared plan."""

    id: str
    title: str
    status: Literal["pending", "in_progress", "completed"]


class PlanPayload(BaseModel):
    """Payload for the agent's step-by-step plan."""

    steps: list[PlanStepModel]


class Layout3DPayload(BaseModel):
    """Payload delivering the 3D physical layout mesh to the frontend.

    The ``mesh`` is a GDSIIMesh dict of the form
    ``{"layers": [{name, color, z_height, thickness, polygons}, ...]}`` produced by
    the place-and-route layout stage (tools/layout.py).
    """

    mesh: dict


class ServerMessage(BaseModel):
    """Message sent from backend to frontend via WebSocket."""

    type: Literal[
        "thinking",
        "tool_call",
        "tool_result",
        "code_update",
        "error",
        "status",
        "finish",
        "ask_user",
        "plan",
        "layout",
    ]
    payload: (
        ThinkingPayload
        | ToolCallPayload
        | ToolResultPayload
        | CodeUpdatePayload
        | ErrorPayload
        | StatusPayload
        | FinishPayload
        | AskUserPayload
        | PlanPayload
        | Layout3DPayload
    )
