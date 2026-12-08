"use client";

import { useMemo, useRef, useState } from "react";
import { AboutShop } from "@/components/shop/AboutShop";
import { PayFlow } from "@/components/shop/PayFlow";
import { PhotoCarousel } from "@/components/shop/PhotoCarousel";
import { ReportShop } from "@/components/shop/ReportShop";
import { SHOP } from "@/lib/shop/config";
import { formatPhoneDisplay } from "@/lib/whatsapp";
import { buildWhatsAppMessage, cartTotal, formatNaira, type MessageLine } from "@/lib/shop/message";
import type { PublicItem, PublicShop } from "@/lib/shop/types";

/**
 * The buyer's page. Kept small on purpose: no icon library, no state library,
 * plain buttons, so it loads quickly on a weak connection. Every price and
 * total shown here is only for the buyer to read; the server works out the
 * real ones from the shop's published list.
 */

type Step = "pick" | "review" | "done";
type Sent = { code: string | null; saved: boolean; note?: string; lines: MessageLine[]; total: number; hasUnpriced: boolean };

const FIELD =
  "w-full min-h-12 rounded-2xl border border-[#C9D6CF] bg-white px-4 text-[16px] text-[#0F1A14] outline-none focus:border-[#0B4D35] focus:ring-4 focus:ring-[#0B4D35]/15";

function Stepper({ qty, onChange, label, disabled }: { qty: number; onChange: (n: number) => void; label: string; disabled?: boolean }) {
  const btn =
    "flex size-11 shrink-0 items-center justify-center rounded-full border text-[22px] font-bold leading-none select-none disabled:opacity-40";
  return (
    <div className="flex w-full shrink-0 items-center justify-between" role="group" aria-label={label}>
      <button type="button" className={`${btn} border-[#C9D6CF] bg-white text-[#0B4D35]`} onClick={() => onChange(Math.max(0, qty - 1))} disabled={disabled || qty === 0} aria-label={`One less ${label}`}>
        −
      </button>
      <span className="w-8 text-center text-[16px] font-extrabold tabular-nums" aria-live="polite">
        {qty}
      </span>
      <button type="button" className={`${btn} border-[#0B4D35] bg-[#0B4D35] text-white`} onClick={() => onChange(Math.min(SHOP.maxQty, qty + 1))} disabled={disabled || qty >= SHOP.maxQty} aria-label={`One more ${label}`}>
        +
      </button>
    </div>
  );
}

function priceText(p: number | null): string {
  return p == null ? "Ask for price" : formatNaira(p);
}

type TileProps = { cart: Map<string, number>; setQty: (ref: string, n: number) => void };

const TILE = "flex min-w-0 flex-col rounded-3xl border border-[#E3EAE6] bg-white p-2 shadow-[0_6px_18px_-12px_rgba(11,77,53,0.35)]";

function PriceLine({ price, soldOut }: { price: number | null; soldOut: boolean }) {
  return <p className={`text-[14px] ${soldOut ? "font-bold text-[#B93A3A]" : "text-[#556259]"}`}>{soldOut ? "Sold out" : priceText(price)}</p>;
}

/**
 * Items without types sit together in a two-column grid. A product with types
 * gets a section of its own below, with its photos and a tile for each type.
 */
