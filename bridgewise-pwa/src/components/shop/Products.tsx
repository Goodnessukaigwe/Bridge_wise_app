import { PhotoCarousel } from "@/components/shop/PhotoCarousel";
import { SHOP } from "@/lib/shop/config";
import { formatNaira } from "@/lib/shop/message";
import type { PublicItem } from "@/lib/shop/types";

export type CartProps = { cart: Map<string, number>; setQty: (ref: string, n: number) => void };

export function priceText(p: number | null): string {
  return p == null ? "Ask for price" : formatNaira(p);
}

/** An 'Add' button until the item is in the order, then minus, count and plus. */
export function Stepper({ qty, onChange, label }: { qty: number; onChange: (n: number) => void; label: string }) {
  const btn = "flex size-11 shrink-0 items-center justify-center rounded-full border text-[22px] font-bold leading-none select-none disabled:opacity-40";
  return (
    <div className="flex w-full items-center justify-between" role="group" aria-label={label}>
      {qty === 0 ? (
        <button type="button" onClick={() => onChange(1)} className="min-h-11 w-full rounded-full border-[1.5px] border-[#7A867F] text-[14px] font-extrabold text-white active:bg-white/10" aria-label={`One more ${label}`}>
          + Add
        </button>
      ) : (
        <>
          <button type="button" className={`${btn} border-[#7A867F] text-white`} onClick={() => onChange(qty - 1)} aria-label={`One less ${label}`}>
            −
          </button>
          <span className="min-w-6 text-center text-[16px] font-extrabold tabular-nums" aria-live="polite">
            {qty}
          </span>
          <button type="button" className={`${btn} border-[#C8F169] bg-[#C8F169] text-[#0E1311]`} onClick={() => onChange(Math.min(SHOP.maxQty, qty + 1))} disabled={qty >= SHOP.maxQty} aria-label={`One more ${label}`}>
            +
          </button>
        </>
      )}
    </div>
  );
}

function PriceLine({ price, soldOut }: { price: number | null; soldOut: boolean }) {
  return <p className={`text-[15px] font-extrabold tabular-nums ${soldOut ? "text-[#FF8B80]" : "text-[#C8F169]"}`}>{soldOut ? "Sold out" : priceText(price)}</p>;
}

/**
 * The 'All items' grid. Items without types sit together in two columns. A
 * product with types gets a card of its own below, with a row for each type.
 */
export function ProductTiles({ items, cart, setQty }: CartProps & { items: PublicItem[] }) {
  const singles = items.filter((i) => !i.types?.length);
  const typed = items.filter((i) => i.types?.length);
  return (
    <div className="flex flex-col gap-3">
      {singles.length > 0 ? (
        <ul className="grid grid-cols-2 gap-2.5">
          {singles.map((i) => (
            <li key={i.ref} className="flex min-w-0 flex-col gap-2 rounded-[18px] bg-[#1A211D] p-2">
              {i.photos?.length ? (
                <PhotoCarousel photos={i.photos} name={i.name} dim={i.sold_out} className="aspect-square rounded-xl" />
              ) : (
                <div className="flex aspect-square items-center justify-center rounded-xl bg-[#26302A] text-[40px] font-extrabold text-[#C8F169]" aria-hidden>
                  {i.name.charAt(0).toUpperCase()}
                </div>
              )}
              <div className="flex-1 px-1">
                <p className="line-clamp-2 break-words text-[14.5px] font-bold leading-snug">{i.name}</p>
                <PriceLine price={i.price} soldOut={i.sold_out} />
              </div>
              {i.sold_out ? <div className="min-h-11" /> : <Stepper qty={cart.get(i.ref) ?? 0} onChange={(n) => setQty(i.ref, n)} label={i.name} />}
            </li>
          ))}
        </ul>
      ) : null}
      {typed.map((i) => (
        <section key={i.ref} aria-label={i.name} className="rounded-[18px] bg-[#1A211D] p-3">
          <div className="flex items-center gap-3 pb-2">
            {i.photos?.length ? <PhotoCarousel photos={i.photos} name={i.name} dim={i.sold_out} className="size-24 shrink-0 rounded-xl" /> : null}
            <div className="min-w-0">
              <h2 className="break-words text-[17px] font-extrabold leading-snug">{i.name}</h2>
              {i.sold_out ? <p className="text-[13px] font-bold text-[#FF8B80]">Sold out</p> : <p className="text-[13px] text-[#B6C2BB]">Choose a type</p>}
            </div>
          </div>
          <ul>
            {i.types!.map((t) => (
              <li key={t.ref} className="flex items-center justify-between gap-3 border-t border-[#37423B] py-2">
                <div className="min-w-0">
                  <p className="break-words text-[14.5px] font-bold leading-snug">{t.label}</p>
                  <PriceLine price={t.price} soldOut={t.sold_out} />
                </div>
                {t.sold_out ? null : (
                  <div className="w-[132px] shrink-0">
                    <Stepper qty={cart.get(t.ref) ?? 0} onChange={(n) => setQty(t.ref, n)} label={`${i.name} ${t.label}`} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
