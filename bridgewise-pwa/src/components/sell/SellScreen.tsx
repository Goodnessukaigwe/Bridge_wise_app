"use client";

import { Check, Ellipsis, Minus, Plus, Search, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { NumPad, padAmount } from "@/components/sell/NumPad";
import { AssistantButton } from "@/components/shell/AssistantButton";
import { PhoneField } from "@/components/ui/PhoneField";
import { Hint, Sheet } from "@/components/ui/Sheet";
import { Panel } from "@/components/ui/Panel";
import { todayDateKey } from "@/lib/db/dexie";
import { useAllLedger, useAllSkus, useOrders, useSkus } from "@/lib/db/hooks";
import { updateSku } from "@/lib/db/products";
import { addCustomerToSale, processReturn, recordQuickSale, type QuickSaleLine } from "@/lib/db/transactions";
import { MAX_PER_LINE, rankGroups } from "@/lib/sell/rank";
import { buildSaleLines } from "@/lib/stats/productStats";
import { groupProducts, isCounted, isMoney, naira, typeLabelOf, type ProductGroup } from "@/lib/stock/model";
import type { Sku } from "@/types/bridgewise";

/** One-tap selling for customers who walk in and pay on the spot. */

type Line = {
  key: string;
  /** Present for a saved product; missing for 'Other item'. */
  sku?: Sku;
  name: string;
  qty: number;
  price: number;
};

const INSTANT_KEY = "onrecord_sell_instant";
const HINT_KEY = "onrecord_sell_hint_count";
const HINT_TIMES = 3;

function readFlag(k: string): boolean {
  try {
    return window.localStorage.getItem(k) === "1";
  } catch {
    return false;
  }
}
function newKey(): string {
  const c = globalThis.crypto;
  return c?.randomUUID ? c.randomUUID() : `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}
function buzz() {
  try {
    navigator.vibrate?.(12);
  } catch {
    /* not supported */
  }
}
function timeText(ms: number | undefined): string {
  if (!ms) return "";
  return new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

// ── Small sheets ─────────────────────────────────────────────────────────────

function AmountSheet({
  title,
  subtitle,
  initial,
  saveLabel,
  withNote,
  onClose,
  onDone,
}: {
  title: string;
  subtitle?: string;
  initial: number | null;
  /** Show 'Use this price from now on'. */
  saveLabel?: boolean;
  withNote?: boolean;
  onClose: () => void;
  onDone: (r: { amount: number; save: boolean; note: string }) => void;
}) {
  const [v, setV] = useState(initial ? String(initial) : "");
  const [save, setSave] = useState(false);
  const [note, setNote] = useState("");
  const amount = padAmount(v);
  return (
    <Sheet title={title} onClose={onClose} z={65}>
      <div className="flex flex-col gap-3">
        {subtitle ? <p className="text-[14px] text-[#556259]">{subtitle}</p> : null}
        <p className="amount rounded-2xl bg-[#F3F6F4] px-4 py-3 text-center text-[34px] font-extrabold tracking-tight text-[#0F1A14]" aria-live="polite">
          {naira(amount)}
        </p>
        <NumPad value={v} onChange={setV} />
        {withNote ? (
          <label className="label">
            What was it? (optional)
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={40} className="field mt-1" placeholder="Delivery, a bag, a drink" autoComplete="off" />
          </label>
        ) : null}
        {saveLabel ? (
          <label className="flex min-h-11 items-center gap-3 text-[15px] font-bold text-[#0F1A14]">
            <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} className="size-6 accent-[#0B4D35]" />
            Use this price from now on
          </label>
        ) : null}
        <button type="button" disabled={amount <= 0} onClick={() => onDone({ amount, save, note })} className="btn btn-primary min-h-[56px] text-[17px]">
          Done
        </button>
      </div>
    </Sheet>
  );
}

function TypeSheet({
  group,
  inBasket,
  onClose,
  onPick,
}: {
  group: ProductGroup;
  inBasket: (sku: Sku) => number;
  onClose: () => void;
  onPick: (sku: Sku) => void;
}) {
  return (
    <Sheet title={group.name} onClose={onClose} z={60}>
      <p className="mb-2 text-[14px] text-[#556259]">Which one?</p>
      <div className="flex flex-col gap-2" role="group" aria-label="Choose a type">
        {group.items.map((s) => {
          const out = isCounted(s) && s.stock_qty - inBasket(s) <= 0;
          return (
            <button
              key={s.sku_id}
              type="button"
              disabled={out}
              onClick={() => onPick(s)}
              className="flex min-h-14 items-center justify-between gap-3 rounded-2xl border border-[#E3EAE6] px-4 text-left disabled:bg-[#F3F6F4] disabled:opacity-60"
            >
              <span>
                <span className="block text-[16px] font-extrabold text-[#0F1A14]">{typeLabelOf(s) || "Standard"}</span>
                <span className="block text-[12.5px] text-[#556259]">{out ? "Sold out" : isCounted(s) ? `${s.stock_qty - inBasket(s)} left` : "Always available"}</span>
              </span>
              <span className="amount text-[15px] font-extrabold">{isMoney(s.unit_selling_price) ? naira(s.unit_selling_price) : "No price"}</span>
            </button>
          );
        })}
      </div>
    </Sheet>
  );
}

function Stepper({ qty, onChange, max, label }: { qty: number; onChange: (n: number) => void; max: number; label: string }) {
  const b = "flex size-11 items-center justify-center rounded-full border text-[#0B4D35] disabled:opacity-40";
  return (
    <div className="flex items-center gap-1" role="group" aria-label={label}>
      <button type="button" className={`${b} border-[#C9D6CF] bg-white`} onClick={() => onChange(qty - 1)} aria-label="One less">
        <Minus className="size-5" aria-hidden />
      </button>
      <span className="w-9 text-center text-[17px] font-extrabold tabular-nums">{qty}</span>
      <button type="button" className={`${b} border-[#0B4D35] bg-[#0B4D35] !text-white`} onClick={() => onChange(qty + 1)} disabled={qty >= max} aria-label="One more">
        <Plus className="size-5" aria-hidden />
      </button>
    </div>
  );
}

// ── The screen ───────────────────────────────────────────────────────────────

export function SellScreen({ onAddProduct, onAsk }: { onAddProduct: () => void; onAsk?: () => void }) {
  const skus = useSkus();
  const allSkus = useAllSkus();
  const orders = useOrders();
  const ledger = useAllLedger();
  const today = todayDateKey();

  const [basket, setBasket] = useState<Line[]>([]);
  const basketKey = useRef(newKey());
  const busy = useRef(false);
  const [instant, setInstant] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [typeFor, setTypeFor] = useState<string | null>(null);
  const [priceFor, setPriceFor] = useState<{ sku: Sku; then: "add" | "instant" | "edit" } | null>(null);
  const [otherOpen, setOtherOpen] = useState(false);
  const [editKey, setEditKey] = useState<string | null>(null);
  const [basketOpen, setBasketOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [todayOpen, setTodayOpen] = useState(false);
  const [custFor, setCustFor] = useState<string | null>(null);
  const [done, setDone] = useState<{ orderId: string; total: number } | null>(null);
  const [flash, setFlash] = useState(false);
  const [hint, setHint] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setInstant(readFlag(INSTANT_KEY));
    try {
      const n = Number(window.localStorage.getItem(HINT_KEY) ?? "0");
      if (n < HINT_TIMES) {
        setHint(true);
        window.localStorage.setItem(HINT_KEY, String(n + 1));
      }
    } catch {
      /* private mode: no hint count */
    }
  }, []);

  const say = useCallback((text: string, ms = 3000) => {
    setNote(text);
    window.setTimeout(() => setNote((cur) => (cur === text ? null : cur)), ms);
  }, []);

  // The confirmation stays for about 10 seconds.
  useEffect(() => {
    if (!done) return;
    const t = window.setTimeout(() => setDone(null), 10_000);
    return () => window.clearTimeout(t);
  }, [done]);

  const groups = useMemo(() => rankGroups(groupProducts(skus ?? []), orders ?? [], allSkus ?? []), [skus, orders, allSkus]);
  const byKey = useMemo(() => new Map(groups.map((g) => [g.key, g])), [groups]);

  const qtyOf = useCallback((key: string) => basket.find((l) => l.key === key)?.qty ?? 0, [basket]);
  const groupQty = (g: ProductGroup) => g.items.reduce((n, s) => n + qtyOf(s.sku_id), 0);
  const count = basket.reduce((n, l) => n + l.qty, 0);
  const total = basket.reduce((n, l) => n + l.qty * l.price, 0);

  // ── Today's tally ──
  const tally = useMemo(() => {
    if (!ledger || !orders) return null;
    const todays = ledger.filter((e) => e.date_key === today);
    const lines = buildSaleLines(todays, orders, allSkus ?? []);
    const byProduct = new Map<string, { name: string; units: number; revenue: number }>();
    for (const l of lines) {
      const r = byProduct.get(l.productId) ?? { name: l.name, units: 0, revenue: 0 };
      r.units += l.qty;
      r.revenue += l.revenue;
      byProduct.set(l.productId, r);
    }
    const sales = todays.reduce((s, e) => s + (e.entry_type === "SALE" ? e.gross_amount : e.entry_type === "RETURN" ? -e.gross_amount : 0), 0);
    const units = [...byProduct.values()].reduce((n, r) => n + r.units, 0);
    const saleIds = new Set(todays.filter((e) => e.entry_type === "SALE").map((e) => e.ref_order_id));
    const quick = orders
      .filter((o) => o.source === "quick_sale" && saleIds.has(o.order_id))
      .sort((a, b) => (b.created_at ?? 0) - (a.created_at ?? 0));
    return { sales, units, products: [...byProduct.values()].sort((a, b) => b.revenue - a.revenue), quick };
  }, [ledger, orders, allSkus, today]);

  // ── Recording ──
  async function record(lines: QuickSaleLine[], key: string, after?: () => void) {
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    try {
      const r = await recordQuickSale(lines, { key });
      if (r.ok) {
        buzz();
        after?.();
        setDone({ orderId: r.order_id, total: r.total });
        setFlash(true);
        window.setTimeout(() => setFlash(false), 900);
      } else if (r.reason === "out_of_stock") {
        const s = (allSkus ?? []).find((x) => x.sku_id === r.sku_id);
        say(s && isCounted(s) && s.stock_qty > 0 ? `Only ${s.stock_qty} left` : "Sold out");
      } else if (r.reason === "amount_needed") {
        say("Add a price first");
      } else {
        say("That could not be recorded. Please try again.");
      }
    } catch {
      say("That could not be recorded. Please try again.");
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  function markSold() {
    if (basket.length === 0) return;
    const lines: QuickSaleLine[] = basket.map((l) =>
      l.sku
        ? { kind: "product", product_id: l.sku.sku_id, quantity: l.qty, unit_price: l.price }
        : { kind: "other", amount: l.price, note: l.name === "Other item" ? "" : l.name },
    );
    void record(lines, basketKey.current, () => {
      setBasket([]);
      basketKey.current = newKey();
    });
  }

  // ── Adding ──
  function addSku(sku: Sku, priceOverride?: number) {
    const inB = qtyOf(sku.sku_id);
    if (isCounted(sku)) {
      if (sku.stock_qty <= 0) return say("Sold out");
      if (inB >= sku.stock_qty) return say(`Only ${sku.stock_qty} left`);
    }
    if (inB >= MAX_PER_LINE) return;
    const existing = basket.find((l) => l.key === sku.sku_id);
    const price = existing?.price ?? priceOverride ?? (isMoney(sku.unit_selling_price) ? sku.unit_selling_price : null);
    if (price === null) {
      setPriceFor({ sku, then: instant ? "instant" : "add" });
      return;
    }
    buzz();
    if (instant) {
      void record([{ kind: "product", product_id: sku.sku_id, quantity: 1, unit_price: price }], newKey());
      return;
    }
    setBasket((b) =>
      existing
        ? b.map((l) => (l.key === sku.sku_id ? { ...l, qty: l.qty + 1 } : l))
        : [...b, { key: sku.sku_id, sku, name: sku.display_name, qty: 1, price }],
    );
  }

  function tapGroup(g: ProductGroup) {
    if (g.hasTypes) return setTypeFor(g.key);
    addSku(g.items[0]);
  }
  function holdGroup(g: ProductGroup) {
    if (g.hasTypes) return setTypeFor(g.key);
    const s = g.items[0];
    if (instant) return setPriceFor({ sku: s, then: "instant" });
    if (!basket.some((l) => l.key === s.sku_id)) addSku(s);
    setEditKey(s.sku_id);
  }

  function setLine(key: string, patch: Partial<Line>) {
    setBasket((b) =>
      b.flatMap((l) => {
        if (l.key !== key) return [l];
        const next = { ...l, ...patch };
        return next.qty <= 0 ? [] : [next];
      }),
    );
  }
  function maxFor(l: Line): number {
    return l.sku && isCounted(l.sku) ? Math.min(MAX_PER_LINE, l.sku.stock_qty) : l.sku ? MAX_PER_LINE : 1;
  }

  async function undo() {
    if (!done) return;
    const id = done.orderId;
    setDone(null);
    const r = await processReturn(id);
    say(r.ok && r.outcome === "refunded" ? "Undone" : "That sale could not be undone");
  }

  const q = search.trim().toLowerCase();
  const shown = q ? groups.filter((g) => g.name.toLowerCase().includes(q) || g.items.some((s) => typeLabelOf(s).toLowerCase().includes(q))) : groups;
  const typeGroup = typeFor ? byKey.get(typeFor) : undefined;
  const editLine = editKey ? basket.find((l) => l.key === editKey) : undefined;
  const loading = skus === undefined || orders === undefined || ledger === undefined;

  // Pointer handling: a tap adds one, a hold opens the price and quantity.
  const holdTimer = useRef<number | null>(null);
  const held = useRef(false);
  function press(g: ProductGroup) {
    held.current = false;
    holdTimer.current = window.setTimeout(() => {
      held.current = true;
      buzz();
      holdGroup(g);
    }, 500);
  }
  function release(g: ProductGroup) {
    if (holdTimer.current) window.clearTimeout(holdTimer.current);
    holdTimer.current = null;
    if (!held.current) tapGroup(g);
  }
  function cancelPress() {
    if (holdTimer.current) window.clearTimeout(holdTimer.current);
    holdTimer.current = null;
    held.current = true; // no tap after a drag away
  }

  return (
    <section className="relative flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-col gap-3 px-4 pb-2 pt-2">
      <div className="flex items-center gap-2">
        <h1 className="page-title flex-1">Sell</h1>
        {onAsk ? <AssistantButton onAsk={onAsk} /> : null}
        <button type="button" onClick={() => setMenuOpen(true)} aria-label="Sell options" className="icon-btn border border-[#E3EAE6] bg-white text-[#0B4D35]">
          <Ellipsis className="size-5" aria-hidden />
        </button>
      </div>

      <button
        type="button"
        onClick={() => setTodayOpen(true)}
        className="flex min-h-12 items-center justify-between gap-2 rounded-2xl bg-[#E4F1EA] px-4 text-left active:bg-[#D6EADF]"
      >
        <span className="text-[14px] font-bold text-[#0B4D35]">
          Today <span className="amount">{naira(tally?.sales ?? 0)}</span> · <span className="amount">{tally?.units ?? 0}</span> sold
        </span>
        <span className="text-[13px] font-extrabold text-[#11674A]">See list ›</span>
      </button>

      {instant ? (
        <p className="rounded-xl bg-[#FFF1D9] px-3 py-2 text-[13px] font-semibold text-[#7A4300]">Each tap records a sale straight away.</p>
      ) : hint && groups.length > 0 ? (
        <p className="px-1 text-[13px] font-semibold text-[#556259]">Hold a tile to change the price</p>
      ) : null}

      {groups.length > 12 ? (
        <label className="relative block">
          <span className="sr-only">Find a product</span>
          <Search className="pointer-events-none absolute left-3.5 top-1/2 size-[18px] -translate-y-1/2 text-[#556259]" aria-hidden />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find a product" type="search" className="field !min-h-11 !pl-10" />
        </label>
      ) : null}

      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-32 pt-1">
      {loading ? (
        <p className="py-10 text-center text-[15px] text-[#556259]">Loading…</p>
      ) : (
        <>
          {groups.length === 0 ? (
            <div className="card flex flex-col items-center gap-3 px-5 py-7 text-center">
              <p className="text-[17px] font-extrabold text-[#0F1A14]">Add a product to sell it in one tap</p>
              <p className="text-[14px] text-[#556259]">Or use the Other item tile below to record any amount.</p>
              <button type="button" onClick={onAddProduct} className="btn btn-primary min-h-12">
                <Plus className="size-5" aria-hidden />
                Add my first product
              </button>
            </div>
          ) : null}

          <ul className="grid grid-cols-2 gap-2.5">
            {shown.map((g) => {
              const outAll = g.kind === "counted" && g.countedTypes > 0 && g.items.filter(isCounted).every((s) => s.stock_qty <= 0) && g.uncounted === 0;
              const inB = groupQty(g);
              const left = g.kind === "counted" && g.countedTypes > 0 ? g.totalLeft - inB : null;
              const prices = g.items.map((s) => s.unit_selling_price).filter(isMoney);
              const priceLabel =
                prices.length === 0
                  ? "Set a price"
                  : g.hasTypes && new Set(prices).size > 1
                    ? `From ${naira(Math.min(...prices))}`
                    : naira(prices[0]);
              return (
                <li key={g.key}>
                  <button
                    type="button"
                    disabled={outAll}
                    onPointerDown={() => press(g)}
                    onPointerUp={() => release(g)}
                    onPointerLeave={cancelPress}
                    onPointerCancel={cancelPress}
                    onContextMenu={(e) => e.preventDefault()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        tapGroup(g);
                      }
                    }}
                    aria-label={`${g.name}, ${priceLabel}${left !== null ? `, ${left} left` : ""}${inB > 0 ? `, ${inB} in the sale` : ""}`}
                    style={{ touchAction: "manipulation", WebkitTouchCallout: "none" }}
                    className={`relative flex min-h-[104px] w-full select-none flex-col justify-between rounded-[20px] border p-3 text-left transition-transform active:scale-[0.97] motion-reduce:active:scale-100 ${
                      outAll ? "border-[#E3EAE6] bg-[#EEF3F0] opacity-70" : inB > 0 ? "border-[#0B4D35] bg-[#E4F1EA]" : "border-[#E3EAE6] bg-white"
                    }`}
                  >
                    <span className="text-[15.5px] font-extrabold leading-tight text-[#0F1A14]">{g.name}</span>
                    <span>
                      <span className="amount block text-[17px] font-extrabold text-[#0B4D35]">{outAll ? "Sold out" : priceLabel}</span>
                      {!outAll && left !== null ? (
                        <span className={`block text-[12.5px] font-bold ${left <= 3 ? "text-[#8F5A00]" : "text-[#556259]"}`}>{left} left</span>
                      ) : null}
                    </span>
                    {inB > 0 ? (
                      <span key={inB} className="anim-pop absolute right-2 top-2 flex min-w-[28px] items-center justify-center rounded-full bg-[#0B4D35] px-2 py-0.5 text-[14px] font-extrabold text-[#C8F169]">
                        {inB}
                      </span>
                    ) : null}
                  </button>
                </li>
              );
            })}
            <li>
              <button
                type="button"
                onClick={() => setOtherOpen(true)}
                className="flex min-h-[104px] w-full flex-col items-center justify-center gap-1 rounded-[20px] border-2 border-dashed border-[#9FB6A9] bg-transparent p-3 text-[#0B4D35] active:bg-[#E4F1EA]"
              >
                <Plus className="size-6" aria-hidden />
                <span className="text-[15px] font-extrabold">Other item</span>
                <span className="text-[12px] font-semibold text-[#556259]">Just an amount</span>
              </button>
            </li>
          </ul>
          {shown.length === 0 && groups.length > 0 ? <p className="text-center text-[14px] text-[#556259]">No product matches that search.</p> : null}
        </>
      )}

      </div>

      {/* Quiet messages and the confirmation */}
      <div className="pointer-events-none absolute inset-x-4 bottom-2 z-20 flex flex-col gap-2">
        {note ? (
          <p role="status" className="pointer-events-auto self-center rounded-full bg-[#0F1A14] px-4 py-2 text-[14px] font-bold text-white shadow-lg">
            {note}
          </p>
        ) : null}
        {done ? (
          <div role="status" className="anim-toast pointer-events-auto flex items-center gap-3 rounded-2xl bg-[#0B4D35] px-4 py-2.5 text-white shadow-lg">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-[#C8F169] text-[#0B4D35]">
              <Check className="size-5" strokeWidth={3} aria-hidden />
            </span>
            <span className="min-w-0 flex-1 text-[15px] font-extrabold">
              Sold <span className="amount">{naira(done.total)}</span>
            </span>
            <button type="button" onClick={() => void undo()} className="min-h-11 px-2 text-[14px] font-extrabold text-[#C8F169] underline underline-offset-2">
              Undo
            </button>
            <button type="button" onClick={() => setCustFor(done.orderId)} className="min-h-11 px-2 text-[14px] font-extrabold text-[#C8F169] underline underline-offset-2">
              Add customer
            </button>
          </div>
        ) : null}
        {!instant && basket.length > 0 && !done ? (
          <div className="pointer-events-auto flex items-center gap-3 rounded-2xl border border-[#E3EAE6] bg-white px-3 py-2 shadow-[0_8px_24px_-10px_rgba(11,77,53,0.45)]">
            <button type="button" onClick={() => setBasketOpen(true)} className="min-h-12 min-w-0 flex-1 text-left" aria-label="See what is in this sale">
              <span className="block text-[12.5px] font-bold text-[#556259]">
                {count} item{count === 1 ? "" : "s"}
              </span>
              <span className="amount block text-[21px] font-extrabold leading-tight text-[#0F1A14]">{naira(total)}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setBasket([]);
                basketKey.current = newKey();
              }}
              className="min-h-11 px-2 text-[14px] font-bold text-[#556259] underline underline-offset-2"
            >
              Clear
            </button>
            <button type="button" disabled={saving} onClick={markSold} className="btn btn-success min-h-14 shrink-0 !px-5 text-[17px]">
              Mark as sold
            </button>
          </div>
        ) : null}
      </div>

      {flash ? (
        <div aria-hidden className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-[#0F1A14]/25">
          <div className="relative flex size-28 items-center justify-center">
            <span className="anim-ring absolute inset-0 rounded-full bg-[#10B981]" />
            <span className="anim-pop flex size-24 items-center justify-center rounded-full bg-[#0B4D35]">
              <Check className="size-12 text-[#C8F169]" strokeWidth={3.5} />
            </span>
          </div>
        </div>
      ) : null}

      {/* Sheets */}
      {typeGroup ? (
        <TypeSheet
          group={typeGroup}
          inBasket={(s) => qtyOf(s.sku_id)}
          onClose={() => setTypeFor(null)}
          onPick={(s) => {
            setTypeFor(null);
            addSku(s);
          }}
        />
      ) : null}

      {priceFor ? (
        <AmountSheet
          title={`Price for ${priceFor.sku.display_name}`}
          subtitle={isMoney(priceFor.sku.unit_selling_price) ? "This price is for this sale only." : "This product has no price yet."}
          initial={isMoney(priceFor.sku.unit_selling_price) ? priceFor.sku.unit_selling_price : null}
          saveLabel
          onClose={() => setPriceFor(null)}
          onDone={({ amount, save }) => {
            const { sku, then } = priceFor;
            setPriceFor(null);
            if (save) void updateSku({ sku_id: sku.sku_id, unit_selling_price: amount });
            if (then === "instant") void record([{ kind: "product", product_id: sku.sku_id, quantity: 1, unit_price: amount }], newKey());
            else if (then === "edit") setLine(sku.sku_id, { price: amount });
            else addSku(sku, amount);
          }}
        />
      ) : null}

      {otherOpen ? (
        <AmountSheet
          title="Other item"
          subtitle="For anything that is not saved as a product."
          initial={null}
          withNote
          onClose={() => setOtherOpen(false)}
          onDone={({ amount, note: what }) => {
            setOtherOpen(false);
            if (instant) {
              void record([{ kind: "other", amount, note: what }], newKey());
              return;
            }
            buzz();
            setBasket((b) => [...b, { key: `other-${newKey()}`, name: what.trim() || "Other item", qty: 1, price: amount }]);
          }}
        />
      ) : null}

      {editLine ? (
        <Sheet title={editLine.name} onClose={() => setEditKey(null)} z={60}>
          <div className="flex flex-col gap-4">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[15px] font-bold">How many</span>
              <Stepper qty={editLine.qty} onChange={(n) => setLine(editLine.key, { qty: Math.min(n, maxFor(editLine)) })} max={maxFor(editLine)} label={`Number of ${editLine.name}`} />
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-[15px] font-bold">
                Price each: <span className="amount">{naira(editLine.price)}</span>
              </span>
              <button type="button" onClick={() => editLine.sku && setPriceFor({ sku: editLine.sku, then: "edit" })} className="btn btn-quiet !min-h-11 text-[14px]">
                Change price
              </button>
            </div>
            <button type="button" onClick={() => setEditKey(null)} className="btn btn-primary min-h-[54px]">
              Done
            </button>
          </div>
        </Sheet>
      ) : null}

      {basketOpen ? (
        <Sheet title="This sale" onClose={() => setBasketOpen(false)} z={60}>
          {basket.length === 0 ? (
            <p className="py-4 text-[15px] text-[#556259]">Nothing in this sale yet.</p>
          ) : (
            <ul className="divide-y divide-[#EEF3F0]">
              {basket.map((l) => (
                <li key={l.key} className="flex items-center gap-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[15px] font-bold text-[#0F1A14]">{l.name}</p>
                    <button
                      type="button"
                      onClick={() => l.sku && (setBasketOpen(false), setPriceFor({ sku: l.sku, then: "edit" }))}
                      disabled={!l.sku}
                      className="min-h-8 text-left text-[13px] font-semibold text-[#11674A] disabled:text-[#556259]"
                    >
                      <span className="amount">{naira(l.price)}</span> each{l.sku ? " · change" : ""}
                    </button>
                  </div>
                  {l.sku ? (
                    <Stepper qty={l.qty} onChange={(n) => setLine(l.key, { qty: Math.min(n, maxFor(l)) })} max={maxFor(l)} label={`Number of ${l.name}`} />
                  ) : (
                    <button type="button" onClick={() => setLine(l.key, { qty: 0 })} aria-label={`Remove ${l.name}`} className="icon-btn bg-[#EEF3F0] text-[#2F3D35]">
                      <X className="size-5" aria-hidden />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <button type="button" onClick={() => setBasketOpen(false)} className="btn btn-primary mt-3 min-h-[54px] w-full">
            Done
          </button>
        </Sheet>
      ) : null}

      {menuOpen ? (
        <Sheet title="Sell options" onClose={() => setMenuOpen(false)} z={60}>
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-[15px] font-extrabold text-[#0F1A14]">Record each tap straight away</p>
              <p className="text-[13px] text-[#556259]">Faster, but easier to tap by mistake. You can still undo.</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={instant}
              aria-label="Record each tap straight away"
              onClick={() => {
                const next = !instant;
                setInstant(next);
                setBasket([]);
                try {
                  window.localStorage.setItem(INSTANT_KEY, next ? "1" : "0");
                } catch {
                  /* private mode: it lasts until you leave this screen */
                }
              }}
              className={`relative h-8 w-14 shrink-0 rounded-full transition-colors ${instant ? "bg-[#0B4D35]" : "bg-[#C9D6CF]"}`}
            >
              <span className={`absolute top-1 size-6 rounded-full bg-white shadow transition-all ${instant ? "left-7" : "left-1"}`} />
            </button>
          </div>
        </Sheet>
      ) : null}

      {custFor ? <CustomerSheet orderId={custFor} onClose={() => setCustFor(null)} onSaved={() => say("Customer added")} /> : null}

      {todayOpen && tally ? (
        <Panel title="Today's sales" backLabel="Back to Sell" onClose={() => setTodayOpen(false)}>
          <div className="flex flex-col gap-4">
            <div className="rounded-2xl bg-[#0B4D35] p-4 text-white">
              <p className="text-[13px] font-bold text-white/85">Sold today</p>
              <p className="amount text-[30px] font-extrabold leading-tight">{naira(tally.sales)}</p>
              <p className="text-[13.5px] font-semibold text-white/85">{tally.units} sold</p>
            </div>
            {tally.products.length === 0 ? (
              <p className="card px-4 py-5 text-[14px] text-[#556259]">Nothing sold yet today.</p>
            ) : (
              <ul className="card divide-y divide-[#EEF3F0] px-4">
                {tally.products.map((p) => (
                  <li key={p.name} className="flex min-h-12 items-center justify-between gap-3 py-2">
                    <span className="min-w-0">
                      <span className="block truncate text-[14.5px] font-bold text-[#0F1A14]">{p.name}</span>
                      <span className="block text-[12.5px] text-[#556259]">{p.units} sold</span>
                    </span>
                    <span className="amount text-[15px] font-extrabold text-[#0F1A14]">{naira(p.revenue)}</span>
                  </li>
                ))}
                <li className="flex min-h-12 items-center justify-between py-2 text-[15px] font-extrabold">
                  <span>Total</span>
                  <span className="amount">{naira(tally.sales)}</span>
                </li>
              </ul>
            )}
            <div>
              <h3 className="mb-1 px-1 text-[15px] font-extrabold text-[#0F1A14]">Quick sales</h3>
              {tally.quick.length === 0 ? (
                <p className="card px-4 py-5 text-[14px] text-[#556259]">No quick sales yet today.</p>
              ) : (
                <ul className="card divide-y divide-[#EEF3F0] px-4">
                  {tally.quick.map((o) => {
                    const undone = o.status === "REFUNDED";
                    const amt = o.items.reduce((s, l) => s + (l.unit_selling_price ?? 0) * l.quantity, 0);
                    return (
                      <li key={o.order_id} className="flex min-h-14 items-center gap-3 py-2">
                        <div className="min-w-0 flex-1">
                          <p className={`truncate text-[14.5px] font-bold ${undone ? "text-[#556259] line-through" : "text-[#0F1A14]"}`}>
                            {o.customer_name === "Walk-in sale" ? "Walk-in sale" : o.customer_name}
                          </p>
                          <p className="truncate text-[12.5px] text-[#556259]">
                            {timeText(o.created_at)} · {o.items.map((l) => `${l.quantity}× ${l.product_name}`).join(", ")}
                          </p>
                        </div>
                        <span className="amount shrink-0 text-[14.5px] font-extrabold text-[#0F1A14]">{naira(o.total_amount ?? amt)}</span>
                        {undone ? (
                          <span className="pill pill-grey shrink-0">Undone</span>
                        ) : (
                          <button
                            type="button"
                            onClick={async () => {
                              const r = await processReturn(o.order_id);
                              say(r.ok && r.outcome === "refunded" ? "Undone" : "That sale could not be undone");
                            }}
                            className="min-h-11 shrink-0 px-2 text-[14px] font-extrabold text-[#B93A3A] underline underline-offset-2"
                          >
                            Undo
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </Panel>
      ) : null}
    </section>
  );
}

function CustomerSheet({ orderId, onClose, onSaved }: { orderId: string; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [hint, setHint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    if (busy) return;
    if (!name.trim() && !phone.trim()) {
      onClose(); // nothing added, nothing created
      return;
    }
    setBusy(true);
    try {
      const r = await addCustomerToSale(orderId, { name, phone });
      if (!r.ok) {
        setHint("We could not add that. Please try again.");
        return;
      }
      onSaved();
      onClose();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet title="Add customer" onClose={onClose} z={65}>
      <div className="flex flex-col gap-3">
        <p className="text-[14px] text-[#556259]">Optional. Add who bought so you can send a receipt.</p>
        <label className="label">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} className="field mt-1" autoComplete="name" placeholder="Chioma" />
        </label>
        <PhoneField value={phone} onChange={setPhone} onContactName={(n) => setName((cur) => (cur.trim() ? cur : n))} onCustomerName={(n) => setName(n)} />
        {hint ? <Hint>{hint}</Hint> : null}
        <button type="button" disabled={busy} onClick={() => void save()} className="btn btn-primary min-h-[54px]">
          {name.trim() || phone.trim() ? "Save customer" : "Skip"}
        </button>
      </div>
    </Sheet>
  );
}
