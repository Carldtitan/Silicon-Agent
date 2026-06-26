// Feature: silicon-agent, Property 2: Code editor update preserves cursor state
//
// For any valid cursor position and scroll offset in the editor, and any
// incoming code update from the agent (when the user has not typed in 2
// seconds), after applying the update the cursor line/column and scroll offset
// SHALL remain unchanged.
//
// Validates: Requirements 2.2

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  applyContentPreservingViewState,
  isUserIdle,
  IDLE_THRESHOLD_MS,
  type ViewStateEditor,
} from "../../components/codeEditorUtils";

const RUNS = 200;

/** Concrete view state representing the user's cursor and scroll position. */
interface CursorViewState {
  cursorLine: number;
  cursorColumn: number;
  scrollTop: number;
}

/**
 * A fake Monaco-like editor implementing the ViewStateEditor contract whose
 * "view state" is a concrete {cursorLine, cursorColumn, scrollTop} object.
 *
 * Contract modelled (mirrors real Monaco behaviour):
 *   - `saveViewState` returns a snapshot of the current view state.
 *   - `setValue` changes the content but MUST NOT alter the stored view state
 *     directly. To make the "raw setValue clobbers the caret" hazard
 *     observable, the live view state is reset to the origin on setValue; only
 *     an explicit `restoreViewState` recovers the saved snapshot. This is
 *     exactly why applyContentPreservingViewState saves/restores around the
 *     content swap.
 *   - `restoreViewState` puts a saved view state back as the live state.
 */
function makeFakeEditor(initialContent: string, initialView: CursorViewState) {
  let value = initialContent;
  let view: CursorViewState = { ...initialView };

  const editor: ViewStateEditor<CursorViewState> = {
    getValue: () => value,
    saveViewState: () => ({ ...view }),
    setValue: (next: string) => {
      value = next;
      // A raw content replacement drops the caret to the origin; without
      // save/restore the user's position would be lost.
      view = { cursorLine: 1, cursorColumn: 1, scrollTop: 0 };
    },
    restoreViewState: (state: CursorViewState | null) => {
      if (state !== null) {
        view = { ...state };
      }
    },
  };

  return {
    editor,
    getView: () => view,
  };
}

const viewStateArb: fc.Arbitrary<CursorViewState> = fc.record({
  cursorLine: fc.integer({ min: 1, max: 100_000 }),
  cursorColumn: fc.integer({ min: 1, max: 10_000 }),
  scrollTop: fc.integer({ min: 0, max: 1_000_000 }),
});

const contentArb: fc.Arbitrary<string> = fc.string({ maxLength: 500 });

describe("Property 2: code editor update preserves cursor state", () => {
  it("preserves cursor line/column and scroll offset across an agent content change", () => {
    fc.assert(
      fc.property(viewStateArb, contentArb, contentArb, (view, initialContent, newContent) => {
        // Constrain to the property's input space: an agent update that
        // actually changes the content.
        fc.pre(newContent !== initialContent);

        const { editor, getView } = makeFakeEditor(initialContent, view);
        const changed = applyContentPreservingViewState(editor, newContent);

        // Content is updated to the incoming agent code...
        expect(changed).toBe(true);
        expect(editor.getValue()).toBe(newContent);

        // ...and the cursor line/column + scroll offset are unchanged
        // (the saved view state was restored).
        const after = getView();
        expect(after.cursorLine).toBe(view.cursorLine);
        expect(after.cursorColumn).toBe(view.cursorColumn);
        expect(after.scrollTop).toBe(view.scrollTop);
      }),
      { numRuns: RUNS },
    );
  });

  it("is a no-op that preserves view state when content is unchanged", () => {
    fc.assert(
      fc.property(viewStateArb, contentArb, (view, content) => {
        const { editor, getView } = makeFakeEditor(content, view);
        const before = getView();

        // Applying the identical content must not touch content or view state.
        const changed = applyContentPreservingViewState(editor, content);

        expect(changed).toBe(false);
        expect(editor.getValue()).toBe(content);
        expect(getView()).toEqual(before);
      }),
      { numRuns: RUNS },
    );
  });
});

describe("Property 2 (gate): isUserIdle enforces the 2s no-typing window", () => {
  it("is idle iff lastKeystroke is null OR now - lastKeystroke >= 2000ms (default)", () => {
    expect(IDLE_THRESHOLD_MS).toBe(2000);
    fc.assert(
      fc.property(
        fc.option(fc.integer({ min: 0, max: 10_000_000 }), { nil: null }),
        fc.integer({ min: 0, max: 10_000_000 }),
        (lastKeystrokeAt, now) => {
          const expected =
            lastKeystrokeAt === null || now - lastKeystrokeAt >= 2000;
          expect(isUserIdle(lastKeystrokeAt, now)).toBe(expected);
        },
      ),
      { numRuns: RUNS },
    );
  });

  it("honours a custom idle threshold the same way", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.integer({ min: 1, max: 60_000 }),
        (lastKeystrokeAt, now, threshold) => {
          const expected = now - lastKeystrokeAt >= threshold;
          expect(isUserIdle(lastKeystrokeAt, now, threshold)).toBe(expected);
        },
      ),
      { numRuns: RUNS },
    );
  });
});
