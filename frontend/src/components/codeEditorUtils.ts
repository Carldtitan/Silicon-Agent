// Pure, testable helpers for the Monaco-based Verilog CodeEditor component.
//
// These helpers are intentionally decoupled from React and from the concrete
// Monaco editor instance so they can be unit/property tested in isolation
// (e.g. Property 2: code editor update preserves cursor state). The component
// wires them to the real editor via a small structural interface.

// ---------------------------------------------------------------------------
// View-state preservation around external (agent) content updates
// ---------------------------------------------------------------------------

/**
 * Minimal structural interface over a Monaco editor instance, exposing only
 * the operations needed to apply an external content update while preserving
 * the user's cursor position and scroll offset.
 *
 * `VS` is the opaque editor view state captured by `saveViewState`. It carries
 * cursor selections and scroll position; restoring it after a value change
 * puts the caret and viewport back where the user left them.
 */
export interface ViewStateEditor<VS = unknown> {
  getValue(): string;
  setValue(value: string): void;
  saveViewState(): VS | null;
  restoreViewState(state: VS | null): void;
}

/**
 * Apply an external content update to the editor while preserving the current
 * cursor position and scroll offset.
 *
 * The flow is: capture the current view state, replace the content, then
 * restore the view state. If the incoming content is identical to what the
 * editor already shows, this is a no-op (avoids clobbering selection and
 * needless re-renders).
 *
 * @returns true if the content was changed, false if it was already current.
 */
export function applyContentPreservingViewState<VS>(
  editor: ViewStateEditor<VS>,
  content: string,
): boolean {
  if (editor.getValue() === content) {
    return false;
  }
  const viewState = editor.saveViewState();
  editor.setValue(content);
  editor.restoreViewState(viewState);
  return true;
}

// ---------------------------------------------------------------------------
// Idle detection for agent update gating
// ---------------------------------------------------------------------------

/** Default idle window: agent updates apply immediately once the user has been idle this long. */
export const IDLE_THRESHOLD_MS = 2000;

/**
 * Determine whether the user is considered idle (and therefore an incoming
 * agent update may be applied immediately, preserving cursor/scroll).
 *
 * The user is idle when they have never typed, or when at least
 * `idleThresholdMs` have elapsed since their last keystroke.
 */
export function isUserIdle(
  lastKeystrokeAt: number | null,
  now: number,
  idleThresholdMs: number = IDLE_THRESHOLD_MS,
): boolean {
  if (lastKeystrokeAt === null) {
    return true;
  }
  return now - lastKeystrokeAt >= idleThresholdMs;
}

// ---------------------------------------------------------------------------
// Verilog block folding computation
// ---------------------------------------------------------------------------

/** A folding range expressed in 1-based inclusive line numbers (Monaco convention). */
export interface FoldRange {
  start: number;
  end: number;
}

/**
 * Block opener keywords mapped to their matching closer keyword. These are the
 * Verilog/SystemVerilog block constructs that should be foldable.
 */
const BLOCK_PAIRS: Record<string, string> = {
  module: "endmodule",
  function: "endfunction",
  task: "endtask",
  begin: "end",
};

const CLOSERS = new Set(Object.values(BLOCK_PAIRS));

/**
 * Strip line content that should not contribute folding keywords: line
 * comments (`//`) and the body of single-line block comments. This is a
 * lightweight scrub, not a full lexer, but is robust enough for folding.
 */
function stripComments(line: string): string {
  const lineComment = line.indexOf("//");
  let result = lineComment === -1 ? line : line.slice(0, lineComment);
  // Remove inline /* ... */ comments on the same line.
  result = result.replace(/\/\*.*?\*\//g, " ");
  return result;
}

/**
 * Extract block keyword tokens (openers and closers) from a single line, in
 * left-to-right order. Matches whole words only so identifiers like
 * `endmodule_signal` or `beginner` are not mistaken for keywords.
 */
function blockKeywordsInLine(line: string): string[] {
  const scrubbed = stripComments(line);
  const tokens: string[] = [];
  const re = /\b(module|endmodule|function|endfunction|task|endtask|begin|end)\b/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(scrubbed)) !== null) {
    tokens.push(match[1]);
  }
  return tokens;
}

/**
 * Compute foldable ranges for Verilog block constructs (module/endmodule,
 * begin/end, function/endfunction, task/endtask) given the source lines.
 *
 * Uses a stack to match each closer to its nearest unmatched compatible opener,
 * which yields correct ranges for nested blocks. Unmatched openers/closers are
 * ignored. Only ranges spanning more than one line are returned (a block that
 * opens and closes on the same line is not foldable).
 *
 * @param lines source split into lines (no trailing newline characters)
 * @returns fold ranges in 1-based inclusive line numbers, sorted by start line
 */
export function computeVerilogFoldingRanges(lines: string[]): FoldRange[] {
  const stack: { keyword: string; line: number }[] = [];
  const ranges: FoldRange[] = [];

  for (let i = 0; i < lines.length; i++) {
    const lineNumber = i + 1; // Monaco uses 1-based line numbers.
    for (const token of blockKeywordsInLine(lines[i])) {
      if (token in BLOCK_PAIRS) {
        stack.push({ keyword: token, line: lineNumber });
      } else if (CLOSERS.has(token)) {
        // Find the nearest opener on the stack whose closer matches this token.
        for (let s = stack.length - 1; s >= 0; s--) {
          if (BLOCK_PAIRS[stack[s].keyword] === token) {
            const opener = stack[s];
            stack.splice(s, 1);
            if (lineNumber > opener.line) {
              ranges.push({ start: opener.line, end: lineNumber });
            }
            break;
          }
        }
      }
    }
  }

  ranges.sort((a, b) => a.start - b.start || a.end - b.end);
  return ranges;
}
