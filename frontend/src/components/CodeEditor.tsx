// CodeEditor: Monaco-based Verilog/SystemVerilog editor for SiliconAgent.
//
// Responsibilities (Requirement 2):
//  - Render Monaco with custom Verilog syntax highlighting (2.1)
//  - Apply agent code updates while preserving cursor/scroll when the user is
//    idle, or surface a non-blocking notification when an update is queued
//    because the user recently typed (2.2, 2.3)
//  - Save via Ctrl+S / save button with a success or error indicator (2.4)
//  - Line numbers, block folding, and bracket matching (2.5)

import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import Editor from "@monaco-editor/react";
import type { BeforeMount, OnChange, OnMount } from "@monaco-editor/react";
import type { CodeEditorProps } from "../types";
import {
  applyContentPreservingViewState,
  type ViewStateEditor,
} from "./codeEditorUtils";
import { registerVerilogLanguage, VERILOG_LANGUAGE_ID } from "./verilogLanguage";

// Editor instance type derived from the onMount callback signature so we don't
// need a direct dependency on the `monaco-editor` package types.
type MonacoEditor = Parameters<OnMount>[0];
type MonacoNamespace = Parameters<OnMount>[1];
// The opaque view state captured/restored to preserve cursor + scroll.
type EditorViewState = NonNullable<ReturnType<MonacoEditor["saveViewState"]>>;

type SaveStatus = "idle" | "saving" | "saved" | "error";

/** How long the save confirmation / error indicator stays visible. */
const SAVE_INDICATOR_TIMEOUT_MS = 3000;

export function CodeEditor({
  code,
  onSave,
  pendingUpdate,
  onAcceptUpdate,
  onDismissUpdate,
  language = VERILOG_LANGUAGE_ID,
  title = "Verilog",
}: CodeEditorProps) {
  const editorRef = useRef<MonacoEditor | null>(null);
  const monacoRef = useRef<MonacoNamespace | null>(null);

  // Timestamp of the user's most recent keystroke; null until they type.
  const lastKeystrokeRef = useRef<number | null>(null);
  // Guards onChange against edits we make programmatically (external updates).
  const applyingExternalRef = useRef(false);

  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");

  // Keep a ref to the latest save handler so the Monaco command (bound once at
  // mount) always invokes the current closure.
  const handleSaveRef = useRef<() => void>(() => {});

  const handleSave = useCallback(async () => {
    const editor = editorRef.current;
    if (!editor) {
      return;
    }
    const content = editor.getValue();
    setSaveStatus("saving");
    try {
      // onSave may be sync (void) or async; normalize to a promise so a
      // rejected/thrown save surfaces an error indicator.
      await Promise.resolve(onSave(content));
      setSaveStatus("saved");
    } catch {
      setSaveStatus("error");
    }
  }, [onSave]);

  useEffect(() => {
    handleSaveRef.current = () => {
      void handleSave();
    };
  }, [handleSave]);

  // Auto-clear the save indicator after a short delay.
  useEffect(() => {
    if (saveStatus !== "saved" && saveStatus !== "error") {
      return;
    }
    const timer = setTimeout(() => setSaveStatus("idle"), SAVE_INDICATOR_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [saveStatus]);

  const handleBeforeMount: BeforeMount = useCallback((monaco) => {
    registerVerilogLanguage(monaco);
  }, []);

  const handleMount: OnMount = useCallback((editor, monaco) => {
    editorRef.current = editor;
    monacoRef.current = monaco;

    // Ctrl/Cmd+S triggers a save without the browser's native save dialog.
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      handleSaveRef.current();
    });
  }, []);

  const handleChange: OnChange = useCallback(() => {
    // Ignore content changes that originate from applying an external update;
    // only genuine user keystrokes update the idle timer.
    if (applyingExternalRef.current) {
      return;
    }
    lastKeystrokeRef.current = Date.now();
  }, []);

  // Apply incoming agent code (the `code` prop) to the editor while preserving
  // the user's cursor position and scroll offset. The parent decides whether an
  // update lands here (idle path) or is held in `pendingUpdate` (typing path),
  // so by the time `code` changes we always preserve view state.
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) {
      return;
    }
    const adapter: ViewStateEditor<EditorViewState> = {
      getValue: () => editor.getValue(),
      setValue: (value) => editor.setValue(value),
      saveViewState: () => editor.saveViewState(),
      restoreViewState: (state) => {
        if (state) {
          editor.restoreViewState(state);
        }
      },
    };
    applyingExternalRef.current = true;
    try {
      applyContentPreservingViewState(adapter, code);
    } finally {
      applyingExternalRef.current = false;
    }
  }, [code]);

  return (
    <div className="code-editor" style={styles.container}>
      <div className="code-editor__toolbar" style={styles.toolbar}>
        <span style={styles.title}>{title}</span>
        <div style={styles.toolbarRight}>
          <SaveIndicator status={saveStatus} />
          <button
            type="button"
            onClick={() => handleSaveRef.current()}
            style={styles.saveButton}
            aria-label="Save code"
          >
            Save
          </button>
        </div>
      </div>

      {pendingUpdate !== null && (
        <div className="code-editor__pending" style={styles.pendingBanner} role="status">
          <span>A new agent version is available.</span>
          <div style={styles.pendingActions}>
            <button type="button" onClick={onAcceptUpdate} style={styles.acceptButton}>
              Accept
            </button>
            <button type="button" onClick={onDismissUpdate} style={styles.dismissButton}>
              Dismiss
            </button>
          </div>
        </div>
      )}

      <div style={styles.editorWrapper}>
        <Editor
          language={language}
          defaultLanguage={VERILOG_LANGUAGE_ID}
          defaultValue={code}
          theme="vs-dark"
          beforeMount={handleBeforeMount}
          onMount={handleMount}
          onChange={handleChange}
          options={{
            lineNumbers: "on",
            folding: true,
            foldingStrategy: "auto",
            showFoldingControls: "always",
            matchBrackets: "always",
            bracketPairColorization: { enabled: true },
            automaticLayout: true,
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            tabSize: 2,
          }}
        />
      </div>
    </div>
  );
}

