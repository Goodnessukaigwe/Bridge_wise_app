import { useEffect, useRef, type ReactNode } from "react";

/** A panel that slides up over the shop: 'About this shop' and the report link. */
export function AboutSheet({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const latest = useRef(onClose);
  latest.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") latest.current();
    };
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
      before?.focus();
    };
  }, []);
  return (
    <div className="fixed inset-0 z-30 flex items-end justify-center bg-black/65" role="dialog" aria-modal="true" aria-label="About" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="anim-sheet flex max-h-[85dvh] w-full max-w-md flex-col gap-3 overflow-y-auto rounded-t-[28px] bg-[#1A211D] pb-6 pt-4">
        <button ref={closeRef} type="button" onClick={onClose} className="mr-4 min-h-11 self-end rounded-full bg-white/15 px-4 text-[13px] font-extrabold">
          Close
        </button>
        {children}
      </div>
    </div>
  );
}
