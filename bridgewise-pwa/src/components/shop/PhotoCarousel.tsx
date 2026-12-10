"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";

/**
 * A product's photos on the buyer page: they cross-fade with a slow zoom, can
 * be swiped, and open full screen. No library, to keep the page light. Only
 * the current photo and the next one are downloaded, and nothing plays while
 * off screen or when the phone asks for reduced motion.
 */
const PLAY_MS = 3500;
const PAUSE_AFTER_TOUCH_MS = 8000;
const SWIPE_PX = 40;

/** Swipe left or right; a press that barely moves is a tap. */
function useSwipe(step: (by: 1 | -1) => void, tap?: () => void) {
  const start = useRef<{ x: number; y: number } | null>(null);
  return {
    onPointerDown: (e: PointerEvent) => {
      start.current = { x: e.clientX, y: e.clientY };
    },
    onPointerUp: (e: PointerEvent) => {
      const from = start.current;
      start.current = null;
      if (!from) return;
      const dx = e.clientX - from.x;
      if (Math.abs(dx) > SWIPE_PX) step(dx < 0 ? 1 : -1);
      else if (Math.abs(dx) < 8 && Math.abs(e.clientY - from.y) < 8) tap?.();
    },
    onPointerCancel: () => {
      start.current = null;
    },
  };
}

function FullScreen({ photos, name, index, step, onClose }: { photos: string[]; name: string; index: number; step: (by: 1 | -1) => void; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const swipe = useSwipe(step);
  const latest = useRef({ step, onClose });
  latest.current = { step, onClose };

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") latest.current.onClose();
      if (e.key === "ArrowRight") latest.current.step(1);
      if (e.key === "ArrowLeft") latest.current.step(-1);
    };
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
      document.body.style.overflow = overflow;
      before?.focus();
    };
  }, []);

  const arrow = "absolute top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/15 text-[26px] text-white";
  return (
    <div className="photo-full fixed inset-0 z-50 flex flex-col bg-black" role="dialog" aria-modal="true" aria-label={`Photos of ${name}`}>
      <div className="flex items-center justify-between gap-3 px-4 py-3 text-white">
        <p className="min-w-0 truncate text-[15px] font-bold">
          {name} · {index + 1} of {photos.length}
        </p>
        <button ref={closeRef} type="button" onClick={onClose} className="min-h-11 shrink-0 rounded-full bg-white/15 px-4 text-[14px] font-bold">
          Close
        </button>
      </div>
      <div className="relative min-h-0 flex-1 touch-none select-none" {...swipe}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img key={photos[index]} src={photos[index]} alt={`${name}, photo ${index + 1}`} className="photo-full-img absolute inset-0 size-full object-contain" draggable={false} />
        {photos.length > 1 ? (
          <>
            <button type="button" className={`${arrow} left-2`} onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()} onClick={() => step(-1)} aria-label="Previous photo">
              ‹
            </button>
            <button type="button" className={`${arrow} right-2`} onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()} onClick={() => step(1)} aria-label="Next photo">
              ›
            </button>
          </>
        ) : null}
      </div>
    </div>
  );
}

type CarouselProps = {
  photos: string[];
  name: string;
  dim?: boolean;
  /** Shape and spacing. */
  className: string;
  /** When given, a swipe on the picture goes to the caller instead of changing photo. A tap still opens full screen. */
  onSwipe?: (by: 1 | -1) => void;
};

export function PhotoCarousel({ photos: all, name, dim, className, onSwipe }: CarouselProps) {
  const [broken, setBroken] = useState<string[]>([]);
  const photos = all.filter((u) => !broken.includes(u));
  const [at, setAt] = useState(0);
  const [visible, setVisible] = useState(false);
  const [pausedUntil, setPausedUntil] = useState(0);
  const [full, setFull] = useState(false);
  const [loaded, setLoaded] = useState<string[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const n = photos.length;
  const index = n ? at % n : 0;

  const move = (by: 1 | -1) => setAt((i) => ((i % n) + by + n) % n);
  const touched = (by: 1 | -1) => {
    setPausedUntil(Date.now() + PAUSE_AFTER_TOUCH_MS);
    move(by);
  };
  const swipe = useSwipe(onSwipe ?? touched, () => setFull(true));
  const empty = n === 0;

  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const watch = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { threshold: 0.6 });
    watch.observe(el);
    return () => watch.disconnect();
  }, [empty]);

  useEffect(() => {
    if (!visible || full || n < 2) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const wait = Math.max(PLAY_MS, pausedUntil - Date.now());
    const t = setTimeout(() => {
      if (!document.hidden) setAt((i) => (i + 1) % n);
      else setPausedUntil(Date.now()); // look again later
    }, wait);
    return () => clearTimeout(t);
  }, [visible, full, n, at, pausedUntil]);

  // Download a photo only when it is showing or about to.
  const wanted = n ? [photos[index], ...(visible && n > 1 ? [photos[(index + 1) % n]] : [])] : [];
  const missing = wanted.filter((u) => !loaded.includes(u));
  if (missing.length) setLoaded((l) => [...l, ...missing.filter((u) => !l.includes(u))]);

  if (n === 0) return null;
  return (
    <div ref={box} className={`relative overflow-hidden bg-[#26302A] ${className}`}>
      <button
        type="button"
        className="absolute inset-0 touch-pan-y select-none"
        aria-label={`Open photos of ${name} full screen`}
        // A tap or click is handled by the pointer events; this covers the keyboard.
        onClick={(e) => e.detail === 0 && setFull(true)}
        {...swipe}
      >
        {photos.map((url, i) =>
          loaded.includes(url) ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key={url}
              src={url}
              alt={i === index ? `${name}, photo ${i + 1} of ${n}` : ""}
              loading="lazy"
              draggable={false}
              onError={() => setBroken((b) => [...b, url])}
              className={`photo-slide absolute inset-0 size-full object-cover ${i === index ? "is-on" : ""} ${dim ? "grayscale" : ""}`}
            />
          ) : null,
        )}
      </button>
      {n > 1 ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-1 flex justify-center">
          {photos.map((url, i) => (
            <button
              key={url}
              type="button"
              className="pointer-events-auto flex h-7 items-center px-1"
              aria-label={`Show photo ${i + 1}`}
              aria-current={i === index}
              onClick={() => {
                setPausedUntil(Date.now() + PAUSE_AFTER_TOUCH_MS);
                setAt(i);
              }}
            >
              <span className={`block h-2 rounded-full shadow-[0_0_4px_rgba(0,0,0,0.5)] transition-all duration-300 ${i === index ? "w-5 bg-white" : "w-2 bg-white/60"}`} />
            </button>
          ))}
        </div>
      ) : null}
      {full ? <FullScreen photos={photos} name={name} index={index} step={move} onClose={() => setFull(false)} /> : null}
    </div>
  );
}