function SaveIndicator({ status }: { status: SaveStatus }) {
  switch (status) {
    case "saving":
      return <span style={styles.indicatorNeutral}>Saving…</span>;
    case "saved":
      return <span style={styles.indicatorSuccess}>✅ Saved</span>;
    case "error":
      return <span style={styles.indicatorError}>❌ Save failed</span>;
    default:
      return null;
  }
}

const styles: Record<string, CSSProperties> = {
  container: {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    width: "100%",
    minWidth: 0,
  },
  toolbar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "4px 8px",
    background: "#252526",
    color: "#ccc",
    fontSize: 12,
    borderBottom: "1px solid #333",
  },
  title: {
    fontWeight: 600,
    letterSpacing: 0.5,
  },
  toolbarRight: {
    display: "flex",
    alignItems: "center",
    gap: 8,
  },
  saveButton: {
    background: "#0e639c",
    color: "#fff",
    border: "none",
    borderRadius: 3,
    padding: "2px 10px",
    cursor: "pointer",
    fontSize: 12,
  },
  pendingBanner: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "6px 10px",
    background: "#3a3d1f",
    color: "#f0e68c",
    fontSize: 12,
    borderBottom: "1px solid #5a5d2f",
  },
  pendingActions: {
    display: "flex",
    gap: 6,
  },
  acceptButton: {
    background: "#0e7c3a",
    color: "#fff",
    border: "none",
    borderRadius: 3,
    padding: "2px 10px",
    cursor: "pointer",
    fontSize: 12,
  },
  dismissButton: {
    background: "transparent",
    color: "#ccc",
    border: "1px solid #666",
    borderRadius: 3,
    padding: "2px 10px",
    cursor: "pointer",
    fontSize: 12,
  },
  editorWrapper: {
    flex: 1,
    minHeight: 0,
  },
  indicatorNeutral: { color: "#bbb", fontSize: 12 },
  indicatorSuccess: { color: "#5dd97f", fontSize: 12 },
  indicatorError: { color: "#f08080", fontSize: 12 },
};

export default CodeEditor;
