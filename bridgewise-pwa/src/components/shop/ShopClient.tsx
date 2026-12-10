"use client";

import { useMemo, useRef, useState } from "react";
import { AboutSheet } from "@/components/shop/AboutSheet";
import { AboutShop } from "@/components/shop/AboutShop";
import { PayFlow } from "@/components/shop/PayFlow";
import { ProductTiles } from "@/components/shop/Products";
import { ReportShop } from "@/components/shop/ReportShop";
import { Stories } from "@/components/shop/Stories";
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
  "w-full min-h-12 rounded-[24px] border border-[#4A564E] bg-[#1A211D] px-4 text-[16px] text-white outline-none focus:border-[#C8F169] focus:ring-4 focus:ring-[#C8F169]/20";
const PILL = "min-h-11 shrink-0 whitespace-nowrap rounded-full bg-white/15 px-4 text-[13px] font-extrabold";
const WARN = "rounded-2xl bg-[#FFF1D9] px-4 py-3 text-[14.5px] font-semibold text-[#7A4300]";

/** The order, line by line, with its total, on a white ticket. */
function LinesCard({ lines, total }: { lines: MessageLine[]; total: number }) {
  return (
    <ul className="divide-y divide-[#DDE3DF] rounded-[20px] bg-white px-4 text-[#111412]">
      {lines.map((l, i) => (
        <li key={i} className="flex items-center justify-between gap-3 py-3 text-[15px]">
          <span className="min-w-0 break-words">
            <b>{l.quantity}</b> x {l.name}
            {l.type ? ` (${l.type})` : ""}
          </span>
          <span className="shrink-0 font-bold tabular-nums">{l.unit_price == null ? "Ask for price" : formatNaira(l.unit_price * l.quantity)}</span>
        </li>
      ))}
      <li className="flex items-center justify-between py-3 text-[19px] font-extrabold">
        <span>Total</span>
        <span className="tabular-nums">{formatNaira(total)}</span>
      </li>
    </ul>
  );
}

const CONFETTI = ["#C8F169", "#FFB703", "#FF6B6B", "#4CC9F0"];

