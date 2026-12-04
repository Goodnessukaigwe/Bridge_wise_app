"use client";

import { focusOnce } from "@/lib/ui/focusOnce";
import { X } from "lucide-react";
import { useEffect, useId, useRef } from "react";

/** The bottom sheet used by the stock forms. Escape and the backdrop close it. */
export function Sheet({
  title,
  onClose,
  children,
  z = 50,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  z?: number;
}) {
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    focusOnce(closeRef);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 flex justify-center" style={{ zIndex: z }}>
      <div className="sheet-backdrop relative flex h-full w-full max-w-md items-end">
        <button type="button" className="absolute inset-0" aria-label="Close" onClick={onClose} />
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className="sheet-panel relative max-h-[92%] w-full overflow-y-auto px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-3"
        >
          <div className="sheet-grab" />
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 id={titleId} className="min-w-0 truncate text-[20px] font-extrabold tracking-tight text-[#0F1A14]">
              {title}
            </h2>
            <button
              ref={closeRef}
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="icon-btn shrink-0 bg-[#EEF3F0] text-[#2F3D35]"
            >
              <X className="size-5" aria-hidden />
            </button>
          </div>
          {children}
        </div>
      </div>
    </div>
  );
}

/** A gentle, non-red message (used for hints and format notes, never for empty fields). */
export function Hint({ children }: { children: React.ReactNode }) {
  return (
    <p className="rounded-xl bg-[#FEF6DC] px-3 py-2 text-[14px] font-semibold text-[#7A4300]" role="status">
      {children}
    </p>
  );
}
