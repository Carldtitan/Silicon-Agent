// Pure, testable helpers for the FileExplorer component.
//
// The file tree is derived from a flat list of file paths (e.g. "rtl/alu.v",
// "tb/test_alu.py"). The building logic is decoupled from React so it can be
// unit tested in isolation.

/** A leaf node: an individual file. */
export interface FileTreeFileNode {
  type: "file";
  /** The basename shown in the tree (e.g. "alu.v"). */
  name: string;
  /** The full path used to select the file (e.g. "rtl/alu.v"). */
  path: string;
}

/** A branch node: a folder containing files and/or sub-folders. */
export interface FileTreeFolderNode {
  type: "folder";
  /** The folder segment name (e.g. "rtl"). */
  name: string;
  /** The full path of the folder (e.g. "rtl" or "a/b"). */
  path: string;
  /** Child nodes (folders first, then files; each alphabetically sorted). */
  children: FileTreeNode[];
}

export type FileTreeNode = FileTreeFileNode | FileTreeFolderNode;

/** Internal mutable folder shape used while building the tree. */
interface MutableFolder {
  type: "folder";
  name: string;
  path: string;
  children: Map<string, MutableFolder | FileTreeFileNode>;
}

function isMutableFolder(
  node: MutableFolder | FileTreeFileNode,
): node is MutableFolder {
  return node.type === "folder";
}

/**
 * Split a path on "/" and drop empty segments (handles leading/trailing/double
 * slashes defensively).
 */
function segmentsOf(path: string): string[] {
  return path.split("/").filter((segment) => segment.length > 0);
}

/**
 * Build a folder/file tree from a flat list of file paths.
 *
 * Paths are split on "/": every non-final segment becomes a folder and the
 * final segment becomes a file. Root-level files (no "/") appear at the top
 * level. Folders are listed before files, and both are sorted alphabetically
 * (case-insensitive) so the output is stable regardless of input order.
 *
 * The input list is never mutated.
 */
export function buildFileTree(paths: readonly string[]): FileTreeNode[] {
  const rootChildren = new Map<string, MutableFolder | FileTreeFileNode>();

  for (const rawPath of paths) {
    const segments = segmentsOf(rawPath);
    if (segments.length === 0) {
      continue;
    }

    let cursor = rootChildren;
    let accumulated = "";

    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i];
      const isLeaf = i === segments.length - 1;
      accumulated = accumulated ? `${accumulated}/${segment}` : segment;

      if (isLeaf) {
        // Use the original full path for the leaf so selection round-trips
        // exactly to the key stored in the files map.
        if (!cursor.has(segment)) {
          cursor.set(segment, { type: "file", name: segment, path: rawPath });
        }
      } else {
        const existing = cursor.get(segment);
        if (existing && isMutableFolder(existing)) {
          cursor = existing.children;
        } else {
          const folder: MutableFolder = {
            type: "folder",
            name: segment,
            path: accumulated,
            children: new Map(),
          };
          cursor.set(segment, folder);
          cursor = folder.children;
        }
      }
    }
  }

  return sortLevel(rootChildren);
}

/** Recursively convert a level's map into a sorted array of immutable nodes. */
function sortLevel(
  level: Map<string, MutableFolder | FileTreeFileNode>,
): FileTreeNode[] {
  const nodes: FileTreeNode[] = [];
  for (const node of level.values()) {
    if (isMutableFolder(node)) {
      nodes.push({
        type: "folder",
        name: node.name,
        path: node.path,
        children: sortLevel(node.children),
      });
    } else {
      nodes.push(node);
    }
  }

  nodes.sort((a, b) => {
    // Folders before files, then alphabetical (case-insensitive).
    if (a.type !== b.type) {
      return a.type === "folder" ? -1 : 1;
    }
    return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  });

  return nodes;
}

/** Extract the basename (final path segment) from a path. */
export function basename(path: string): string {
  const segments = segmentsOf(path);
  return segments.length > 0 ? segments[segments.length - 1] : path;
}
