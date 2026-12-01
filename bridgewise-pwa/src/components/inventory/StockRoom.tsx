"use client";

import { PackagePlus, Plus, Search, X } from "lucide-react";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  LOW_STOCK_THRESHOLD,
  variantFromSkuId,
} from "@/lib/db/dexie";
import { ShelfArt, EmptyState } from "@/components/ui/Illustrations";
import { RestockSheet } from "@/components/inventory/RestockSheet";
import { useOrders, useSkus } from "@/lib/db/hooks";
import {
  createSku,
  effectiveLowStockThreshold,
  sevenDayVelocityFromOrders,
  stockColorFor,
  updateSku,
} from "@/lib/db/transactions";
import type { Sku, StockColor } from "@/types/bridgewise";

const BADGE: Record<StockColor, { label: string; className: string }> = {
  GREEN: {
    label: "In stock",
    className: "pill-green",
  },
  YELLOW: {
    label: "Running low",
    className: "pill-orange",
  },
  RED: {
    label: "Out of stock",
    className: "pill-red",
  },
};

const COLOR_RANK: Record<StockColor, number> = {
  RED: 0,
  YELLOW: 1,
  GREEN: 2,
};

function formatNaira(amount: number) {
  return `₦${amount.toLocaleString("en-NG")}`;
}

function colorOf(sku: Sku): StockColor {
  return stockColorFor(sku.stock_qty, effectiveLowStockThreshold(sku));
}

function pinLowStockFirst(skus: Sku[]): Sku[] {
  return [...skus].sort((a, b) => {
    const rank = COLOR_RANK[colorOf(a)] - COLOR_RANK[colorOf(b)];
    if (rank !== 0) return rank;
    return a.display_name.localeCompare(b.display_name);
  });
}

function parseNonNegativeInt(raw: string, fallback = 0): number {
  const trimmed = raw.trim();
  if (trimmed === "") return fallback;
  const value = Number(trimmed);
  if (!Number.isFinite(value)) return NaN;
  return Math.trunc(value);
}

function parseMoney(raw: string): number {
  const trimmed = raw.trim();
  if (trimmed === "") return 0;
  return Number(trimmed);
}

type ProductMode = "reseller" | "maker";

type SkuFormState = {
  name: string;
  variant: string;
  productMode: ProductMode;
  cost: string;
  sell: string;
  batchCost: string;
  batchQty: string;
  threshold: string;
  initialQty: string;
};

function emptyForm(): SkuFormState {
  return {
    name: "",
    variant: "",
    productMode: "reseller",
    cost: "",
    sell: "",
    batchCost: "",
    batchQty: "",
    threshold: String(LOW_STOCK_THRESHOLD),
    initialQty: "0",
  };
}

function formFromSku(sku: Sku): SkuFormState {
  return {
    name: sku.display_name,
    variant: variantFromSkuId(sku.sku_id),
    productMode: sku.product_type === "maker" ? "maker" : "reseller",
    cost: String(sku.unit_cost_price),
    sell: String(sku.unit_selling_price),
    batchCost: sku.batch_cost != null ? String(sku.batch_cost) : "",
    batchQty: sku.batch_qty != null ? String(sku.batch_qty) : "",
    threshold: String(sku.low_stock_threshold),
    initialQty: String(sku.stock_qty),
  };
}