function ProductTiles({ items, cart, setQty }: TileProps & { items: PublicItem[] }) {
  const singles = items.filter((i) => !i.types?.length);
  const typed = items.filter((i) => i.types?.length);
  return (
    <div className="flex flex-col gap-5 px-4 pt-4">
      {singles.length > 0 ? (
        <ul className="grid grid-cols-2 gap-3">
          {singles.map((i) => (
            <li key={i.ref} className={TILE}>
              {i.photos?.length ? (
                <PhotoCarousel photos={i.photos} name={i.name} dim={i.sold_out} className="aspect-square rounded-2xl" />
              ) : (
                <div className="flex aspect-square items-center justify-center rounded-2xl bg-[#E4F1EA] text-[40px] font-extrabold text-[#0B4D35]/60" aria-hidden>
                  {i.name.charAt(0).toUpperCase()}
                </div>
              )}
              <div className="flex-1 px-1 py-2">
                <p className="line-clamp-2 break-words text-[15px] font-bold leading-snug">{i.name}</p>
                <PriceLine price={i.price} soldOut={i.sold_out} />
              </div>
              <Stepper qty={cart.get(i.ref) ?? 0} onChange={(n) => setQty(i.ref, n)} label={i.name} disabled={i.sold_out} />
            </li>
          ))}
        </ul>
      ) : null}
      {typed.map((i) => (
        <section key={i.ref} aria-label={i.name} className="rounded-[28px] bg-[#F3F6F4] p-3">
          {i.photos?.length ? <PhotoCarousel photos={i.photos} name={i.name} dim={i.sold_out} className="mb-3 aspect-[4/3] rounded-2xl" /> : null}
          <div className="px-1 pb-2">
            <h2 className="break-words text-[18px] font-extrabold leading-snug">{i.name}</h2>
            {i.sold_out ? <p className="text-[13px] font-bold text-[#B93A3A]">Sold out</p> : <p className="text-[13px] text-[#556259]">Choose a type</p>}
          </div>
          <ul className="grid grid-cols-2 gap-2">
            {i.types!.map((t) => (
              <li key={t.ref} className={TILE}>
                <div className="flex-1 px-1 pb-2 pt-1">
                  <p className="break-words text-[15px] font-bold leading-snug">{t.label}</p>
                  <PriceLine price={t.price} soldOut={t.sold_out} />
                </div>
                <Stepper qty={cart.get(t.ref) ?? 0} onChange={(n) => setQty(t.ref, n)} label={`${i.name} ${t.label}`} disabled={t.sold_out} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export function ShopClient({ slug, shop }: { slug: string; shop: PublicShop }) {
  const [items, setItems] = useState<PublicItem[]>(shop.items);
  const [cart, setCart] = useState<Map<string, number>>(new Map());
  const [search, setSearch] = useState("");
  const [step, setStep] = useState<Step>("pick");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [note, setNote] = useState("");
  const [website, setWebsite] = useState(""); // the hidden field
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [nameHint, setNameHint] = useState(false);
  const [sent, setSent] = useState<Sent | null>(null);
  const topRef = useRef<HTMLDivElement>(null);

  // What can be ordered, keyed by the opaque ref the server gave out.
  const lookup = useMemo(() => {
    const m = new Map<string, { name: string; type: string | null; price: number | null; soldOut: boolean }>();
    for (const i of items) {
      if (i.types && i.types.length > 0) {
        for (const t of i.types) m.set(t.ref, { name: i.name, type: t.label, price: t.price, soldOut: t.sold_out });
      } else {
        m.set(i.ref, { name: i.name, type: null, price: i.price, soldOut: i.sold_out });
      }
    }
    return m;
  }, [items]);

  const prices = useMemo(() => new Map([...lookup].map(([k, v]) => [k, v.price])), [lookup]);
  const { total, count, hasUnpriced } = cartTotal(prices, cart);
  const lines: MessageLine[] = [...cart]
    .filter(([, q]) => q > 0)
    .map(([ref, q]) => {
      const l = lookup.get(ref);
      return { name: l?.name ?? "Item", type: l?.type ?? null, quantity: q, unit_price: l?.price ?? null };
    });

  const q = search.trim().toLowerCase();
  const shown = q ? items.filter((i) => i.name.toLowerCase().includes(q) || i.types?.some((t) => t.label.toLowerCase().includes(q))) : items;

  function setQty(ref: string, n: number) {
    setCart((c) => {
      const next = new Map(c);
      if (n <= 0) next.delete(ref);
      else next.set(ref, n);
      return next;
    });
  }

  function go(to: Step) {
    setStep(to);
    setProblem(null);
    requestAnimationFrame(() => topRef.current?.scrollIntoView({ block: "start" }));
  }

  async function send() {
    if (busy) return;
    if (!name.trim()) {
      setNameHint(true);
      return;
    }
    setBusy(true);
    setProblem(null);
    const fallback = (note: string) => {
      setSent({ code: null, saved: false, note, lines, total, hasUnpriced });
      go("done");
    };
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 20_000);
      const res = await fetch(`/api/store/${encodeURIComponent(slug)}/order`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          phone: phone.trim(),
          note: note.trim(),
          website,
          lines: [...cart].filter(([, qty]) => qty > 0).map(([ref, qty]) => ({ ref, qty })),
        }),
        signal: ctl.signal,
      }).finally(() => clearTimeout(timer));
      if (res.ok) {
        const data = (await res.json()) as { code?: string };
        setSent({ code: data.code ?? null, saved: true, lines, total, hasUnpriced });
        go("done");
        return;
      }
      const err = (await res.json().catch(() => ({}))) as { error?: string; sold_out?: string[] };
      if (res.status === 409 && err.sold_out?.length) {
        // Mark what has sold out and send the buyer back to pick again.
        setItems((cur) =>
          cur.map((i) => {
            if (i.types) return { ...i, types: i.types.map((t) => (err.sold_out!.includes(`${i.name} (${t.label})`) ? { ...t, sold_out: true } : t)) };
            return err.sold_out!.includes(i.name) ? { ...i, sold_out: true } : i;
          }),
        );
        setCart((c) => {
          const next = new Map(c);
          for (const [ref, v] of lookup) {
            const label = v.type ? `${v.name} (${v.type})` : v.name;
            if (err.sold_out!.includes(label)) next.delete(ref);
          }
          return next;
        });
        setProblem(`Sorry, ${err.sold_out.join(" and ")} just sold out. We have taken it off your order.`);
        setStep("pick");
        return;
      }
      if (res.status === 404) {
        setProblem("This link is no longer available. Please ask the shop for their new link.");
        return;
      }
      if (res.status === 429) return fallback("Too many orders were sent from here just now. You can still send yours on WhatsApp.");
      fallback("We could not save your order, but you can still send it on WhatsApp.");
    } catch {
      fallback("We could not save your order, but you can still send it on WhatsApp.");
    } finally {
      setBusy(false);
    }
  }

  // Whether the shop has payment details to show (the server holds them back unless display is on). The accounts are fetched only at step 2.
  const hasBank = shop.has_pay && !!shop.about;
  const waText = sent ? buildWhatsAppMessage({ name: name.trim(), code: sent.code, lines: sent.lines, total: sent.total, hasUnpriced: sent.hasUnpriced }) : "";

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col bg-white pb-28 shadow-[0_0_40px_-12px_rgba(11,77,53,0.25)]">
      <div ref={topRef} />
      <header className="bg-[#0B4D35] px-5 pb-5 pt-6 text-white">
        <h1 className="text-[24px] font-extrabold leading-tight tracking-tight">{shop.business_name || "Our shop"}</h1>
        <p className="mt-1 text-[15px] text-white/85">Pick what you want and send your order.</p>
      </header>

      {step === "pick" ? <AboutShop shop={shop} /> : null}

      {step === "pick" ? (
        <>
          {problem ? (
            <p className="mx-4 mt-4 rounded-2xl bg-[#FFF1D9] px-4 py-3 text-[14.5px] font-semibold text-[#7A4300]" role="alert">
              {problem}
            </p>
          ) : null}
          {items.length > 12 ? (
            <div className="px-4 pt-4">
              <label className="sr-only" htmlFor="shop-search">
                Search items
              </label>
              <input id="shop-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search items" className={FIELD} autoComplete="off" />
            </div>
          ) : null}
          {items.length === 0 ? (
            <p className="px-5 py-10 text-center text-[15px] text-[#556259]">Nothing is listed here yet. Please check again soon.</p>
          ) : shown.length === 0 ? (
            <p className="px-5 py-10 text-center text-[15px] text-[#556259]">No item matches that search.</p>
          ) : (
            <ProductTiles items={shown} cart={cart} setQty={setQty} />
          )}
          <p className="px-5 pt-4 text-[13px] text-[#556259]">Prices and availability are confirmed by the shop.</p>
        </>
      ) : null}

      {step === "review" ? (
        <form
          className="flex flex-col gap-4 px-5 pt-5"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
          noValidate
        >
          <h2 className="text-[20px] font-extrabold">Review your order</h2>
          <ul className="divide-y divide-[#E3EAE6] rounded-2xl border border-[#E3EAE6] px-4">
            {lines.map((l, i) => (
              <li key={i} className="flex items-center justify-between gap-3 py-2.5 text-[15px]">
                <span className="min-w-0">
                  <b>{l.quantity}</b> x {l.name}
                  {l.type ? ` (${l.type})` : ""}
                </span>
                <span className="shrink-0 font-bold tabular-nums">{l.unit_price == null ? "Ask for price" : formatNaira(l.unit_price * l.quantity)}</span>
              </li>
            ))}
            <li className="flex items-center justify-between py-3 text-[17px] font-extrabold">
              <span>Total</span>
              <span className="tabular-nums">{formatNaira(total)}</span>
            </li>
          </ul>
          {hasUnpriced ? <p className="text-[13.5px] text-[#556259]">Some items have no price yet. The shop will tell you what they cost.</p> : null}

          <div>
            <label htmlFor="shop-name" className="text-[14px] font-bold">
              Your name
            </label>
            <input
              id="shop-name"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setNameHint(false);
              }}
              maxLength={SHOP.nameMax}
              autoComplete="name"
              className={`${FIELD} mt-1`}
              aria-describedby={nameHint ? "name-hint" : undefined}
            />
            {nameHint ? (
              <p id="name-hint" className="mt-1 text-[13.5px] font-semibold text-[#7A4300]" role="status">
                Please type your name so the shop knows who it is.
              </p>
            ) : null}
          </div>
          <div>
            <label htmlFor="shop-phone" className="text-[14px] font-bold">
              Phone number <span className="font-medium text-[#556259]">(optional, but it helps)</span>
            </label>
            <input id="shop-phone" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={SHOP.phoneMax} inputMode="tel" autoComplete="tel" className={`${FIELD} mt-1`} />
          </div>
          <div>
            <label htmlFor="shop-note" className="text-[14px] font-bold">
              Note or delivery address <span className="font-medium text-[#556259]">(optional)</span>
            </label>
            <textarea id="shop-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={SHOP.noteMax} rows={3} className={`${FIELD} mt-1 py-3`} />
          </div>
          {/* The hidden field: people never see it, bots fill it in. */}
          <div aria-hidden="true" style={{ position: "absolute", left: "-10000px", width: 1, height: 1, overflow: "hidden" }}>
            <label htmlFor="shop-website">Website</label>
            <input id="shop-website" name="website" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
          </div>
          <p className="text-[13.5px] text-[#556259]">Your name and phone are shared with {shop.business_name || "the shop"} to process your order.</p>
          {problem ? (
            <p className="rounded-2xl bg-[#FFF1D9] px-4 py-3 text-[14.5px] font-semibold text-[#7A4300]" role="alert">
              {problem}
            </p>
          ) : null}
          <button type="submit" disabled={busy} className="min-h-14 rounded-2xl bg-[#0B4D35] text-[17px] font-extrabold text-white disabled:opacity-60">
            {busy ? "Sending…" : "Send order"}
          </button>
          <button type="button" onClick={() => go("pick")} className="min-h-12 text-[15px] font-bold text-[#11674A]">
            Change my order
          </button>
        </form>
      ) : null}

      {step === "done" && sent ? (
        <section className="flex flex-col gap-4 px-5 pt-6" aria-live="polite">
          {sent.saved ? (
            <>
              <h2 className="text-[24px] font-extrabold">Order sent</h2>
              {sent.code ? (
                <p className="text-[16px]">
                  Your order code is <b className="rounded-lg bg-[#E4F1EA] px-2 py-0.5 font-mono text-[18px] tracking-widest">{sent.code}</b>
                </p>
              ) : null}
              <p className="text-[15px] text-[#556259]">Now tap the green button to tell {shop.business_name || "the shop"} on WhatsApp. That is how they will reach you.</p>
            </>
          ) : (
            <>
              <h2 className="text-[22px] font-extrabold">One more step</h2>
              <p className="rounded-2xl bg-[#FFF1D9] px-4 py-3 text-[14.5px] font-semibold text-[#7A4300]">{sent.note}</p>
            </>
          )}

          <ul className="divide-y divide-[#E3EAE6] rounded-2xl border border-[#E3EAE6] px-4 text-[15px]">
            {sent.lines.map((l, i) => (
              <li key={i} className="flex justify-between gap-3 py-2.5">
                <span>
                  <b>{l.quantity}</b> x {l.name}
                  {l.type ? ` (${l.type})` : ""}
                </span>
                <span className="font-bold tabular-nums">{l.unit_price == null ? "Ask for price" : formatNaira(l.unit_price * l.quantity)}</span>
              </li>
            ))}
            <li className="flex justify-between py-2.5 font-extrabold">
              <span>Total</span>
              <span className="tabular-nums">{formatNaira(sent.total)}</span>
            </li>
          </ul>
          <p className="text-[13px] text-[#556259]">Prices and availability are confirmed by the shop.</p>
          <PayFlow
            slug={slug}
            shopName={shop.business_name}
            phoneText={formatPhoneDisplay(shop.whatsapp_number)}
            area={shop.about?.area ?? ""}
            whatsapp={shop.whatsapp_number}
            messageText={waText}
            hasPay={hasBank}
            total={sent.total}
            hasUnpriced={sent.hasUnpriced}
            code={sent.code}
          />
        </section>
      ) : null}

      <footer className="mt-auto px-5 pt-8 text-center text-[12.5px] text-[#556259]">Made with OnRecord</footer>
      <ReportShop slug={slug} />

      {step === "pick" && count > 0 ? (
        <div className="fixed inset-x-0 bottom-0 z-10 flex justify-center border-t border-[#E3EAE6] bg-white/95 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 backdrop-blur">
          <div className="flex w-full max-w-md items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-bold text-[#556259]">
                {count} item{count === 1 ? "" : "s"}
              </p>
              <p className="text-[19px] font-extrabold tabular-nums">
                {formatNaira(total)}
                {hasUnpriced ? <span className="text-[13px] font-semibold text-[#556259]"> + some to price</span> : null}
              </p>
            </div>
            <button type="button" onClick={() => go("review")} className="min-h-12 shrink-0 rounded-2xl bg-[#0B4D35] px-6 text-[16px] font-extrabold text-white">
              Review order
            </button>
          </div>
        </div>
      ) : null}
    </main>
  );
}
