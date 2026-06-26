import { describe, expect, it, vi } from "vitest";
import {
  applyContentPreservingViewState,
  computeVerilogFoldingRanges,
  isUserIdle,
  IDLE_THRESHOLD_MS,
  type ViewStateEditor,
} from "../../components/codeEditorUtils";

describe("isUserIdle", () => {
  it("treats a user who has never typed as idle", () => {
    expect(isUserIdle(null, 10_000)).toBe(true);
  });

  it("is not idle immediately after a keystroke", () => {
    const now = 10_000;
    expect(isUserIdle(now - 500, now)).toBe(false);
  });

  it("becomes idle once the threshold has elapsed", () => {
    const now = 10_000;
    expect(isUserIdle(now - IDLE_THRESHOLD_MS, now)).toBe(true);
    expect(isUserIdle(now - (IDLE_THRESHOLD_MS - 1), now)).toBe(false);
  });
});

describe("applyContentPreservingViewState", () => {
  function makeEditor(initial: string): {
    editor: ViewStateEditor<{ tag: string }>;
    calls: string[];
  } {
    let value = initial;
    const savedState = { tag: "view-state" };
    const calls: string[] = [];
    const editor: ViewStateEditor<{ tag: string }> = {
      getValue: () => value,
      setValue: (next) => {
        calls.push("setValue");
        value = next;
      },
      saveViewState: () => {
        calls.push("saveViewState");
        return savedState;
      },
      restoreViewState: (state) => {
        calls.push(`restoreViewState:${state?.tag ?? "null"}`);
      },
    };
    return { editor, calls };
  }

  it("saves and restores view state around a content change", () => {
    const { editor, calls } = makeEditor("old");
    const changed = applyContentPreservingViewState(editor, "new");
    expect(changed).toBe(true);
    expect(editor.getValue()).toBe("new");
    // View state captured before setValue and restored after.
    expect(calls).toEqual(["saveViewState", "setValue", "restoreViewState:view-state"]);
  });

  it("is a no-op when content is unchanged (preserves selection)", () => {
    const { editor, calls } = makeEditor("same");
    const changed = applyContentPreservingViewState(editor, "same");
    expect(changed).toBe(false);
    expect(calls).toEqual([]);
  });

  it("restores the exact state object that was saved", () => {
    const restore = vi.fn();
    const state = { tag: "snapshot" };
    const editor: ViewStateEditor<{ tag: string }> = {
      getValue: () => "a",
      setValue: () => {},
      saveViewState: () => state,
      restoreViewState: restore,
    };
    applyContentPreservingViewState(editor, "b");
    expect(restore).toHaveBeenCalledWith(state);
  });
});

describe("computeVerilogFoldingRanges", () => {
  it("folds a module/endmodule block", () => {
    const src = ["module foo;", "  wire a;", "endmodule"];
    expect(computeVerilogFoldingRanges(src)).toEqual([{ start: 1, end: 3 }]);
  });

  it("folds nested begin/end inside always", () => {
    const src = [
      "module m;",
      "  always @(posedge clk) begin",
      "    q <= d;",
      "  end",
      "endmodule",
    ];
    expect(computeVerilogFoldingRanges(src)).toEqual([
      { start: 1, end: 5 },
      { start: 2, end: 4 },
    ]);
  });

  it("folds function and task blocks", () => {
    const src = [
      "function int f;",
      "  return 1;",
      "endfunction",
      "task t;",
      "  begin",
      "  end",
      "endtask",
    ];
    expect(computeVerilogFoldingRanges(src)).toEqual([
      { start: 1, end: 3 },
      { start: 4, end: 7 },
      { start: 5, end: 6 },
    ]);
  });

  it("does not fold single-line blocks", () => {
    const src = ["module m; endmodule"];
    expect(computeVerilogFoldingRanges(src)).toEqual([]);
  });

  it("ignores keywords inside comments", () => {
    const src = ["module m;", "  // endmodule should be ignored here", "endmodule"];
    expect(computeVerilogFoldingRanges(src)).toEqual([{ start: 1, end: 3 }]);
  });

  it("does not match identifiers that merely contain a keyword", () => {
    const src = ["wire beginner;", "reg ending;"];
    expect(computeVerilogFoldingRanges(src)).toEqual([]);
  });
});
