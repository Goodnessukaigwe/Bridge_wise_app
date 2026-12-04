"use client";

import { useEffect, useState } from "react";

/** True while any modal dialog (a sheet, a form, a slide-in page) is in the page. */
export function useDialogOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const check = () => setOpen(!!document.querySelector('[role="dialog"][aria-modal="true"]'));
    check();
    const obs = new MutationObserver(check);
    obs.observe(document.body, { childList: true, subtree: true });
    return () => obs.disconnect();
  }, []);
  return open;
}

function isTypingTarget(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el instanceof HTMLInputElement) return !["checkbox", "radio", "button", "submit", "range", "file"].includes(el.type);
  return (el as HTMLElement).isContentEditable === true;
}

/** True while the keyboard is probably open: a text box has focus, or the visible screen shrank a lot. */
export function useTyping(): boolean {
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const update = () => {
      const vv = window.visualViewport;
      const shrunk = !!vv && window.innerHeight - vv.height > 150;
      setTyping(isTypingTarget(document.activeElement) || shrunk);
    };
    const onFocusOut = () => window.setTimeout(update, 50);
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", onFocusOut);
    window.visualViewport?.addEventListener("resize", update);
    return () => {
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", onFocusOut);
      window.visualViewport?.removeEventListener("resize", update);
    };
  }, []);
  return typing;
}
