"use client";

import { Ellipsis, PackagePlus, Plus, Search, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { EmptyState, ShelfArt } from "@/components/ui/Illustrations";
import { Hint, Sheet } from "@/components/ui/Sheet";
import { RestockSheet } from "@/components/inventory/RestockSheet";
import { useOrders, useSkus } from "@/lib/db/hooks";
import {
  addType,
  createProduct,
  moveIntoProduct,
  removeProduct,
  removeType,
  updateSku,
  type ProductTypeInput,
} from "@/lib/db/products";
import { sevenDayVelocityFromOrders } from "@/lib/db/transactions";
import {
  costText,
  groupHealth,
  groupProducts,
  healthOf,
  isCounted,
  isMenu,
  isMoney,
  naira,
  numberOrNull,
  parseOptionalNumber,
  priceText,
  shelfValue,
  typeLabelOf,
  type ProductGroup,
} from "@/lib/stock/model";
import type { Sku, StockColor } from "@/types/bridgewise";

const HINT_EMPTY = "Add at least one detail to save.";
const HINT_NUMBERS = "Use numbers only for counts and prices (no minus sign).";

const BADGE: Record<StockColor, { label: string; className: string }> = {
  GREEN: { label: "In stock", className: "pill-green" },
  YELLOW: { label: "Running low", className: "pill-orange" },
  RED: { label: "Out of stock", className: "pill-red" },
};

function initial(name: string) {
  return name.trim().charAt(0).toUpperCase() || "?";
}

function tileClass(health: StockColor | null) {
  return health === "RED"
    ? "bg-[#FDECEC] text-[#D64545]"
    : health === "YELLOW"
      ? "bg-[#FFF1D9] text-[#B9770E]"
      : "bg-[#E4F1EA] text-[#0B4D35]";
}

/** The price shown on a card: one price, "From ₦x" when types differ, or "Price not set". */
function groupPriceText(g: ProductGroup): string {
  const prices = g.items.map((s) => s.unit_selling_price).filter(isMoney);
  if (prices.length === 0) return "Price not set";
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  return min === max && prices.length === g.items.length ? naira(min) : `From ${naira(min)}`;
}

// ── Small pieces ─────────────────────────────────────────────────────────────

function HealthPill({ sku }: { sku: Sku }) {
  const health = healthOf(sku);
  if (isMenu(sku)) return <span className="pill pill-indigo !px-1.5 !py-0.5 !text-[10.5px]">Menu</span>;
  if (!health) {
    return <span className="pill pill-grey !px-1.5 !py-0.5 !text-[10.5px]">Stock not counted</span>;
  }
  const b = BADGE[health];
  return <span className={`pill ${b.className} !px-1.5 !py-0.5 !text-[10.5px]`}>{b.label}</span>;
}

function ProductCard({
  group,
  index,
  onOpen,
  onMenu,
  onRestock,
}: {
  group: ProductGroup;
  index: number;
  onOpen: () => void;
  onMenu: () => void;
  onRestock: () => void;
}) {
  const health = groupHealth(group);
  const menu = group.kind === "menu";
  const single = group.items[0];
  return (
    <li className="anim-card flex items-center gap-2 py-3" style={{ ["--i" as string]: Math.min(index, 8) }}>
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        <span
          className={`flex size-11 shrink-0 items-center justify-center rounded-[14px] text-[16px] font-extrabold ${tileClass(health)}`}
        >
          {initial(group.name)}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-bold text-[#0F1A14]">{group.name}</span>
          <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12.5px] text-[#5D6B63]">
            {menu ? (
              <span className="pill pill-indigo !px-1.5 !py-0.5 !text-[10.5px]">Menu</span>
            ) : group.countedTypes > 0 ? (
              <span className="amount">{group.totalLeft} left</span>
            ) : null}
            {group.hasTypes ? (
              <span>
                {group.items.length} type{group.items.length === 1 ? "" : "s"}
              </span>
            ) : !menu && group.countedTypes === 0 ? (
              <span className="pill pill-grey !px-1.5 !py-0.5 !text-[10.5px]">Stock not counted</span>
            ) : null}
            {group.hasTypes && group.uncounted > 0 && group.countedTypes > 0 ? (
              <span className="pill pill-grey !px-1.5 !py-0.5 !text-[10.5px]">Some not counted</span>
            ) : null}
            {group.out > 0 ? (
              <span className="pill pill-red !px-1.5 !py-0.5 !text-[10.5px]">
                {group.hasTypes ? `${group.out} out` : "Out of stock"}
              </span>
            ) : group.low > 0 ? (
              <span className="pill pill-orange !px-1.5 !py-0.5 !text-[10.5px]">
                {group.hasTypes ? `${group.low} low` : "Running low"}
              </span>
            ) : !group.hasTypes && health === "GREEN" ? (
              <HealthPill sku={single} />
            ) : null}
          </span>
        </span>
        <span className="shrink-0 text-right">
          <span className="amount block text-[15px] font-extrabold text-[#0F1A14]">{groupPriceText(group)}</span>
        </span>
      </button>
      {!group.hasTypes && health === "RED" ? (
        <button type="button" onClick={onRestock} className="btn btn-success !min-h-9 shrink-0 !rounded-xl !px-3 text-[13px]">
          Restock
        </button>
      ) : null}
      <button
        type="button"
        onClick={onMenu}
        aria-label={`More for ${group.name}`}
        className="icon-btn !size-9 shrink-0 rounded-xl text-[#5D6B63] active:bg-[#EEF3F0]"
      >
        <Ellipsis className="size-5" aria-hidden />
      </button>
    </li>
  );
}

// ── Number field helper ──────────────────────────────────────────────────────

function Field({
  label,
  value,
  onChange,
  placeholder,
  numeric,
  decimal,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  numeric?: boolean;
  decimal?: boolean;
  disabled?: boolean;
}) {
  return (
    <label className="label">
      {label}
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        inputMode={numeric ? "numeric" : decimal ? "decimal" : undefined}
        placeholder={placeholder}
        disabled={disabled}
        autoComplete="off"
        className="field mt-1"
      />
    </label>
  );
}

// ── Add a product ────────────────────────────────────────────────────────────

type Mode = "count" | "maker" | "menu";
type TypeRow = {
  id: number;
  label: string;
  count: string;
  price: string;
  cost: string;
  priceTouched: boolean;
  costTouched: boolean;
};

const MODES: { id: Mode; label: string; sub: string }[] = [
  { id: "count", label: "Count my stock", sub: "Keeps count of what you have" },
  { id: "maker", label: "I make this", sub: "Cost worked out from a batch" },
  { id: "menu", label: "Always available (menu)", sub: "No counting, never runs out" },
];

function ProductFormSheet({ onClose }: { onClose: () => void }) {
  const [mode, setMode] = useState<Mode>("count");
  const [name, setName] = useState("");
  const [cost, setCost] = useState("");
  const [price, setPrice] = useState("");
  const [count, setCount] = useState("");
  const [threshold, setThreshold] = useState("");
  const [batchCost, setBatchCost] = useState("");
  const [batchQty, setBatchQty] = useState("");
  const [rows, setRows] = useState<TypeRow[]>([]);
  const [nextId, setNextId] = useState(1);
  const [hint, setHint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const menu = mode === "menu";
  const maker = mode === "maker";
  const bq = parseOptionalNumber(batchQty, true);
  const bc = parseOptionalNumber(batchCost);
  const derivedCost =
    maker && !bq.blank && bq.ok && bq.value > 0 && !bc.blank && bc.ok ? bc.value / bq.value : null;

  function addRow() {
    setRows((r) => [
      ...r,
      { id: nextId, label: "", count: "", price: "", cost: "", priceTouched: false, costTouched: false },
    ]);
    setNextId((n) => n + 1);
  }
  function patchRow(id: number, patch: Partial<TypeRow>) {
    setRows((r) => r.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setHint(null);

    const typedAnything =
      name.trim() ||
      cost.trim() ||
      price.trim() ||
      count.trim() ||
      threshold.trim() ||
      batchCost.trim() ||
      batchQty.trim() ||
      rows.some((r) => r.label.trim() || r.count.trim() || r.price.trim() || r.cost.trim());
    if (!typedAnything) {
      setHint(HINT_EMPTY);
      return;
    }

    const costN = maker ? derivedCost : numberOrNull(cost);
    const priceN = numberOrNull(price);
    const countN = menu ? null : numberOrNull(count, true);
    const thrN = menu ? null : numberOrNull(threshold, true);
    const types: ProductTypeInput[] = [];
    for (const r of rows) {
      const effPrice = numberOrNull(r.priceTouched ? r.price : price);
      const effCost = maker ? derivedCost : numberOrNull(r.costTouched ? r.cost : cost);
      const c = menu ? null : numberOrNull(r.count, true);
      if (effPrice === undefined || effCost === undefined || c === undefined) {
        setHint(HINT_NUMBERS);
        return;
      }
      types.push({ label: r.label, qty: c, cost: effCost, price: effPrice });
    }
    if (
      costN === undefined ||
      priceN === undefined ||
      countN === undefined ||
      thrN === undefined ||
      (maker && ((!bq.blank && !bq.ok) || (!bc.blank && !bc.ok)))
    ) {
      setHint(HINT_NUMBERS);
      return;
    }

    setBusy(true);
    try {
      await createProduct({
        name,
        kind: menu ? "menu" : "counted",
        cost: costN,
        price: priceN,
        qty: countN,
        threshold: thrN,
        types,
        product_type: maker ? "maker" : "reseller",
        batch_cost: maker && !bc.blank && bc.ok ? bc.value : null,
        batch_qty: maker && !bq.blank && bq.ok ? bq.value : null,
      });
      onClose();
    } catch (err) {
      setHint(err instanceof Error ? err.message : "Could not save this product. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title="Add a product" onClose={onClose}>
      <form onSubmit={onSubmit} className="flex flex-col gap-3" noValidate>
        <div role="radiogroup" aria-label="How do you sell this?" className="grid gap-1.5 rounded-2xl bg-[#EEF3F0] p-1">
          {MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={mode === m.id}
              onClick={() => setMode(m.id)}
              className={`rounded-xl px-3 py-2 text-left transition-colors ${
                mode === m.id ? "bg-[#0B4D35] text-white shadow-sm" : "text-[#2F3D35]"
              }`}
            >
              <span className="block text-[14px] font-bold">{m.label}</span>
              <span className={`block text-[12px] ${mode === m.id ? "text-white/80" : "text-[#5D6B63]"}`}>{m.sub}</span>
            </button>
          ))}
        </div>

        <Field label="Product name" value={name} onChange={setName} placeholder="Chanel bag" />

        {maker ? (
          <>
            <div className="grid grid-cols-2 gap-3">
              <Field label="What the batch cost (₦)" value={batchCost} onChange={setBatchCost} decimal placeholder="Total spent" />
              <Field label="Items in the batch" value={batchQty} onChange={setBatchQty} numeric placeholder="e.g. 20" />
            </div>
            {derivedCost !== null ? (
              <p className="hint">
                Each one costs you <b className="text-[#0F1A14]">₦{derivedCost.toFixed(2)}</b>
              </p>
            ) : null}
          </>
        ) : (
          <Field
            label={menu ? "What it costs you (₦, optional)" : "What it cost you each (₦)"}
            value={cost}
            onChange={setCost}
            decimal
          />
        )}
        <Field label="Your selling price (₦)" value={price} onChange={setPrice} decimal />

        {!menu ? (
          <>
            <div className="grid grid-cols-2 gap-3">
              <Field
                label="How many do you have?"
                value={count}
                onChange={setCount}
                numeric
                placeholder="Leave blank to skip"
              />
              <Field label="Warn me at" value={threshold} onChange={setThreshold} numeric placeholder="4" />
            </div>
            <p className="hint">
              Leave the count blank and we will not count this product. You can start counting later.
            </p>
          </>
        ) : null}

        <div className="rounded-2xl border border-[#E3EAE6] p-3">
          <p className="text-[14px] font-extrabold text-[#0F1A14]">Types (optional)</p>
          <p className="hint mb-2">
            For colours or sizes, like Black, Red or Large. Each type keeps its own {menu ? "price" : "count and price"}.
          </p>
          <div className="flex flex-col gap-3">
            {rows.map((r) => (
              <div key={r.id} className="rounded-xl bg-[#F3F6F4] p-2.5">
                <div className="flex items-end gap-2">
                  <label className="label min-w-0 flex-1">
                    Type name
                    <input
                      value={r.label}
                      onChange={(e) => patchRow(r.id, { label: e.target.value })}
                      placeholder="Black"
                      autoComplete="off"
                      className="field mt-1"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => setRows((x) => x.filter((y) => y.id !== r.id))}
                    aria-label="Remove this type"
                    className="icon-btn shrink-0 bg-white text-[#5D6B63]"
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </button>
                </div>
                <div className={`mt-2 grid gap-2 ${menu ? "grid-cols-2" : "grid-cols-3"}`}>
                  {!menu ? (
                    <Field label="Count" value={r.count} onChange={(v) => patchRow(r.id, { count: v })} numeric />
                  ) : null}
                  <Field
                    label="Price (₦)"
                    value={r.priceTouched ? r.price : price}
                    onChange={(v) => patchRow(r.id, { price: v, priceTouched: true })}
                    decimal
                  />
                  <Field
                    label="Cost (₦)"
                    value={maker ? (derivedCost !== null ? derivedCost.toFixed(2) : "") : r.costTouched ? r.cost : cost}
                    onChange={(v) => patchRow(r.id, { cost: v, costTouched: true })}
                    decimal
                    disabled={maker}
                  />
                </div>
              </div>
            ))}
          </div>
          <button type="button" onClick={addRow} className="btn btn-quiet mt-2 w-full !min-h-10">
            <Plus className="size-4" aria-hidden />
            Add a type
          </button>
        </div>

        {hint ? <Hint>{hint}</Hint> : null}
        <button type="submit" disabled={busy} className="btn btn-primary min-h-[54px]">
          {busy ? "Saving…" : "Save product"}
        </button>
      </form>
    </Sheet>
  );
}

// ── Edit a product, or one type ──────────────────────────────────────────────

function EditSheet({
  sku,
  productLevel,
  onClose,
}: {
  sku: Sku;
  /** Rename the whole product (every type) instead of editing one record. */
  productLevel: boolean;
  onClose: () => void;
}) {
  const menu = isMenu(sku);
  const [name, setName] = useState(sku.product_name ?? sku.display_name);
  const [label, setLabel] = useState(typeLabelOf(sku));
  const [cost, setCost] = useState(isMoney(sku.unit_cost_price) ? String(sku.unit_cost_price) : "");
  const [price, setPrice] = useState(isMoney(sku.unit_selling_price) ? String(sku.unit_selling_price) : "");
  const [threshold, setThreshold] = useState(String(sku.low_stock_threshold));
  const [start, setStart] = useState("");
  const [hint, setHint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const uncounted = !menu && !isCounted(sku);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setHint(null);
    const costN = numberOrNull(cost);
    const priceN = numberOrNull(price);
    const thrN = numberOrNull(threshold, true);
    const startN = uncounted ? numberOrNull(start, true) : null;
    if (costN === undefined || priceN === undefined || thrN === undefined || startN === undefined) {
      setHint(HINT_NUMBERS);
      return;
    }
    setBusy(true);
    try {
      await updateSku({
        sku_id: sku.sku_id,
        ...(productLevel || !sku.group_id ? { name } : {}),
        ...(sku.group_id && !productLevel ? { type_label: label } : {}),
        ...(productLevel
          ? {}
          : { unit_cost_price: costN, unit_selling_price: priceN, low_stock_threshold: thrN }),
        ...(!productLevel && startN !== null ? { start_count: startN } : {}),
      });
      onClose();
    } catch (err) {
      setHint(err instanceof Error ? err.message : "Could not save. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const title = productLevel ? "Rename product" : sku.group_id ? `Edit ${typeLabelOf(sku) || "type"}` : "Edit product";

  return (
    <Sheet title={title} onClose={onClose} z={60}>
      <form onSubmit={onSubmit} className="flex flex-col gap-3" noValidate>
        {productLevel || !sku.group_id ? <Field label="Product name" value={name} onChange={setName} /> : null}
        {sku.group_id && !productLevel ? <Field label="Type name" value={label} onChange={setLabel} /> : null}
        {!productLevel ? (
          <>
            <Field label="What it cost you each (₦)" value={cost} onChange={setCost} decimal />
            <Field label="Your selling price (₦)" value={price} onChange={setPrice} decimal />
            {!menu ? <Field label="Warn me at" value={threshold} onChange={setThreshold} numeric /> : null}
            {uncounted ? (
              <Field
                label="Start counting from"
                value={start}
                onChange={setStart}
                numeric
                placeholder="Leave blank to keep not counting"
              />
            ) : !menu ? (
              <p className="hint">
                You have {isCounted(sku) ? sku.stock_qty : 0} in stock. This number changes when you mark a sale, log a
                return or add new stock.
              </p>
            ) : (
              <p className="hint">Menu items are always available, so there is no stock to count.</p>
            )}
          </>
        ) : null}
        {hint ? <Hint>{hint}</Hint> : null}
        <button type="submit" disabled={busy} className="btn btn-primary min-h-[54px]">
          {busy ? "Saving…" : "Save changes"}
        </button>
      </form>
    </Sheet>
  );
}

// ── Add a type, move, remove ─────────────────────────────────────────────────

function AddTypeSheet({ group, onClose }: { group: ProductGroup; onClose: () => void }) {
  const first = group.items[0];
  const menu = group.kind === "menu";
  const [label, setLabel] = useState("");
  const [count, setCount] = useState("");
  const [price, setPrice] = useState(isMoney(first.unit_selling_price) ? String(first.unit_selling_price) : "");
  const [cost, setCost] = useState(isMoney(first.unit_cost_price) ? String(first.unit_cost_price) : "");
  const [hint, setHint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setHint(null);
    if (!label.trim() && !count.trim() && !price.trim() && !cost.trim()) {
      setHint(HINT_EMPTY);
      return;
    }
    const c = menu ? null : numberOrNull(count, true);
    const p = numberOrNull(price);
    const k = numberOrNull(cost);
    if (c === undefined || p === undefined || k === undefined) {
      setHint(HINT_NUMBERS);
      return;
    }
    setBusy(true);
    try {
      await addType(group.key, { label, qty: c, price: p, cost: k });
      onClose();
    } catch (err) {
      setHint(err instanceof Error ? err.message : "Could not add the type. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title={`Add a type to ${group.name}`} onClose={onClose} z={60}>
      <form onSubmit={onSubmit} className="flex flex-col gap-3" noValidate>
        <Field label="Type name" value={label} onChange={setLabel} placeholder="Red" />
        {!menu ? (
          <Field label="How many do you have?" value={count} onChange={setCount} numeric placeholder="Leave blank to skip" />
        ) : null}
        <Field label="Your selling price (₦)" value={price} onChange={setPrice} decimal />
        <Field label="What it cost you each (₦)" value={cost} onChange={setCost} decimal />
        {hint ? <Hint>{hint}</Hint> : null}
        <button type="submit" disabled={busy} className="btn btn-primary min-h-[54px]">
          {busy ? "Saving…" : "Add type"}
        </button>
      </form>
    </Sheet>
  );
}

function MoveSheet({
  group,
  others,
  onClose,
}: {
  group: ProductGroup;
  others: ProductGroup[];
  onClose: () => void;
}) {
  const [target, setTarget] = useState("");
  const [label, setLabel] = useState("");
  const [hint, setHint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const choices = others.filter((g) => g.key !== group.key && g.kind === group.kind);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!target) {
      setHint("Pick the product to move this into.");
      return;
    }
    setBusy(true);
    try {
      for (const sku of group.items) {
        await moveIntoProduct(sku.sku_id, { key: target }, group.items.length === 1 ? label : undefined);
      }
      onClose();
    } catch (err) {
      setHint(err instanceof Error ? err.message : "Could not move it. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title="Move into another product" onClose={onClose} z={60}>
      <form onSubmit={onSubmit} className="flex flex-col gap-3" noValidate>
        <p className="text-[15px] text-[#5D6B63]">
          <b>{group.name}</b> becomes a type of the product you pick. Your counts, old orders and receipts stay as they
          are.
        </p>
        {choices.length === 0 ? (
          <Hint>You have no other product to move this into yet.</Hint>
        ) : (
          <>
            <label className="label">
              Move into
              <select value={target} onChange={(e) => setTarget(e.target.value)} className="field mt-1">
                <option value="">Pick a product</option>
                {choices.map((g) => (
                  <option key={g.key} value={g.key}>
                    {g.name}
                  </option>
                ))}
              </select>
            </label>
            {group.items.length === 1 ? (
              <Field label="Name this type (optional)" value={label} onChange={setLabel} placeholder="Black" />
            ) : null}
          </>
        )}
        {hint ? <Hint>{hint}</Hint> : null}
        <button type="submit" disabled={busy || choices.length === 0} className="btn btn-primary min-h-[54px]">
          {busy ? "Moving…" : "Move"}
        </button>
      </form>
    </Sheet>
  );
}

type RemoveTarget = { kind: "product"; group: ProductGroup } | { kind: "type"; group: ProductGroup; sku: Sku };

function RemoveSheet({
  target,
  onClose,
  onRemoved,
}: {
  target: RemoveTarget;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const name = target.group.name;
  const message =
    target.kind === "product"
      ? target.group.hasTypes
        ? `Remove ${name}? This takes it and all ${target.group.items.length} of its types out of your Stock Room.`
        : `Remove ${name} from your Stock Room?`
      : `Remove the ${typeLabelOf(target.sku) || "type"} type of ${name}? The other types stay.`;

  async function confirm() {
    if (busy) return;
    setBusy(true);
    try {
      if (target.kind === "product") await removeProduct(target.group.key);
      else await removeType(target.sku.sku_id);
      onRemoved();
      onClose();
    } catch (err) {
      setHint(err instanceof Error ? err.message : "Could not remove it. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title="Remove this?" onClose={onClose} z={70}>
      <div className="flex flex-col gap-3">
        <p className="text-[16px] leading-relaxed text-[#0F1A14]">{message}</p>
        <p className="hint">Your past sales and receipts stay correct.</p>
        {hint ? <Hint>{hint}</Hint> : null}
        <button type="button" onClick={() => void confirm()} disabled={busy} className="btn btn-danger min-h-[54px]">
          {busy ? "Removing…" : "Remove"}
        </button>
        <button type="button" onClick={onClose} className="btn btn-quiet">
          Keep it
        </button>
      </div>
    </Sheet>
  );
}

// ── The opened product: its types ────────────────────────────────────────────

function ProductSheet({
  group,
  paceOf,
  onClose,
  onEdit,
  onRestock,
  onRemove,
  onAddType,
  onMove,
}: {
  group: ProductGroup;
  paceOf: (sku: Sku) => number;
  onClose: () => void;
  onEdit: (sku: Sku, productLevel: boolean) => void;
  onRestock: (sku: Sku) => void;
  onRemove: (t: RemoveTarget) => void;
  onAddType: () => void;
  onMove: () => void;
}) {
  const menu = group.kind === "menu";
  return (
    <Sheet title={group.name} onClose={onClose} z={55}>
      <div className="flex flex-col gap-3">
        <p className="text-[14px] text-[#5D6B63]">
          {menu
            ? "Menu item. Always available."
            : group.countedTypes > 0
              ? `${group.totalLeft} left in all`
              : "Stock not counted"}
        </p>
        <ul className="divide-y divide-[#EEF3F0] rounded-2xl border border-[#E3EAE6] px-3">
          {group.items.map((sku) => {
            const pace = healthOf(sku) === "YELLOW" ? paceOf(sku) : 0;
            return (
              <li key={sku.sku_id} className="py-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-[15px] font-bold text-[#0F1A14]">
                      {group.hasTypes ? typeLabelOf(sku) || "Type" : "Details"}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12.5px] text-[#5D6B63]">
                      {isCounted(sku) ? <span className="amount">{sku.stock_qty} left</span> : null}
                      <HealthPill sku={sku} />
                    </div>
                    {pace >= 1 ? (
                      <p className="mt-1 text-[12px] font-semibold text-[#9A3412]">
                        Add about {pace} more, based on this week
                      </p>
                    ) : null}
                  </div>
                  <div className="shrink-0 text-right text-[13px]">
                    <p className="amount font-extrabold text-[#0F1A14]">{priceText(sku.unit_selling_price)}</p>
                    <p className="amount text-[#5D6B63]">{costText(sku.unit_cost_price)}</p>
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => onEdit(sku, false)}
                    className="btn btn-quiet !min-h-9 !rounded-xl !px-3 text-[13px]"
                  >
                    Edit
                  </button>
                  {!menu ? (
                    <button
                      type="button"
                      onClick={() => onRestock(sku)}
                      className="btn btn-quiet !min-h-9 !rounded-xl !px-3 text-[13px]"
                    >
                      <PackagePlus className="size-4" aria-hidden />
                      Add stock
                    </button>
                  ) : null}
                  {group.hasTypes ? (
                    <button
                      type="button"
                      onClick={() => onRemove({ kind: "type", group, sku })}
                      className="btn btn-quiet !min-h-9 !rounded-xl !px-3 text-[13px] !text-[#B91C1C]"
                    >
                      Remove type
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={onAddType} className="btn btn-secondary !min-h-11 text-[14px]">
            <Plus className="size-4" aria-hidden />
            Add a type
          </button>
          <button type="button" onClick={onMove} className="btn btn-secondary !min-h-11 text-[14px]">
            Move into another product
          </button>
          {group.hasTypes ? (
            <button
              type="button"
              onClick={() => onEdit(group.items[0], true)}
              className="btn btn-quiet !min-h-11 text-[14px]"
            >
              Rename product
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => onRemove({ kind: "product", group })}
            className="btn btn-quiet !min-h-11 text-[14px] !text-[#B91C1C]"
          >
            <Trash2 className="size-4" aria-hidden />
            Remove product
          </button>
        </div>
      </div>
    </Sheet>
  );
}

function CardMenu({
  group,
  onClose,
  onOpen,
  onEdit,
  onRestock,
  onAddType,
  onMove,
  onRemove,
}: {
  group: ProductGroup;
  onClose: () => void;
  onOpen: () => void;
  onEdit: () => void;
  onRestock: () => void;
  onAddType: () => void;
  onMove: () => void;
  onRemove: () => void;
}) {
  const row =
    "flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-[15px] font-bold text-[#0F1A14] active:bg-[#EEF3F0]";
  return (
    <Sheet title={group.name} onClose={onClose} z={55}>
      <div className="flex flex-col">
        <button type="button" className={row} onClick={onOpen}>
          {group.hasTypes ? "See the types" : "See details"}
        </button>
        <button type="button" className={row} onClick={onEdit}>
          {group.hasTypes ? "Rename product" : "Edit"}
        </button>
        {group.kind !== "menu" ? (
          <button type="button" className={row} onClick={onRestock}>
            Add new stock
          </button>
        ) : null}
        <button type="button" className={row} onClick={onAddType}>
          Add a type
        </button>
        <button type="button" className={row} onClick={onMove}>
          Move into another product
        </button>
        <button type="button" className={`${row} !text-[#B91C1C]`} onClick={onRemove}>
          Remove product
        </button>
      </div>
    </Sheet>
  );
}

// ── The screen ───────────────────────────────────────────────────────────────

type StockFilter = "all" | "YELLOW" | "RED";

export function StockRoom({ restockToken }: { restockToken?: number } = {}) {
  const skus = useSkus();
  const orders = useOrders();
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [edit, setEdit] = useState<{ sku: Sku; productLevel: boolean } | null>(null);
  const [typeFor, setTypeFor] = useState<string | null>(null);
  const [moveFor, setMoveFor] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<RemoveTarget | null>(null);
  const [restock, setRestock] = useState<{ skuId: string } | null>(null);
  const [filter, setFilter] = useState<StockFilter>("all");
  const [query, setQuery] = useState("");
  const [removedNote, setRemovedNote] = useState(false);

  // "Add stock" on Home opens the restock sheet straight away.
  useEffect(() => {
    if (restockToken) setRestock({ skuId: "" });
  }, [restockToken]);

  useEffect(() => {
    if (!removedNote) return;
    const t = window.setTimeout(() => setRemovedNote(false), 4000);
    return () => window.clearTimeout(t);
  }, [removedNote]);

  const groups = useMemo(() => groupProducts(skus ?? []), [skus]);
  const byKey = useMemo(() => new Map(groups.map((g) => [g.key, g])), [groups]);

  if (skus === undefined || orders === undefined) {
    return (
      <section className="flex min-h-full flex-col items-center justify-center px-6 py-10 text-center">
        <h1 className="page-title">Stock</h1>
        <p className="mt-3 text-[15px] text-[#5D6B63]">Loading your stock…</p>
      </section>
    );
  }

  const counted = groups.filter((g) => g.kind === "counted");
  const menuItems = groups.filter((g) => g.kind === "menu");
  const q = query.trim().toLowerCase();
  const matches = (g: ProductGroup) =>
    !q || g.name.toLowerCase().includes(q) || g.items.some((s) => typeLabelOf(s).toLowerCase().includes(q));
  const worst = (g: ProductGroup) => (g.out > 0 ? 0 : g.low > 0 ? 1 : 2);
  const shownCounted = counted
    .filter(matches)
    .filter((g) => filter === "all" || (filter === "RED" ? g.out > 0 : g.low > 0))
    .sort((a, b) => worst(a) - worst(b) || a.name.localeCompare(b.name));
  const shownMenu = filter === "all" ? menuItems.filter(matches) : [];
  const lowN = counted.filter((g) => g.low > 0 && g.out === 0).length;
  const outN = counted.filter((g) => g.out > 0).length;
  const chips: { id: StockFilter; label: string; n: number }[] = [
    { id: "all", label: "All", n: groups.length },
    { id: "YELLOW", label: "Running low", n: lowN },
    { id: "RED", label: "Out of stock", n: outN },
  ];
  const openGroup = open ? byKey.get(open) : undefined;
  const menuGroup = menuFor ? byKey.get(menuFor) : undefined;
  const typeGroup = typeFor ? byKey.get(typeFor) : undefined;
  const moveGroup = moveFor ? byKey.get(moveFor) : undefined;

  function renderList(list: ProductGroup[]) {
    return (
      <ul className="card divide-y divide-[#EEF3F0] px-4">
        {list.map((g, i) => (
          <ProductCard
            key={g.key}
            group={g}
            index={i}
            onOpen={() => setOpen(g.key)}
            onMenu={() => setMenuFor(g.key)}
            onRestock={() => setRestock({ skuId: g.items[0].sku_id })}
          />
        ))}
      </ul>
    );
  }

  return (
    <section className="flex min-h-full flex-col gap-3 px-4 pb-8 pt-2">
      <div className="flex items-center gap-2">
        <h1 className="page-title flex-1">Stock</h1>
        <button
          type="button"
          onClick={() => setRestock({ skuId: "" })}
          disabled={counted.length === 0}
          className="btn btn-secondary !min-h-10 !rounded-xl !px-3 text-[13px]"
        >
          <PackagePlus className="size-4" aria-hidden />
          Add stock
        </button>
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="btn btn-success !min-h-10 !rounded-xl !px-3 text-[13px]"
        >
          <Plus className="size-4" strokeWidth={2.5} aria-hidden />
          Product
        </button>
      </div>

      {removedNote ? (
        <p className="rounded-xl bg-[#E4F1EA] px-3 py-2 text-[14px] font-bold text-[#0B4D35]" role="status">
          Removed. Your past sales are safe.
        </p>
      ) : null}

      {groups.length === 0 ? (
        <EmptyState
          art={<ShelfArt className="w-full" />}
          title="Your shelf is empty"
          body="Add your first product. You can count its stock, or list it as always available."
        />
      ) : (
        <>
          <label className="relative block">
            <span className="sr-only">Find a product</span>
            <Search
              className="pointer-events-none absolute left-3.5 top-1/2 size-[18px] -translate-y-1/2 text-[#93A098]"
              aria-hidden
            />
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

          {shownCounted.length > 0 ? renderList(shownCounted) : null}
          {shownMenu.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <h2 className="px-1 pt-1 text-[15px] font-extrabold text-[#0F1A14]">Menu</h2>
              {renderList(shownMenu)}
            </div>
          ) : null}
          {shownCounted.length === 0 && shownMenu.length === 0 ? (
            <p className="card px-4 py-6 text-center text-[14px] text-[#5D6B63]">No products match.</p>
          ) : null}

          <div className="card flex items-center justify-between px-4 py-3.5">
            <div>
              <p className="text-[12.5px] font-semibold text-[#5D6B63]">Value on your shelf</p>
              <p className="amount text-[20px] font-extrabold text-[#0F1A14]">{naira(shelfValue(skus))}</p>
            </div>
            <p className="max-w-[10rem] text-right text-[12px] text-[#93A098]">at cost price, counted products only</p>
          </div>
        </>
      )}

      {adding ? <ProductFormSheet onClose={() => setAdding(false)} /> : null}

      {menuGroup ? (
        <CardMenu
          group={menuGroup}
          onClose={() => setMenuFor(null)}
          onOpen={() => {
            setMenuFor(null);
            setOpen(menuGroup.key);
          }}
          onEdit={() => {
            setMenuFor(null);
            setEdit({ sku: menuGroup.items[0], productLevel: menuGroup.hasTypes });
          }}
          onRestock={() => {
            setMenuFor(null);
            setRestock({ skuId: menuGroup.items[0].sku_id });
          }}
          onAddType={() => {
            setMenuFor(null);
            setTypeFor(menuGroup.key);
          }}
          onMove={() => {
            setMenuFor(null);
            setMoveFor(menuGroup.key);
          }}
          onRemove={() => {
            setMenuFor(null);
            setRemoveTarget({ kind: "product", group: menuGroup });
          }}
        />
      ) : null}

      {openGroup ? (
        <ProductSheet
          group={openGroup}
          paceOf={(sku) => sevenDayVelocityFromOrders(sku.sku_id, orders)}
          onClose={() => setOpen(null)}
          onEdit={(sku, productLevel) => setEdit({ sku, productLevel })}
          onRestock={(sku) => setRestock({ skuId: sku.sku_id })}
          onRemove={setRemoveTarget}
          onAddType={() => setTypeFor(openGroup.key)}
          onMove={() => setMoveFor(openGroup.key)}
        />
      ) : null}

      {edit ? <EditSheet sku={edit.sku} productLevel={edit.productLevel} onClose={() => setEdit(null)} /> : null}
      {typeGroup ? <AddTypeSheet group={typeGroup} onClose={() => setTypeFor(null)} /> : null}
      {moveGroup ? <MoveSheet group={moveGroup} others={groups} onClose={() => setMoveFor(null)} /> : null}
      {removeTarget ? (
        <RemoveSheet
          target={removeTarget}
          onClose={() => setRemoveTarget(null)}
          onRemoved={() => {
            setRemovedNote(true);
            setOpen(null);
          }}
        />
      ) : null}
      {restock ? <RestockSheet skus={skus} initialSkuId={restock.skuId} onClose={() => setRestock(null)} /> : null}
    </section>
  );
}