function SkuRow({
  sku,
  restockPace,
  index,
  onEdit,
  onRestock,
}: {
  sku: Sku;
  restockPace: number;
  index: number;
  onEdit: (sku: Sku) => void;
  onRestock: (sku: Sku) => void;
}) {
  const color = colorOf(sku);
  const badge = BADGE[color];
  const rawType = variantFromSkuId(sku.sku_id);
  const typeLabel = ["none", "std", "default", "standard"].includes(rawType.toLowerCase()) ? "" : rawType;
  const margin = sku.unit_selling_price - sku.unit_cost_price;
  const tile =
    color === "GREEN"
      ? "bg-[#E4F1EA] text-[#0B4D35]"
      : color === "YELLOW"
        ? "bg-[#FFF1D9] text-[#B9770E]"
        : "bg-[#FDECEC] text-[#D64545]";

  return (
    <li
      className="anim-card flex items-center gap-3 py-3"
      style={{ ["--i" as string]: Math.min(index, 8) }}
    >
      <button
        type="button"
        onClick={() => onEdit(sku)}
        className="flex min-w-0 flex-1 items-center gap-3 text-left"
      >
        <span className={`flex size-11 shrink-0 items-center justify-center rounded-[14px] text-[16px] font-extrabold ${tile}`}>
          {sku.display_name.trim().charAt(0).toUpperCase() || "?"}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate text-[15px] font-bold text-[#0F1A14]">{sku.display_name}</span>
            {sku.product_type === "maker" ? (
              <span className="pill pill-indigo shrink-0 !px-1.5 !text-[10.5px]">Made by me</span>
            ) : null}
          </span>
          <span className="mt-0.5 flex items-center gap-1.5 text-[12.5px] text-[#5D6B63]">
            <span className="amount truncate">
              {sku.stock_qty} left{typeLabel ? ` · ${typeLabel}` : ""}
            </span>
            <span className={`pill shrink-0 !px-1.5 !py-0.5 !text-[10.5px] ${badge.className}`}>{badge.label}</span>
          </span>
          {color === "YELLOW" && restockPace >= 1 ? (
            <span className="mt-0.5 block text-[12px] font-semibold text-[#9A3412]">
              Add about {restockPace} more, based on this week
            </span>
          ) : null}
        </span>
      </button>
      {color === "RED" ? (
        <button
          type="button"
          onClick={() => onRestock(sku)}
          className="btn btn-success !min-h-9 shrink-0 !rounded-xl !px-3 text-[13px]"
        >
          Restock
        </button>
      ) : (
        <div className="shrink-0 text-right">
          <span className="amount block text-[15px] font-extrabold text-[#0F1A14]">
            {formatNaira(sku.unit_selling_price)}
          </span>
          {margin > 0 ? (
            <span className="amount block text-[12px] font-bold text-[#11674A]">
              +{formatNaira(margin)} each
            </span>
          ) : null}
        </div>
      )}
    </li>
  );
}

function SkuFormSheet({
  sku,
  onClose,
}: {
  sku: Sku | "new";
  onClose: () => void;
}) {
  const creating = sku === "new";
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const [form, setForm] = useState<SkuFormState>(() =>
    sku === "new" ? emptyForm() : formFromSku(sku),
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function setField<K extends keyof SkuFormState>(key: K, value: string) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  const isMaker = form.productMode === "maker";
  const batchCostNum = parseMoney(form.batchCost);
  const batchQtyNum = parseNonNegativeInt(form.batchQty, 0);
  const derivedUnitCost =
    isMaker && batchQtyNum > 0 ? batchCostNum / batchQtyNum : 0;
  const sellNum = parseMoney(form.sell);
  const profitPreview = isMaker ? sellNum - derivedUnitCost : null;

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const unitCost = isMaker ? derivedUnitCost : parseMoney(form.cost);
      if (creating) {
        await createSku({
          name: form.name,
          variant: form.variant,
          unit_cost_price: unitCost,
          unit_selling_price: sellNum,
          low_stock_threshold: parseNonNegativeInt(form.threshold, LOW_STOCK_THRESHOLD),
          initial_qty: parseNonNegativeInt(form.initialQty, 0),
          product_type: form.productMode,
          batch_cost: isMaker ? batchCostNum : null,
          batch_qty: isMaker ? batchQtyNum : null,
        });
      } else {
        await updateSku({
          sku_id: sku.sku_id,
          name: form.name,
          unit_cost_price: unitCost,
          unit_selling_price: sellNum,
          low_stock_threshold: parseNonNegativeInt(form.threshold, LOW_STOCK_THRESHOLD),
          product_type: form.productMode,
          batch_cost: isMaker ? batchCostNum : null,
          batch_qty: isMaker ? batchQtyNum : null,
        });
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save this product. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const fieldClass = "field";

  return (
    <div className="fixed inset-0 z-50 flex justify-center">
      <div className="sheet-backdrop relative flex h-full w-full max-w-md items-end">
        <button
          type="button"
          className="absolute inset-0"
          aria-label="Close"
          onClick={onClose}
        />
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className="sheet-panel relative max-h-[90%] w-full overflow-y-auto px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-3"
        >
          <div className="sheet-grab" />
          <div className="mb-3 flex items-center justify-between">
            <h2 id={titleId} className="text-[20px] font-extrabold tracking-tight text-[#0F1A14]">
              {creating ? "Add a product" : "Edit product"}
            </h2>
            <button
              ref={closeRef}
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="icon-btn bg-[#EEF3F0] text-[#2F3D35]"
            >
              <X className="size-5" aria-hidden />
            </button>
          </div>
          <form onSubmit={onSubmit} className="flex flex-col gap-3">
          <label className="label">
            Product name
            <input
              required
              value={form.name}
              onChange={(e) => setField("name", e.target.value)}
              className={`${fieldClass} mt-1`}
              autoComplete="off"
            />
          </label>
          <label className="label">
            Type (for example size or colour)
            <input
              required
              value={form.variant}
              onChange={(e) => setField("variant", e.target.value)}
              disabled={!creating}
              className={`${fieldClass} mt-1 `}
              autoComplete="off"
              placeholder="Size 42, Red, 8 inch"
            />
          </label>

          {/* Maker / reseller toggle */}
          <div className="grid grid-cols-2 gap-1 rounded-2xl bg-[#EEF3F0] p-1">
            <button
              type="button"
              onClick={() => setField("productMode", "reseller")}
              className={`min-h-11 rounded-xl py-2 text-[14px] font-bold transition-colors ${form.productMode === "reseller" ? "bg-[#0B4D35] text-white shadow-sm" : "text-[#5D6B63]"}`}
            >
              I buy &amp; resell
            </button>
            <button
              type="button"
              onClick={() => setField("productMode", "maker")}
              className={`min-h-11 rounded-xl py-2 text-[14px] font-bold transition-colors ${form.productMode === "maker" ? "bg-[#0B4D35] text-white shadow-sm" : "text-[#5D6B63]"}`}
            >
              I make this
            </button>
          </div>

          {isMaker ? (
            <>
              <div className="grid grid-cols-2 gap-3">
                <label className="label">
                  What the batch cost you (₦)
                  <input
                    required
                    inputMode="decimal"
                    value={form.batchCost}
                    onChange={(e) => setField("batchCost", e.target.value)}
                    className={`${fieldClass} mt-1`}
                    placeholder="Total spent"
                  />
                </label>
                <label className="label">
                  Items in this batch
                  <input
                    required
                    inputMode="numeric"
                    value={form.batchQty}
                    onChange={(e) => setField("batchQty", e.target.value)}
                    className={`${fieldClass} mt-1`}
                    placeholder="e.g. 20"
                  />
                </label>
              </div>
              {batchQtyNum > 0 && batchCostNum > 0 ? (
                <p className="hint">
                  Each one costs you{" "}
                  <span className="font-semibold text-[#0F1A14]">
                    ₦{derivedUnitCost.toFixed(2)}
                  </span>
                  {profitPreview != null && sellNum > 0 ? (
                    <>
                      {" "}· you make{" "}
                      <span className={`font-semibold ${profitPreview >= 0 ? "text-[#10B981]" : "text-red-600"}`}>
                        ₦{profitPreview.toFixed(2)}
                      </span>
                    </>
                  ) : null}
                </p>
              ) : null}
            </>
          ) : (
            <label className="label">
              What it cost you (per item) (₦)
              <input
                required
                inputMode="decimal"
                value={form.cost}
                onChange={(e) => setField("cost", e.target.value)}
                className={`${fieldClass} mt-1`}
              />
            </label>
          )}

          <label className="label">
            Your selling price (₦)
            <input
              required
              inputMode="decimal"
              value={form.sell}
              onChange={(e) => setField("sell", e.target.value)}
              className={`${fieldClass} mt-1`}
            />
          </label>
          <label className="label">
            Warn me when stock gets to
            <input
              required
              inputMode="numeric"
              value={form.threshold}
              onChange={(e) => setField("threshold", e.target.value)}
              className={`${fieldClass} mt-1`}
            />
          </label>
          {creating ? (
            <label className="label">
              How many do you have now?
              <input
                required
                inputMode="numeric"
                value={form.initialQty}
                onChange={(e) => setField("initialQty", e.target.value)}
                className={`${fieldClass} mt-1`}
              />
            </label>
          ) : (
            <p className="hint">
              You have {sku.stock_qty} in stock. This number changes when you mark a sale, log a return or add new stock.
            </p>
          )}
          {error ? (
            <p className="rounded-xl bg-red-50 px-3 py-2 text-[14px] font-semibold text-red-800" role="alert">
              {error}
            </p>
          ) : null}
          <button
            type="submit"
            disabled={busy}
            className="btn btn-primary mt-1 min-h-[54px] w-full"
          >
            {busy ? "Saving…" : creating ? "Save product" : "Save changes"}
          </button>
          </form>
        </div>
      </div>
    </div>
  );
}

type StockFilter = "all" | StockColor;

export function StockRoom({ restockToken }: { restockToken?: number } = {}) {
  const skus = useSkus();
  const orders = useOrders();
  const [sheet, setSheet] = useState<Sku | null | "new">(null);
  const [restock, setRestock] = useState<{ skuId: string } | null>(null);
  const [filter, setFilter] = useState<StockFilter>("all");
  const [query, setQuery] = useState("");

  // "Add stock" on Home opens the restock sheet straight away.
  useEffect(() => {
    if (restockToken) setRestock({ skuId: "" });
  }, [restockToken]);

  const sorted = useMemo(
    () => (skus ? pinLowStockFirst(skus) : []),
    [skus],
  );
  const paceBySku = useMemo(() => {
    const map = new Map<string, number>();
    if (!skus || !orders) return map;
    for (const sku of skus) {
      map.set(sku.sku_id, sevenDayVelocityFromOrders(sku.sku_id, orders));
    }
    return map;
  }, [skus, orders]);

  if (skus === undefined) {
    return (
      <section className="flex min-h-full flex-col items-center justify-center px-6 py-10 text-center">
        <h1 className="page-title">Stock</h1>
        <p className="mt-3 text-[15px] text-[#5D6B63]">Loading your stock…</p>
      </section>
    );
  }

  const counts = { YELLOW: 0, RED: 0, GREEN: 0 } as Record<StockColor, number>;
  for (const sku of sorted) counts[colorOf(sku)] += 1;
  const q = query.trim().toLowerCase();
  const shown = sorted.filter(
    (sku) =>
      (filter === "all" || colorOf(sku) === filter) &&
      (!q || sku.display_name.toLowerCase().includes(q)),
  );
  const shelfValue = sorted.reduce(
    (sum, sku) => sum + Math.max(0, sku.stock_qty) * sku.unit_cost_price,
    0,
  );
  const chips: { id: StockFilter; label: string; n: number }[] = [
    { id: "all", label: "All", n: sorted.length },
    { id: "YELLOW", label: "Running low", n: counts.YELLOW },
    { id: "RED", label: "Out of stock", n: counts.RED },
  ];

  return (
    <section className="flex min-h-full flex-col gap-3 px-4 pb-8 pt-2">
      <div className="flex items-center gap-2">
        <h1 className="page-title flex-1">Stock</h1>
        <button
          type="button"
          onClick={() => setRestock({ skuId: "" })}
          disabled={sorted.length === 0}
          className="btn btn-secondary !min-h-10 !rounded-xl !px-3 text-[13px]"
        >
          <PackagePlus className="size-4" aria-hidden />
          Add stock
        </button>
        <button
          type="button"
          onClick={() => setSheet("new")}
          className="btn btn-success !min-h-10 !rounded-xl !px-3 text-[13px]"
        >
          <Plus className="size-4" strokeWidth={2.5} aria-hidden />
          Product
        </button>
      </div>

      {sorted.length === 0 ? (
        <EmptyState
          art={<ShelfArt className="w-full" />}
          title="Your shelf is empty"
          body="Add your first product and we will keep count of your stock for you."
        />
      ) : (
        <>
          <label className="relative block">
            <span className="sr-only">Find a product</span>
            <Search className="pointer-events-none absolute left-3.5 top-1/2 size-[18px] -translate-y-1/2 text-[#93A098]" aria-hidden />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find a product"
              className="field !pl-10"
              type="search"
            />
          </label>
          <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-0.5">
            {chips.map((chip) => (
              <button
                key={chip.id}
                type="button"
                onClick={() => setFilter(chip.id)}
                aria-pressed={filter === chip.id}
                className={`shrink-0 rounded-full border px-3.5 py-1.5 text-[13px] font-bold ${
                  filter === chip.id
                    ? "border-[#0B4D35] bg-[#0B4D35] text-white"
                    : "border-[#E3EAE6] bg-white text-[#5D6B63]"
                }`}
              >
                {chip.label} <span className="amount">{chip.n}</span>
              </button>
            ))}
          </div>
          {shown.length === 0 ? (
            <p className="card px-4 py-6 text-center text-[14px] text-[#5D6B63]">
              No products match.
            </p>
          ) : (
            <ul className="card divide-y divide-[#EEF3F0] px-4">
              {shown.map((sku, index) => (
                <SkuRow
                  key={sku.sku_id}
                  index={index}
                  sku={sku}
                  restockPace={paceBySku.get(sku.sku_id) ?? 0}
                  onEdit={setSheet}
                  onRestock={(s) => setRestock({ skuId: s.sku_id })}
                />
              ))}
            </ul>
          )}
          <div className="card flex items-center justify-between px-4 py-3.5">
            <div>
              <p className="text-[12.5px] font-semibold text-[#5D6B63]">Value on your shelf</p>
              <p className="amount text-[20px] font-extrabold text-[#0F1A14]">{formatNaira(shelfValue)}</p>
            </div>
            <p className="text-[12px] text-[#93A098]">at cost price</p>
          </div>
        </>
      )}

      {sheet ? (
        <SkuFormSheet
          sku={sheet}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {restock ? (
        <RestockSheet
          skus={sorted}
          initialSkuId={restock.skuId}
          onClose={() => setRestock(null)}
        />
      ) : null}
    </section>
  );
}
