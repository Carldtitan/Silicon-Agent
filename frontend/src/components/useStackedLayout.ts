import { useEffect, useState } from "react";
import { STACK_BREAKPOINT_PX } from "./panelLayout";

/**
 * Returns true when the viewport is narrower than {@link STACK_BREAKPOINT_PX}
 * and the IDE panes should stack vertically instead of laying out as horizontal
 * resizable columns (Requirement 1.6).
 *
 * Uses `matchMedia` with a change listener so the value updates live as the
 * window is resized. Falls back to `false` in non-DOM environments.
 */
export function useStackedLayout(
  breakpointPx: number = STACK_BREAKPOINT_PX,
): boolean {
  const query = `(max-width: ${breakpointPx - 1}px)`;

  const getInitial = (): boolean => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return false;
    }
    return window.matchMedia(query).matches;
  };

  const [stacked, setStacked] = useState<boolean>(getInitial);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mql = window.matchMedia(query);
    const handler = (event: MediaQueryListEvent) => setStacked(event.matches);

    // Sync immediately in case the query changed between render and effect.
    setStacked(mql.matches);
    mql.addEventListener("change", handler);
    return () => mql.removeEventListener("change", handler);
  }, [query]);

  return stacked;
}