/** A short shower of paper when the order is saved. Hidden when the phone asks for less motion. */
function Confetti() {
  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-20 mx-auto h-0 max-w-md" aria-hidden>
      {Array.from({ length: 22 }, (_, i) => (
        <span key={i} className="confetti" style={{ left: `${(i * 47) % 97}%`, background: CONFETTI[i % CONFETTI.length], animationDelay: `${(i % 7) * 0.12}s` }} />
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
  const [view, setView] = useState<"stories" | "grid">("stories");
  const [index, setIndex] = useState(0); // the product on screen in the stories
  const [about, setAbout] = useState(false);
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

  const bag = items.flatMap((i) =>
    (i.types?.length ? i.types : [i]).flatMap((x) => {
      const qty = cart.get(x.ref) ?? 0;
      return qty > 0 ? [{ ref: x.ref, qty, name: i.name, photo: i.photos?.[0] }] : [];
    }),
  );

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

  const shopName = shop.business_name || "Our shop";
  const problemNote = problem ? (
    <p className={WARN} role="alert">
      {problem}
    </p>
  ) : null;
  const footer = (
    <>
      <p className="px-5 pt-4 text-center text-[12.5px] text-[#B6C2BB]">Made with OnRecord</p>
      <ReportShop slug={slug} />
    </>
  );
  const circles = (
    <span className="flex shrink-0 pl-2" aria-hidden>
      {bag.slice(0, 4).map((b) => (
        <span key={b.ref} className="relative -ml-2 flex size-10 items-center justify-center overflow-hidden rounded-full border-2 border-[#C8F169] bg-[#26302A] text-[13px] font-extrabold text-white">
          {b.photo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={b.photo} alt="" className="absolute inset-0 size-full object-cover opacity-60" />
          ) : null}
          <span className="relative [text-shadow:0_0_4px_#000]">{b.qty}</span>
        </span>
      ))}
    </span>
  );

  return (
    <div className="min-h-dvh bg-[#080B0A]">
      <main className={`mx-auto flex max-w-md flex-col bg-[#0E1311] text-[#F4F7F5] [color-scheme:dark] ${step === "pick" ? "h-dvh" : "min-h-dvh"}`}>
        <div ref={topRef} />

        {step === "pick" ? (
          <>
            <header className="flex items-center justify-between gap-2 px-3.5 pb-2 pt-3">
              <div className="min-w-0">
                <h1 className="break-words text-[20px] font-extrabold leading-tight">{shopName}</h1>
                <p className="text-[12px] text-[#B6C2BB]">Pick what you want and send your order.</p>
              </div>
              <div className="flex shrink-0 gap-1.5">
                <button type="button" className={PILL} onClick={() => setAbout(true)}>
                  About
                </button>
                {items.length > 0 ? (
                  <button type="button" className={PILL} onClick={() => setView(view === "grid" ? "stories" : "grid")}>
                    {view === "grid" ? "One by one" : "All items"}
                  </button>
                ) : null}
              </div>
            </header>

            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3.5 pb-3">
              {problemNote}
              {items.length === 0 ? (
                <>
                  <p className="py-10 text-center text-[15px] text-[#B6C2BB]">Nothing is listed here yet. Please check again soon.</p>
                  {footer}
                </>
              ) : view === "stories" ? (
                <>
                  <Stories items={items} index={index} onIndex={setIndex} cart={cart} setQty={setQty} />
                  <p className="text-center text-[12px] text-[#B6C2BB]">Prices and availability are confirmed by the shop.</p>
                </>
              ) : (
                <>
                  {items.length > 12 ? (
                    <div>
                      <label className="sr-only" htmlFor="shop-search">
                        Search items
                      </label>
                      <input id="shop-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search items" className={FIELD} autoComplete="off" />
                    </div>
                  ) : null}
                  {shown.length === 0 ? <p className="py-10 text-center text-[15px] text-[#B6C2BB]">No item matches that search.</p> : <ProductTiles items={shown} cart={cart} setQty={setQty} />}
                  <p className="text-[13px] text-[#B6C2BB]">Prices and availability are confirmed by the shop.</p>
                  {footer}
                </>
              )}
            </div>

            {count > 0 ? (
              <div className="px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-1">
                <button key={count} type="button" onClick={() => go("review")} className="anim-bump flex min-h-16 w-full items-center gap-3 rounded-full bg-[#C8F169] py-2 pl-3 pr-5 text-left text-[#0E1311]">
                  {circles}
                  <span className="min-w-0 flex-1">
                    <span className="block text-[12px] font-bold">
                      {count} item{count === 1 ? "" : "s"}
                    </span>
                    <span className="text-[17px] font-extrabold tabular-nums">{formatNaira(total)}</span>
                    {hasUnpriced ? <span className="text-[12px] font-semibold"> + some to price</span> : null}
                  </span>
                  <span className="shrink-0 text-[15px] font-extrabold">Review order →</span>
                </button>
              </div>
            ) : null}

            {about ? (
              <AboutSheet onClose={() => setAbout(false)}>
                <AboutShop shop={shop} />
                {footer}
              </AboutSheet>
            ) : null}
          </>
        ) : null}
      {step === "review" ? (
        <form
          className="flex flex-col gap-4 px-4 pt-4"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
          noValidate
        >
          <button type="button" onClick={() => go("pick")} className={`${PILL} self-start`}>
            ← Change my order
          </button>
          <h2 className="text-[28px] font-extrabold leading-tight">Review your order</h2>
          {circles}
          <LinesCard lines={lines} total={total} />
          {hasUnpriced ? <p className="text-[13.5px] text-[#B6C2BB]">Some items have no price yet. The shop will tell you what they cost.</p> : null}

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
              <p id="name-hint" className="mt-1 text-[13.5px] font-semibold text-[#FFC56B]" role="status">
                Please type your name so the shop knows who it is.
              </p>
            ) : null}
          </div>
          <div>
            <label htmlFor="shop-phone" className="text-[14px] font-bold">
              Phone number <span className="font-medium text-[#B6C2BB]">(optional, but it helps)</span>
            </label>
            <input id="shop-phone" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={SHOP.phoneMax} inputMode="tel" autoComplete="tel" className={`${FIELD} mt-1`} />
          </div>
          <div>
            <label htmlFor="shop-note" className="text-[14px] font-bold">
              Note or delivery address <span className="font-medium text-[#B6C2BB]">(optional)</span>
            </label>
            <textarea id="shop-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={SHOP.noteMax} rows={3} className={`${FIELD} mt-1 py-3`} />
          </div>
          {/* The hidden field: people never see it, bots fill it in. */}
          <div aria-hidden="true" style={{ position: "absolute", left: "-10000px", width: 1, height: 1, overflow: "hidden" }}>
            <label htmlFor="shop-website">Website</label>
            <input id="shop-website" name="website" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
          </div>
          <p className="text-[13.5px] text-[#B6C2BB]">Your name and phone are shared with {shop.business_name || "the shop"} to process your order.</p>
          {problem ? (
            <p className="rounded-2xl bg-[#FFF1D9] px-4 py-3 text-[14.5px] font-semibold text-[#7A4300]" role="alert">
              {problem}
            </p>
          ) : null}
          <button type="submit" disabled={busy} className="min-h-14 rounded-full bg-[#C8F169] text-[17px] font-extrabold text-[#0E1311] disabled:opacity-60">
            {busy ? "Sending…" : "Send order"}
          </button>
        </form>
      ) : null}

      {step === "done" && sent ? (
        <section className="flex flex-col gap-4 px-4 pt-4" aria-live="polite">
          {sent.saved ? (
            <>
              <Confetti />
              <div className="anim-pop text-center">
                <h2 className="text-[38px] font-extrabold leading-tight">Order sent</h2>
                {sent.code ? (
                  <p className="text-[13px] text-[#B6C2BB]">
                    Your order code is
                    <b className="mx-auto mt-1.5 block w-fit rounded-2xl bg-[#C8F169] py-1.5 pl-5 pr-3 font-mono text-[30px] tracking-[0.2em] text-[#0E1311]">{sent.code}</b>
                  </p>
                ) : null}
              </div>
              <p className="text-center text-[14.5px]">Now tap the green button to tell {shop.business_name || "the shop"} on WhatsApp. That is how they will reach you.</p>
            </>
          ) : (
            <>
              <h2 className="text-[22px] font-extrabold">One more step</h2>
              <p className={WARN}>{sent.note}</p>
            </>
          )}

          <LinesCard lines={sent.lines} total={sent.total} />
          <p className="text-[13px] text-[#B6C2BB]">Prices and availability are confirmed by the shop.</p>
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

        {step !== "pick" ? <div className="mt-auto pb-6 pt-4">{footer}</div> : null}
      </main>
    </div>
  );
}
