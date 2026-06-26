/**
 * CodePane — the CODE pane: a row of file TABS across the top and the Monaco
 * editor below.
 *
 * The parent (IdeApp) owns the multi-file state (`files`, `activeFile`,
 * `openTabs`). This component renders one tab per open file (basename shown,
 * full path as tooltip), highlights the active tab, and exposes an "x" to close
 * a tab. The editor shows the active file's content; when no file is open it
 * shows a neutral "Open a file" placeholder.
 */

import type { CSSProperties } from "react";

import { CodeEditor } from "./CodeEditor";
import { basename } from "./fileExplorerUtils";

export interface CodePaneProps {
  /** Map of file path -> content. */
  files: Record<string, string>;
  /** Paths of currently open tabs, in display order. */
  openTabs: string[];
  /** Active file path (must be one of `openTabs`) or null when none is open. */
  activeFile: string | null;
  /** Activate a tab (the user clicked it). */
  onSelectTab: (path: string) => void;
  /** Close a tab (the user clicked its "x"). */
  onCloseTab: (path: string) => void;
  /** Persist the active file's content (save_code). */
  onSave: (content: string) => void;
}

/** Map a file extension to a Monaco language id for syntax highlighting. */
export function languageForFile(path: string | null): string {
  if (!path) return "verilog";
  if (/\.(v|sv|svh|vh)$/i.test(path)) return "verilog";
  if (/\.py$/i.test(path)) return "python";
  if (/\.json$/i.test(path)) return "json";
  if (/\.(ya?ml)$/i.test(path)) return "yaml";
  if (/\.md$/i.test(path)) return "markdown";
  if (/\.(c|cpp|cc|h|hpp)$/i.test(path)) return "cpp";
  if (/\.(ts|tsx)$/i.test(path)) return "typescript";
  if (/\.(js|jsx)$/i.test(path)) return "javascript";
  return "plaintext";
}

export function CodePane({
  files,
  openTabs,
  activeFile,
  onSelectTab,
  onCloseTab,
  onSave,
}: CodePaneProps) {
  const content = activeFile !== null ? (files[activeFile] ?? "") : "";
  const language = languageForFile(activeFile);

  return (
    <div className="code-pane" style={styles.container}>
      <div className="code-pane__tabs" role="tablist" aria-label="Open files" style={styles.tabs}>
        {openTabs.length === 0 ? (
          <span className="code-pane__tabs-empty" style={styles.tabsEmpty}>
            No open files
          </span>
        ) : (
          openTabs.map((path) => {
            const active = path === activeFile;
            return (
              <div
                key={path}
                role="tab"
                aria-selected={active}
                className={`code-pane__tab${active ? " is-active" : ""}`}
                title={path}
                onClick={() => onSelectTab(path)}
                style={{
                  ...styles.tab,
                  ...(active ? styles.tabActive : null),
                }}
              >
                <span style={styles.tabLabel}>{basename(path)}</span>
                <button
                  type="button"
                  className="code-pane__tab-close"
                  aria-label={`Close ${basename(path)}`}
                  title="Close"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(path);
                  }}
                  style={styles.tabClose}
                >
                  ×
                </button>
              </div>
            );
          })
        )}
      </div>

      <div className="code-pane__body" style={styles.body}>
        {activeFile === null ? (
          <div className="code-pane__placeholder" style={styles.placeholder}>
            Open a file from the explorer to start editing.
          </div>
        ) : (
          <CodeEditor
            // Re-mount when switching files so each file gets a clean editor
            // model with the correct content and language.
            key={activeFile}
            code={content}
            language={language}
            title={basename(activeFile)}
            onSave={onSave}
            pendingUpdate={null}
            onAcceptUpdate={() => {}}
            onDismissUpdate={() => {}}
          />
        )}
      </div>
    </div>
  );
}

const styles: Record<string, CSSProperties> = {
  container: {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    width: "100%",
    minWidth: 0,
    background: "#1e1e1e",
  },
  tabs: {
    display: "flex",
    flexWrap: "nowrap",
    overflowX: "auto",
    alignItems: "stretch",
    background: "#252526",
    borderBottom: "1px solid #333",
    minHeight: 32,
  },
  tabsEmpty: {
    display: "flex",
    alignItems: "center",
    padding: "0 12px",
    color: "#777",
    fontSize: 12,
  },
  tab: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    padding: "0 8px 0 12px",
    height: 32,
    cursor: "pointer",
    fontSize: 12,
    color: "#bbb",
    background: "#2d2d2d",
    borderRight: "1px solid #1e1e1e",
    whiteSpace: "nowrap",
  },
  tabActive: {
    background: "#1e1e1e",
    color: "#fff",
    borderTop: "1px solid #0e639c",
  },
  tabLabel: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    maxWidth: 160,
  },
  tabClose: {
    background: "transparent",
    color: "inherit",
    border: "none",
    cursor: "pointer",
    fontSize: 14,
    lineHeight: 1,
    padding: "0 2px",
    borderRadius: 3,
  },
  body: {
    flex: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
  },
  placeholder: {
    flex: 1,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    color: "#777",
    fontSize: 14,
    padding: 12,
    textAlign: "center",
  },
};

export default CodePane;
