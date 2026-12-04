import type { RefObject } from "react";

const done = new WeakSet<Element>();

/**
 * Moves focus to a sheet's close button the first time it opens, and never again.
 * A sheet's effect re-runs whenever its parent re-renders, so without this a sheet
 * left open behind another one would grab focus back from whatever the person is typing in.
 */
export function focusOnce(ref: RefObject<HTMLElement | null>): void {
  const el = ref.current;
  if (!el || done.has(el)) return;
  done.add(el);
  el.focus();
}
