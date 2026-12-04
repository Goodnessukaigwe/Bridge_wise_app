"use client";

import { Plus } from "lucide-react";
import { FAB_LABEL_MS } from "@/lib/fab/config";
import { useEffect, useRef, useState } from "react";

const STORAGE_KEY = "fab_position_plus";
const SIZE = 56; // size-14
const EDGE_GAP = 20;
const DEFAULT_BOTTOM = 80;
const DRAG_THRESHOLD = 5;

type Edge = "left" | "right";
type Resting = { edge: Edge; bottom: number };

function loadPosition(): Resting {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<Resting>;
      if (
        (p.edge === "left" || p.edge === "right") &&
        typeof p.bottom === "number" &&
        Number.isFinite(p.bottom)
      ) {
        return { edge: p.edge, bottom: p.bottom };
      }
    }
  } catch {
    /* ignore */
  }
  return { edge: "right", bottom: DEFAULT_BOTTOM };
}

/**
 * The green plus. What it does depends on the page (see src/lib/fab/config.ts).
 * Positioned absolutely inside its offset parent (the app container),
 * draggable, and snaps to the nearest left/right edge on release. It never
 * leaves the app body or covers the tab bar. One saved position for all pages.
 * When the page changes the icon pops and a short label shows beside it.
 */
export function DraggableFab({
  onClick,
  name,
  label,
  pageKey,
  hidden = false,
}: {
  onClick: () => void;
  /** What a screen reader hears. */
  name: string;
  /** The short pill beside the button. */
  label: string;
  /** Changes when the page changes: it triggers the pop and the label. */
  pageKey: string;
  hidden?: boolean;
}) {
  const btnRef = useRef<HTMLButtonElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [showLabel, setShowLabel] = useState(false);
  const [resting, setResting] = useState<Resting>({
    edge: "right",
    bottom: DEFAULT_BOTTOM,
  });
  const [drag, setDrag] = useState<{ left: number; top: number } | null>(null);
  const session = useRef<{
    id: number;
    startX: number;
    startY: number;
    offX: number;
    offY: number;
    moved: boolean;
  } | null>(null);
  const suppressClick = useRef(false);

  useEffect(() => {
    setResting(loadPosition());
  }, []);

  // A quick label whenever the page changes, so the button's job is always clear.
  useEffect(() => {
    if (hidden) return;
    setShowLabel(true);
    const t = window.setTimeout(() => setShowLabel(false), FAB_LABEL_MS);
    return () => window.clearTimeout(t);
  }, [pageKey, hidden]);

  function bounds() {
    const container = wrapRef.current?.parentElement;
    if (!container) return null;
    const rect = container.getBoundingClientRect();
    const nav = container.querySelector("nav")?.getBoundingClientRect();
    const minTop = 0;
    const navH = nav ? rect.bottom - nav.top : 0;
    const maxTop = rect.height - navH - SIZE;
    return { rect, minTop, maxTop: Math.max(minTop, maxTop), navH };
  }

  // Re-clamp the saved offset if the container size changes.
  useEffect(() => {
    function reclamp() {
      const b = bounds();
      if (!b) return;
      setResting((r) => {
        const maxBottom = b.rect.height - b.minTop - SIZE;
        const bottom = Math.min(Math.max(r.bottom, b.navH), Math.max(b.navH, maxBottom));
        return bottom === r.bottom ? r : { ...r, bottom };
      });
    }
    reclamp();
    window.addEventListener("resize", reclamp);
    return () => window.removeEventListener("resize", reclamp);
  }, []);

  function onPointerDown(e: React.PointerEvent<HTMLButtonElement>) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const btn = e.currentTarget;
    const r = btn.getBoundingClientRect();
    session.current = {
      id: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      offX: e.clientX - r.left,
      offY: e.clientY - r.top,
      moved: false,
    };
    btn.setPointerCapture(e.pointerId);
  }

  function onPointerMove(e: React.PointerEvent<HTMLButtonElement>) {
    const s = session.current;
    const b = bounds();
    if (!s || s.id !== e.pointerId || !b) return;
    if (
      !s.moved &&
      Math.hypot(e.clientX - s.startX, e.clientY - s.startY) < DRAG_THRESHOLD
    ) {
      return;
    }
    s.moved = true;
    const left = Math.min(
      Math.max(e.clientX - s.offX - b.rect.left, 0),
      b.rect.width - SIZE,
    );
    const top = Math.min(
      Math.max(e.clientY - s.offY - b.rect.top, b.minTop),
      b.maxTop,
    );
    setDrag({ left, top });
  }

  function finish(e: React.PointerEvent<HTMLButtonElement>) {
    const s = session.current;
    if (!s || s.id !== e.pointerId) return;
    session.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (!s.moved) return;
    suppressClick.current = true;
    window.setTimeout(() => (suppressClick.current = false), 0);
    const b = bounds();
    if (b && drag) {
      const edge: Edge =
        drag.left + SIZE / 2 < b.rect.width / 2 ? "left" : "right";
      const next: Resting = {
        edge,
        bottom: b.rect.height - drag.top - SIZE,
      };
      setResting(next);
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
    }
    setDrag(null);
  }

  const style: React.CSSProperties = drag
    ? { left: drag.left, top: drag.top }
    : { [resting.edge]: EDGE_GAP, bottom: resting.bottom };
  const labelOnLeft = (drag ? drag.left + SIZE / 2 >= (wrapRef.current?.parentElement?.getBoundingClientRect().width ?? 0) / 2 : resting.edge === "right");

  return (
    <div
      ref={wrapRef}
      style={style}
      aria-hidden={hidden || undefined}
      className={`absolute z-30 size-14 transition-[opacity,transform] duration-200 motion-reduce:transition-none ${
        hidden ? "pointer-events-none scale-90 opacity-0" : "scale-100 opacity-100"
      }`}
    >
      <span
        aria-hidden
        className={`pointer-events-none absolute top-1/2 -translate-y-1/2 whitespace-nowrap rounded-full bg-[#0F1A14] px-3.5 py-2 text-[14px] font-extrabold text-white shadow-lg transition-[opacity,transform] duration-300 motion-reduce:transition-none ${
          labelOnLeft ? "right-[64px]" : "left-[64px]"
        } ${showLabel && !drag && !hidden ? "translate-x-0 opacity-100" : labelOnLeft ? "translate-x-2 opacity-0" : "-translate-x-2 opacity-0"}`}
      >
        {label}
      </span>
      <button
        ref={btnRef}
        type="button"
        tabIndex={hidden ? -1 : 0}
        onClick={() => {
          if (suppressClick.current) return;
          onClick();
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finish}
        onPointerCancel={finish}
        aria-label={name}
        style={{ touchAction: "none" }}
        className={`flex size-14 select-none items-center justify-center rounded-full bg-[#C8F169] text-[#0B4D35] shadow-[0_8px_16px_-8px_rgba(11,77,53,0.7)] outline-dashed outline-2 outline-offset-4 outline-[#0B4D35]/40 ${
          drag ? "" : "active:scale-95"
        }`}
      >
        <Plus key={pageKey} className="anim-pop size-7" strokeWidth={2.6} aria-hidden />
      </button>
    </div>
  );
}
