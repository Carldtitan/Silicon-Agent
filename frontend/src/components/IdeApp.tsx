/**
 * IdeApp — the wired IDE shell.
 *
 * This component lives inside {@link WebSocketProvider} and connects the real
 * FileExplorer, CodePane (Monaco + file tabs), VisualizationPane, PlanPanel,
 * and ChatPanel components to the live WebSocket state exposed by
 * {@link useWebSocket}. It owns the multi-file editor state derived from the
 * message stream and routes user intent back to the backend as
 * {@link ClientMessage}s.
 *
 * Layout (left -> right), one horizontal Group of 4 resizable panels:
 *   1. FILES         — collapsible project file tree (FileExplorer).
 *   2. CODE          — Monaco editor with file tabs (CodePane).
 *   3. VISUALIZATION — 3D / 2D / split viewers (VisualizationPane), full height.
 *   4. CHAT          — collapsible Chat_Interface (ChatPanel) with the pinned
 *                      PlanPanel checklist.
 *
 * Multi-file state:
 *   - `files`     — path -> content, accumulated from `code_update` messages
 *                   (the backend emits one per file it writes, including
 *                   testbenches: "rtl/alu.v", "tb/test_alu.py", ...).
 *   - `activeFile`— the file shown in the editor / highlighted in the tree.
 *   - `openTabs`  — files the user (or a code_update) has opened as tabs.
 *
 * Message routing:
 *   - code_update -> files[filename] = content, open + activate that file.
 *   - plan        -> PlanPanel checklist (pinned atop the chat pane).
 *   - finish      -> VisualizationPane netlist (2D) + chat summary.
 *   - ask_user    -> ChatPanel pause/answer composer.
 *   - thinking / tool_call / tool_result / error / status / finish -> chat
 *     bubbles via `formatServerMessage` + `appendBounded`.
 *
 * Outgoing messages:
 *   - prompt        on send (clears files/tabs/netlist/plan for the new run).
 *   - user_response on answering an ask_user question.
 *   - save_code     on editor save (Ctrl+S / Save button) for the active file.
 *   - confirm_step  on manual pipeline triggers (Manual_Mode proceed).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Group, Panel, Separator, usePanelRef } from "react-resizable-panels";

import type {
  ChatMode,
  ExecutionMode,
  GDSIIMesh,
  PlanStep,
  ServerMessage,
} from "../types";
import { useWebSocket } from "../contexts/WebSocketProvider";
import { DEFAULT_PANEL_PERCENTS_4 } from "./panelLayout";
import { useStackedLayout } from "./useStackedLayout";
import { ConnectionBanner } from "./ConnectionBanner";
import { FileExplorer } from "./FileExplorer";
import { CodePane } from "./CodePane";
import { VisualizationPane } from "./VisualizationPane";
import { ChatPanel } from "./ChatPanel";
import { PlanPanel } from "./PlanPanel";
import { SpecModeControls, DEFAULT_CLOCK_PERIOD } from "./SpecModeControls";
import { ExecutionModeToggle } from "./ExecutionModeToggle";
import {
  appendBounded,
  formatServerMessage,
  type ChatMessage,
  type ChatMessageKind,
} from "./chatPanelUtils";
import "./App.css";

const [FILES_PCT, CODE_PCT, VIZ_PCT, CHAT_PCT] = DEFAULT_PANEL_PERCENTS_4;

export function IdeApp() {
  const { status, sendMessage, lastMessage } = useWebSocket();
  const stacked = useStackedLayout();

  // --- Multi-file editor state -------------------------------------------
  const [files, setFiles] = useState<Record<string, string>>({});
  const [activeFile, setActiveFile] = useState<string | null>(null);
  const [openTabs, setOpenTabs] = useState<string[]>([]);

  // --- Plan / checklist ---------------------------------------------------
  const [plan, setPlan] = useState<PlanStep[]>([]);

  // --- Chat ---------------------------------------------------------------
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [askUserQuestion, setAskUserQuestion] = useState<string | null>(null);

  // --- Visualization ------------------------------------------------------
  const [netlist, setNetlist] = useState<Record<string, unknown> | null>(null);
  const [mesh, setMesh] = useState<GDSIIMesh | null>(null);

  // --- Modes --------------------------------------------------------------
  const [mode, setMode] = useState<ChatMode>("vibe");
  const [executionMode, setExecutionMode] = useState<ExecutionMode>("agent");
  const [clockPeriod, setClockPeriod] = useState<number>(DEFAULT_CLOCK_PERIOD);

  // --- Collapsible panels (Files + Chat) ----------------------------------
  const filesPanelRef = usePanelRef();
  const chatPanelRef = usePanelRef();
  const [filesCollapsed, setFilesCollapsed] = useState(false);
  const [chatCollapsed, setChatCollapsed] = useState(false);

  const toggleFiles = useCallback(() => {
    const panel = filesPanelRef.current;
    if (!panel) return;
    if (panel.isCollapsed()) {
      panel.expand();
    } else {
      panel.collapse();
    }
  }, [filesPanelRef]);

  const toggleChat = useCallback(() => {
    const panel = chatPanelRef.current;
    if (!panel) return;
    if (panel.isCollapsed()) {
      panel.expand();
    } else {
      panel.collapse();
    }
  }, [chatPanelRef]);

  // Input is gated on a live connection (Req 5.6).
  const inputDisabled = status !== "connected";

  // A run is "active" while any plan step is in progress; used to gate the
  // mid-execution mode-switch confirmation flow.
  const isRunning = plan.some((step) => step.status === "in_progress");

  // Monotonic id source for chat messages (stable React keys).
  const idRef = useRef(0);
  const appendChat = useCallback((kind: ChatMessageKind, text: string) => {
    idRef.current += 1;
    const message: ChatMessage = {
      id: `m${idRef.current}`,
      kind,
      text,
      timestamp: Date.now(),
    };
    setMessages((prev) => appendBounded(prev, message));
  }, []);

  // --- Incoming message routing ------------------------------------------
  // Process each new ServerMessage exactly once. The ref guards against
  // StrictMode double-invocation re-processing the same message object.
  const processedRef = useRef<ServerMessage | null>(null);
  useEffect(() => {
    const msg = lastMessage;
    if (!msg || msg === processedRef.current) {
      return;
    }
    processedRef.current = msg;

    switch (msg.type) {
      case "code_update": {
        const { filename, content } = msg.payload;
        if (filename) {
          // Accumulate the written file and surface it as the active tab so the
          // newest file the agent writes is shown.
          setFiles((prev) => ({ ...prev, [filename]: content }));
          setOpenTabs((prev) =>
            prev.includes(filename) ? prev : [...prev, filename],
          );
          setActiveFile(filename);
        }
        break;
      }
      case "plan":
        // The backend re-emits the full updated step list; replace wholesale.
        setPlan(msg.payload.steps);
        break;
      case "finish":
        // Final 2D schematic netlist (Viewer2D). Code arrives via code_update.
        setNetlist(msg.payload.artifacts?.netlist ?? null);
        break;
      case "layout":
        // Real place-and-route mesh for the 3D viewer (Viewer3D). Storing it
        // (null -> non-null) drives VisualizationPane to surface the 3D view.
        setMesh(msg.payload.mesh);
        break;
      case "ask_user":
        // Pause and surface the answer composer (Req 5.7).
        setAskUserQuestion(msg.payload.question);
        break;
      default:
        break;
    }

    // Render displayable messages as chat bubbles (Req 5.5). `code_update`
    // and `plan` return null here and are consumed by the editor/plan panel.
    const formatted = formatServerMessage(msg);
    if (formatted) {
      appendChat(formatted.kind, formatted.text);
    }
  }, [lastMessage, appendChat]);

  // --- Outgoing actions ---------------------------------------------------

  const handleSendPrompt = useCallback(
    (text: string, sendMode: ChatMode) => {
      appendChat("user", text);
      // A new run starts from a clean slate: clear files/tabs, plan, and the
      // stale visualization.
      setFiles({});
      setActiveFile(null);
      setOpenTabs([]);
      setPlan([]);
      setNetlist(null);
      setMesh(null);
      sendMessage({
        type: "prompt",
        payload: { text, mode: sendMode, executionMode, clockPeriod },
      });
    },
    [appendChat, executionMode, clockPeriod, sendMessage],
  );

  const handleSubmitAnswer = useCallback(
    (text: string) => {
      appendChat("user", text);
      setAskUserQuestion(null);
      sendMessage({ type: "user_response", payload: { text } });
    },
    [appendChat, sendMessage],
  );

  const handleSave = useCallback(
    (content: string) => {
      const filename = activeFile;
      if (filename === null) {
        return;
      }
      setFiles((prev) => ({ ...prev, [filename]: content }));
      sendMessage({
        type: "save_code",
        payload: { filename, content },
      });
    },
    [activeFile, sendMessage],
  );

  // --- File explorer / tab actions ----------------------------------------

  const handleSelectFile = useCallback((path: string) => {
    setOpenTabs((prev) => (prev.includes(path) ? prev : [...prev, path]));
    setActiveFile(path);
  }, []);

  const handleSelectTab = useCallback((path: string) => {
    setActiveFile(path);
  }, []);

  const handleCloseTab = useCallback((path: string) => {
    setOpenTabs((prev) => {
      const index = prev.indexOf(path);
      if (index === -1) {
        return prev;
      }
      const next = prev.filter((p) => p !== path);
      // If the closed tab was active, activate an adjacent tab.
      setActiveFile((current) => {
        if (current !== path) {
          return current;
        }
        if (next.length === 0) {
          return null;
        }
        const fallbackIndex = Math.min(index, next.length - 1);
        return next[fallbackIndex];
      });
      return next;
    });
  }, []);

  // Manual pipeline triggers proceed the paused step in Manual_Mode.
  const handleProceedStep = useCallback(() => {
    sendMessage({ type: "confirm_step", payload: { proceed: true } });
  }, [sendMessage]);

  // --- Pane content (shared between stacked and resizable layouts) --------

  const filesPane = (
    <FileExplorer
      files={files}
      activeFile={activeFile}
      onSelectFile={handleSelectFile}
      collapsed={filesCollapsed}
      onToggleCollapse={toggleFiles}
    />
  );

  const codePane = (
    <CodePane
      files={files}
      openTabs={openTabs}
      activeFile={activeFile}
      onSelectTab={handleSelectTab}
      onCloseTab={handleCloseTab}
      onSave={handleSave}
    />
  );

  const visualizationPane = <VisualizationPane netlist={netlist} meshData={mesh} />;

  const chatPane = (
    <ChatPanel
      messages={messages}
      onSendPrompt={handleSendPrompt}
      askUserQuestion={askUserQuestion}
      onSubmitAnswer={handleSubmitAnswer}
      inputDisabled={inputDisabled}
      mode={mode}
      onModeChange={setMode}
      executionMode={executionMode}
      onExecutionModeChange={setExecutionMode}
      planSlot={<PlanPanel steps={plan} />}
      executionControls={
        <ExecutionModeToggle
          mode={executionMode}
          onChange={setExecutionMode}
          isRunning={isRunning}
          disabled={inputDisabled}
        />
      }
      specControls={
        <SpecModeControls
          clockPeriod={clockPeriod}
          onClockPeriodChange={setClockPeriod}
          onTriggerLint={handleProceedStep}
          onTriggerSimulation={handleProceedStep}
          onTriggerSynthesis={handleProceedStep}
          disabled={inputDisabled}
        />
      }
    />
  );

  return (
    <div className="ide-root">
      <ConnectionBanner />
      <div className="ide-body">
        {stacked ? (
          // Vertical stacked layout for narrow viewports (Requirement 1.6).
          <div className="ide-stack">
            <div className="ide-stack__pane">{filesPane}</div>
            <div className="ide-stack__pane">{codePane}</div>
            <div className="ide-stack__pane">{visualizationPane}</div>
            <div className="ide-stack__pane">{chatPane}</div>
          </div>
        ) : (
          // Horizontal four-column resizable layout.
          <Group orientation="horizontal" className="ide-group">
            <Panel
              id="files"
              panelRef={filesPanelRef}
              collapsible
              collapsedSize="3%"
              defaultSize={`${FILES_PCT}%`}
              minSize="12%"
              className="ide-panel"
              onResize={(size) => setFilesCollapsed(size.asPercentage < 6)}
            >
              {filesPane}
            </Panel>

            <Separator className="ide-separator" />

            <Panel
              id="code-editor"
              defaultSize={`${CODE_PCT}%`}
              minSize="18%"
              className="ide-panel"
            >
              {codePane}
            </Panel>

            <Separator className="ide-separator" />

            <Panel
              id="visualization"
              defaultSize={`${VIZ_PCT}%`}
              minSize="20%"
              className="ide-panel"
            >
              {visualizationPane}
            </Panel>

            <Separator className="ide-separator" />

            <Panel
              id="chat"
              panelRef={chatPanelRef}
              collapsible
              collapsedSize="4%"
              defaultSize={`${CHAT_PCT}%`}
              minSize="15%"
              className="ide-panel"
              onResize={(size) => setChatCollapsed(size.asPercentage < 7)}
            >
              {chatCollapsed ? (
                <div className="chat-pane-collapsed">
                  <button
                    type="button"
                    className="chat-pane-collapsed__expand"
                    onClick={toggleChat}
                    aria-label="Expand chat panel"
                    title="Expand chat"
                  >
                    ‹
                  </button>
                  <span className="chat-pane-collapsed__label">CHAT</span>
                </div>
              ) : (
                <div className="chat-pane-wrap">
                  <button
                    type="button"
                    className="chat-pane-wrap__collapse"
                    onClick={toggleChat}
                    aria-label="Collapse chat panel"
                    title="Collapse chat"
                  >
                    ›
                  </button>
                  {chatPane}
                </div>
              )}
            </Panel>
          </Group>
        )}
      </div>
    </div>
  );
}

export default IdeApp;
