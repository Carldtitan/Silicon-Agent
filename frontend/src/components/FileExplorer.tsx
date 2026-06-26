/**
 * FileExplorer — the FILES pane: a collapsible project file tree.
 *
 * Builds a folder/file tree from the accumulated file paths (e.g. "rtl/alu.v",
 * "tb/test_alu.py") and renders folders as expandable nodes (expanded by
 * default) containing their files. Clicking a file selects it (opening a tab
 * via `onSelectFile`). The active file is highlighted.
 *
 * The whole pane is collapsible: the parent owns the react-resizable-panels
 * Panel ref and passes `collapsed` + `onToggleCollapse` so the explorer can
 * render either the full tree (expanded) or a thin strip with an expand button
 * (collapsed).
 */

import { useMemo, useState } from "react";
import type { CSSProperties } from "react";

import {
  buildFileTree,
  type FileTreeFolderNode,
  type FileTreeNode,
} from "./fileExplorerUtils";

export interface FileExplorerProps {
  /** Map of file path -> content. Only the paths are used here. */
  files: Record<string, string>;
  /** Currently active file path, highlighted in the tree. */
  activeFile: string | null;
  /** Called with a file path when the user clicks a file. */
  onSelectFile: (path: string) => void;
  /** Whether the FILES panel is collapsed to a thin strip. */
  collapsed: boolean;
  /** Toggle the panel collapsed/expanded (drives the Panel ref API). */
  onToggleCollapse: () => void;
}

export function FileExplorer({
  files,
  activeFile,
  onSelectFile,
  collapsed,
  onToggleCollapse,
}: FileExplorerProps) {
  const paths = useMemo(() => Object.keys(files), [files]);
  const tree = useMemo(() => buildFileTree(paths), [paths]);

  if (collapsed) {
    return (
      <div className="file-explorer file-explorer--collapsed" style={styles.collapsed}>
        <button
          type="button"
          className="file-explorer__expand"
          onClick={onToggleCollapse}
          aria-label="Expand files panel"
          title="Expand files"
          style={styles.expandButton}
        >
          ›
        </button>
        <span className="file-explorer__collapsed-label" style={styles.collapsedLabel}>
          FILES
        </span>
      </div>
    );
  }

  return (
    <div className="file-explorer" style={styles.container}>
      <div className="file-explorer__header" style={styles.header}>
        <span style={styles.headerTitle}>FILES</span>
        <button
          type="button"
          className="file-explorer__collapse"
          onClick={onToggleCollapse}
          aria-label="Collapse files panel"
          title="Collapse files"
          style={styles.collapseButton}
        >
          ‹
        </button>
      </div>

      <div className="file-explorer__tree" style={styles.tree} role="tree">
        {tree.length === 0 ? (
          <p className="file-explorer__empty" style={styles.empty}>
            No files yet
          </p>
        ) : (
          tree.map((node) => (
            <TreeNode
              key={node.path}
              node={node}
              depth={0}
              activeFile={activeFile}
              onSelectFile={onSelectFile}
            />
          ))
        )}
      </div>
    </div>
  );
}

interface TreeNodeProps {
  node: FileTreeNode;
  depth: number;
  activeFile: string | null;
  onSelectFile: (path: string) => void;
}

function TreeNode({ node, depth, activeFile, onSelectFile }: TreeNodeProps) {
  if (node.type === "folder") {
    return (
      <FolderNode
        node={node}
        depth={depth}
        activeFile={activeFile}
        onSelectFile={onSelectFile}
      />
    );
  }

  const active = node.path === activeFile;
  return (
    <div
      role="treeitem"
      aria-selected={active}
      className={`file-explorer__file${active ? " is-active" : ""}`}
      title={node.path}
      onClick={() => onSelectFile(node.path)}
      style={{
        ...styles.row,
        ...styles.fileRow,
        paddingLeft: 8 + depth * 14,
        ...(active ? styles.activeRow : null),
      }}
    >
      <span aria-hidden="true" style={styles.fileIcon}>
        {fileGlyph(node.name)}
      </span>
      <span style={styles.rowLabel}>{node.name}</span>
    </div>
  );
}

function FolderNode({
  node,
  depth,
  activeFile,
  onSelectFile,
}: {
  node: FileTreeFolderNode;
  depth: number;
  activeFile: string | null;
  onSelectFile: (path: string) => void;
}) {
  // Folders are expanded by default (Requirement B).
  const [expanded, setExpanded] = useState(true);

  return (
    <div role="group">
      <div
        role="treeitem"
        aria-expanded={expanded}
        className="file-explorer__folder"
        onClick={() => setExpanded((prev) => !prev)}
        style={{ ...styles.row, paddingLeft: 8 + depth * 14 }}
      >
        <span aria-hidden="true" style={styles.chevron}>
          {expanded ? "▾" : "▸"}
        </span>
        <span style={styles.rowLabel}>{node.name}</span>
      </div>
      {expanded &&
        node.children.map((child) => (
          <TreeNode
            key={child.path}
            node={child}
            depth={depth + 1}
            activeFile={activeFile}
            onSelectFile={onSelectFile}
          />
        ))}
    </div>
  );
}

/** A tiny glyph hint based on the file extension. */
function fileGlyph(name: string): string {
  if (/\.(v|sv|svh|vh)$/i.test(name)) return "ν";
  if (/\.py$/i.test(name)) return "py";
  if (/\.(json|ya?ml)$/i.test(name)) return "{}";
  return "·";
}

const styles: Record<string, CSSProperties> = {
  container: {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    width: "100%",
    minWidth: 0,
    background: "#1e1e1e",
    color: "#ccc",
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "4px 8px",
    background: "#252526",
    borderBottom: "1px solid #333",
    fontSize: 11,
    fontWeight: 600,
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  headerTitle: {
    color: "#bbb",
  },
  collapseButton: {
    background: "transparent",
    color: "#ccc",
    border: "none",
    cursor: "pointer",
    fontSize: 16,
    lineHeight: 1,
    padding: "0 4px",
  },
  tree: {
    flex: 1,
    minHeight: 0,
    overflow: "auto",
    padding: "4px 0",
  },
  empty: {
    margin: 0,
    padding: "8px 12px",
    color: "#777",
    fontSize: 12,
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    padding: "3px 8px",
    cursor: "pointer",
    fontSize: 13,
    userSelect: "none",
    whiteSpace: "nowrap",
  },
  fileRow: {
    color: "#ccc",
  },
  activeRow: {
    background: "#094771",
    color: "#fff",
  },
  rowLabel: {
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  chevron: {
    width: 12,
    display: "inline-block",
    textAlign: "center",
    color: "#999",
    fontSize: 10,
  },
  fileIcon: {
    width: 14,
    display: "inline-block",
    textAlign: "center",
    color: "#6a9955",
    fontSize: 10,
    fontStyle: "italic",
  },
  collapsed: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 8,
    height: "100%",
    width: "100%",
    background: "#252526",
    borderRight: "1px solid #333",
    paddingTop: 6,
    overflow: "hidden",
  },
  expandButton: {
    background: "transparent",
    color: "#ccc",
    border: "none",
    cursor: "pointer",
    fontSize: 16,
    lineHeight: 1,
    padding: "2px 4px",
  },
  collapsedLabel: {
    writingMode: "vertical-rl",
    transform: "rotate(180deg)",
    fontSize: 10,
    letterSpacing: 1,
    color: "#888",
    textTransform: "uppercase",
  },
};

export default FileExplorer;
