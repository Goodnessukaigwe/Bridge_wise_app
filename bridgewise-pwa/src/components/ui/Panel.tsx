"use client";

import { focusOnce } from "@/lib/ui/focusOnce";
import { ArrowLeft } from "lucide-react";
import { useEffect, useRef, useState } from "react";

/** A full-screen page that slides in from the right, with a back button. */
export function Panel({
  title,
  backLabel,
  onClose,
  children,
}: {
  title: string;
  backLabel: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const [shown, setShown] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(true));
    focusOnce(closeRef);
    return () => cancelAnimationFrame(id);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] flex justify-center">
      <div
        className="flex h-full w-full max-w-md flex-col bg-[#F3F6F4] transition-transform duration-300 ease-out motion-reduce:transition-none"
        style={{ transform: shown ? "translateX(0)" : "translateX(100%)" }}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <header className="flex shrink-0 items-center gap-2 px-4 pb-2 pt-[max(1rem,env(safe-area-inset-top))]">
          <button ref={closeRef} type="button" onClick={onClose} aria-label={backLabel} className="icon-btn bg-white text-[#0B4D35] shadow-sm">
            <ArrowLeft className="size-5" aria-hidden />
          </button>
          <h2 className="text-[20px] font-extrabold tracking-tight text-[#0F1A14]">{title}</h2>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-[max(2rem,env(safe-area-inset-bottom))]">{children}</div>
      </div>
    </div>
  );
}
