import { useRef, type PointerEvent } from "react";
import { PhotoCarousel } from "@/components/shop/PhotoCarousel";
import { priceText, type CartProps } from "@/components/shop/Products";
import { SHOP } from "@/lib/shop/config";
import type { PublicItem } from "@/lib/shop/types";

/** More products than this and the bars would be too thin to tap, so one bar shows how far along you are. */
const MAX_BARS = 12;
const SWIPE_PX = 40;

const arrow = "absolute top-1/2 z-10 flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-[26px] text-white";
const round = "flex size-12 shrink-0 items-center justify-center rounded-full bg-[#0E1311] text-[24px] font-bold text-white disabled:opacity-40";

/** One product at a time, like a status: swipe or use the arrows to move on. */
export function Stories({ items, index, onIndex, cart, setQty }: CartProps & { items: PublicItem[]; index: number; onIndex: (i: number) => void }) {
  const start = useRef<number | null>(null);
  const n = items.length;
  const at = Math.min(index, n - 1);
  const item = items[at];
  if (!item) return null;
  const step = (by: 1 | -1) => onIndex((at + by + n) % n);
  const qty = cart.get(item.ref) ?? 0;
  const typed = !!item.types?.length;

  // For a product with no photo; PhotoCarousel handles the swipe for the rest.
  const swipe = {
    onPointerDown: (e: PointerEvent) => {
      start.current = e.clientX;
    },
    onPointerUp: (e: PointerEvent) => {
      const from = start.current;
      start.current = null;
      if (from != null && n > 1 && Math.abs(e.clientX - from) > SWIPE_PX) step(e.clientX < from ? 1 : -1);
    },
  };

  return (
    <section className="flex flex-1 flex-col gap-2.5" aria-roledescription="carousel" aria-label="Items">
      {n > 1 && n <= MAX_BARS ? (
        <div className="flex gap-1">
          {items.map((p, i) => (
            <button key={p.ref} type="button" onClick={() => onIndex(i)} className="flex h-6 flex-1 items-center" aria-label={`Show ${p.name}`} aria-current={i === at}>
              <span className={`block h-1 w-full rounded-full ${i <= at ? "bg-white" : "bg-white/30"}`} />
            </button>
          ))}
        </div>
      ) : n > MAX_BARS ? (
        <div className="h-1 overflow-hidden rounded-full bg-white/30" aria-hidden>
          <div className="h-full bg-white" style={{ width: `${((at + 1) / n) * 100}%` }} />
        </div>
      ) : null}

      <div className="relative min-h-[240px] flex-1">
        <div key={item.ref} className="anim-story absolute inset-0 overflow-hidden rounded-[26px] bg-[#1A211D]">
          {item.photos?.length ? (
            <PhotoCarousel photos={item.photos} name={item.name} dim={item.sold_out} onSwipe={n > 1 ? step : undefined} className="size-full" />
          ) : (
            <div className="flex size-full touch-pan-y select-none items-center justify-center text-[96px] font-extrabold text-[#C8F169]" aria-hidden {...swipe}>
              {item.name.charAt(0).toUpperCase()}
            </div>
          )}
        </div>
        {n > 1 ? (
          <>
            <button type="button" className={`${arrow} left-2`} onClick={() => step(-1)} aria-label="Previous item">
              ‹
            </button>
            <button type="button" className={`${arrow} right-2`} onClick={() => step(1)} aria-label="Next item">
              ›
            </button>
          </>
        ) : null}
      </div>

      <div className="flex items-baseline justify-between gap-3" aria-live="polite">
        <h2 className="min-w-0 break-words text-[22px] font-extrabold leading-tight">{item.name}</h2>
        {!typed && !item.sold_out ? <p className="shrink-0 text-[20px] font-extrabold tabular-nums text-[#C8F169]">{priceText(item.price)}</p> : null}
      </div>
      <p className="-mt-2 text-[12.5px] text-[#B6C2BB]">
        {at + 1} of {n}
        {item.photos?.length ? " · Tap the photo to see it bigger" : ""}
      </p>

      {typed && !item.sold_out ? (
        <ul className="grid grid-cols-2 gap-2" aria-label="Choose a type">
          {item.types!.map((t) => {
            const q = cart.get(t.ref) ?? 0;
            const label = `${item.name} ${t.label}`;
            return (
              <li key={t.ref} className={`flex min-w-0 items-center rounded-[26px] border-[1.5px] p-[3px] ${q ? "border-[#C8F169]" : "border-[#37423B]"} bg-[#1A211D]`}>
                <button type="button" disabled={t.sold_out || q >= SHOP.maxQty} onClick={() => setQty(t.ref, q + 1)} aria-label={`One more ${label}`} className="min-h-11 min-w-0 flex-1 px-2.5 text-left text-[13px] leading-tight">
                  <b className="block break-words">{t.label}</b>
                  <span className={t.sold_out ? "text-[#FF8B80]" : ""}>{t.sold_out ? "Sold out" : priceText(t.price)}</span>
                </button>
                {q > 0 ? (
                  <button type="button" onClick={() => setQty(t.ref, q - 1)} aria-label={`One less ${label}`} className="size-11 shrink-0 rounded-full bg-[#C8F169] text-[14px] font-extrabold tabular-nums text-[#0E1311]">
                    {q} −
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : item.sold_out ? (
        <p className="flex min-h-14 items-center justify-center rounded-full border-[1.5px] border-dashed border-[#FF8B80] font-extrabold text-[#FF8B80]">Sold out</p>
      ) : qty === 0 ? (
        <button type="button" onClick={() => setQty(item.ref, 1)} className="min-h-14 rounded-full bg-white text-[17px] font-extrabold text-[#0E1311]">
          Add to bag
        </button>
      ) : (
        <div className="anim-pop flex items-center justify-between gap-2 rounded-full bg-[#C8F169] p-1 text-[#0E1311]" role="group" aria-label={item.name}>
          <button type="button" className={round} onClick={() => setQty(item.ref, qty - 1)} aria-label={`One less ${item.name}`}>
            −
          </button>
          <b className="text-[17px] tabular-nums">{qty} in your bag</b>
          <button type="button" className={round} disabled={qty >= SHOP.maxQty} onClick={() => setQty(item.ref, qty + 1)} aria-label={`One more ${item.name}`}>
            +
          </button>
        </div>
      )}
    </section>
  );
}
