"use client";

import { Minus, Plus, X } from "lucide-react";
import { forwardRef, useImperativeHandle, useMemo, useState } from "react";
import {
  addToBasket,
  basketTotal,
  newLineId,
  shortageText,
  stockShortages,
  type BasketLine,
} from "@/lib/orders/lines";
import { groupProducts, isCounted, isMenu, isMoney, naira, parseOptionalNumber, priceText, typeLabelOf, type ProductGroup } from "@/lib/stock/model";
import type { Sku } from "@/types/bridgewise";

export type LinesEditorHandle = {
  /** Adds whatever is half-filled in the 'add item' boxes, so nothing typed is lost on save. Returns the full list. */
  commitDraft: () => BasketLine[];
};

const MAX_QTY = 999;

function productLabel(g: ProductGroup): string {
  return g.kind === "menu"
    ? `${g.name} · Menu`
    : g.hasTypes
      ? `${g.name} · ${g.items.length} types`
      : g.countedTypes > 0
        ? `${g.name} · ${g.totalLeft} left`
        : `${g.name} · Stock not counted`;
}

/**
 * The order basket: pick a product (and a type), set how many, tap 'Add item',
 * and keep going. Every line can be changed or removed. The same product again
 * adds to the line already there. Live stock is shown for each line; a line
 * that is short turns red, and the message names it.
 */
export const LinesEditor = forwardRef<LinesEditorHandle, { skus: Sku[]; lines: BasketLine[]; onChange: (lines: BasketLine[]) => void; idPrefix?: string; showTotal?: boolean }>(
  function LinesEditor({ skus, lines, onChange, idPrefix = "lines", showTotal = true }, ref) {
    const groups = useMemo(() => groupProducts(skus), [skus]);
    const [groupKey, setGroupKey] = useState("");
    const [typeId, setTypeId] = useState("");
    const [itemName, setItemName] = useState("");
    const [qty, setQty] = useState("");
    const [price, setPrice] = useState("");
    const [hint, setHint] = useState<string | null>(null);

    const group = groups.find((g) => g.key === groupKey);
    const selected: Sku | undefined = group ? (group.hasTypes ? group.items.find((s) => s.sku_id === typeId) : group.items[0]) : undefined;
    const shortages = useMemo(() => stockShortages(lines.map((l) => ({ product_id: l.product_id, quantity: l.quantity })), skus), [lines, skus]);
    const shortIds = new Set(shortages.map((s) => s.sku_id));
    const total = basketTotal(lines);

    const hasDraft = !!(groupKey || itemName.trim() || price.trim());

    function reset() {
      setGroupKey("");
      setTypeId("");
      setItemName("");
      setQty("");
      setPrice("");
    }

    /** Builds the line from the boxes, or explains what is wrong. */
    function draftLine(): BasketLine | string | null {
      if (!hasDraft) return null;
      const q = parseOptionalNumber(qty, true);
      const p = parseOptionalNumber(price);
      if ((!q.blank && (!q.ok || q.value < 1 || q.value > MAX_QTY)) || (!p.blank && !p.ok)) {
        return "Use numbers only for how many and price (no minus sign).";
      }
      const quantity = q.blank ? 1 : q.ok ? q.value : 1;
      const typed = p.blank ? undefined : p.ok ? p.value : undefined;
      if (selected) {
        return {
          line_id: newLineId(),
          product_id: selected.sku_id,
          product_name: selected.display_name,
          ...(typeLabelOf(selected) ? { type_label: typeLabelOf(selected) } : {}),
          quantity,
          unit_price: typed ?? (isMoney(selected.unit_selling_price) ? selected.unit_selling_price : null),
        };
      }
      if (group) {
        // A product with types but no type picked: keep the name only, with no stock link.
        return { line_id: newLineId(), product_id: "", product_name: group.name, quantity, unit_price: typed ?? null };
      }
      if (itemName.trim() || typed !== undefined) {
        return { line_id: newLineId(), product_id: "", product_name: itemName.trim() || "Item", quantity, unit_price: typed ?? null };
      }
      return null;
    }

    function add() {
      const d = draftLine();
      if (d === null) {
        setHint("Pick a product or type an item first.");
        return;
      }
      if (typeof d === "string") {
        setHint(d);
        return;
      }
      setHint(null);
      onChange(addToBasket(lines, d));
      reset();
    }

    useImperativeHandle(ref, () => ({
      commitDraft() {
        const d = draftLine();
        if (d === null || typeof d === "string") return lines;
        const next = addToBasket(lines, d);
        onChange(next);
        reset();
        return next;
      },
    }));

    const setLine = (id: string, patch: Partial<BasketLine>) => onChange(lines.map((l) => (l.line_id === id ? { ...l, ...patch } : l)));
    const removeLine = (id: string) => onChange(lines.filter((l) => l.line_id !== id));

    function pickFor(line: BasketLine, skuId: string) {
      const sku = skus.find((s) => s.sku_id === skuId);
      if (!sku) return;
      const without = lines.filter((l) => l.line_id !== line.line_id);
      onChange(
        addToBasket(without, {
          line_id: line.line_id,
          product_id: sku.sku_id,
          product_name: sku.display_name,
          ...(typeLabelOf(sku) ? { type_label: typeLabelOf(sku) } : {}),
          quantity: line.quantity,
          unit_price: line.unit_price ?? (isMoney(sku.unit_selling_price) ? sku.unit_selling_price : null),
        }),
      );
    }

    const stepBtn = "flex size-11 shrink-0 items-center justify-center rounded-full border border-[#C9D6CF] bg-white text-[#0B4D35] disabled:opacity-40";

    return (
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-3 rounded-2xl border border-[#E3EAE6] p-3">
          <p className="text-[14px] font-extrabold text-[#0F1A14]">Add an item</p>
          <label className="label">
            Product
            <select
              value={groupKey}
              onChange={(e) => {
                setGroupKey(e.target.value);
                setTypeId("");
                setHint(null);
              }}
              className="field mt-1"
              aria-label="Product"
            >
              <option value="">Not picked yet</option>
              {groups.map((g) => (
                <option key={g.key} value={g.key}>
                  {productLabel(g)}
                </option>
              ))}
            </select>
          </label>
          {group?.hasTypes ? (
            <div>
              <p className="label">Type</p>
              <div className="mt-1 flex flex-wrap gap-2" role="group" aria-label="Pick a type">
                {group.items.map((s) => {
                  const on = s.sku_id === typeId;
                  const left = isCounted(s) ? ` · ${s.stock_qty} left` : "";
                  return (
                    <button
                      key={s.sku_id}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setTypeId(on ? "" : s.sku_id)}
                      className={`min-h-11 rounded-full border px-3.5 text-[14px] font-bold ${on ? "border-[#0B4D35] bg-[#0B4D35] text-white" : "border-[#D5DFD9] bg-white text-[#2F3D35]"}`}
                    >
                      {(s.type_label ?? s.display_name) + left}
                    </button>
                  );
                })}
              </div>
              {!typeId ? <p className="hint mt-1">Pick a type so your stock count stays right.</p> : null}
            </div>
          ) : null}
          {!group ? (
            <label className="label">
              Or type an item that is not in your stock
              <input value={itemName} onChange={(e) => setItemName(e.target.value)} className="field mt-1" placeholder="Delivery, a drink" autoComplete="off" />
            </label>
          ) : null}
          <div className="grid grid-cols-2 gap-3">
            <label className="label">
              How many?
              <input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} className="field mt-1" placeholder="1" />
            </label>
            <label className="label">
              Price each (₦)
              <input
                inputMode="decimal"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                className="field mt-1"
                placeholder={selected ? priceText(selected.unit_selling_price) : "Price not set"}
              />
            </label>
          </div>
          {selected && isMenu(selected) ? <p className="hint">Menu items are always available, so no stock changes.</p> : null}
          {hint ? (
            <p className="rounded-xl bg-[#FEF6DC] px-3 py-2 text-[14px] font-semibold text-[#7A4300]" role="status">
              {hint}
            </p>
          ) : null}
          <button type="button" onClick={add} className="btn btn-secondary min-h-12">
            <Plus className="size-5" aria-hidden />
            Add item
          </button>
        </div>

        {lines.length > 0 ? (
          <ul className="divide-y divide-[#EEF3F0] rounded-2xl border border-[#E3EAE6] px-3" aria-label="Items in this order">
            {lines.map((l) => {
              const sku = l.product_id ? skus.find((s) => s.sku_id === l.product_id) : undefined;
              const counted = !!sku && isCounted(sku);
              const short = !!sku && shortIds.has(sku.sku_id);
              const need = lines.filter((x) => x.product_id === l.product_id).reduce((n, x) => n + x.quantity, 0);
              const left = counted ? (sku!.stock_qty as number) - need : null;
              const tone = short ? "bg-[#FDECEC] text-[#9A2B2B]" : left !== null && left <= (sku?.low_stock_threshold ?? 0) ? "bg-[#FEF0C7] text-[#7A4300]" : "bg-[#E4F1EA] text-[#065F46]";
              return (
                <li key={l.line_id} className="flex flex-col gap-2 py-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="break-words text-[15px] font-extrabold text-[#0F1A14]">{l.product_name}</p>
                      {l.unmatched ? <span className="pill pill-amber mt-0.5 inline-block">Not matched</span> : null}
                      {counted ? (
                        <span className={`mt-0.5 inline-block rounded-full px-2 py-0.5 text-[12px] font-bold ${tone}`}>
                          {short ? `Only ${sku!.stock_qty} in stock` : `${left} left after this`}
                        </span>
                      ) : sku && isMenu(sku) ? (
                        <span className="mt-0.5 block text-[12px] text-[#556259]">Menu item</span>
                      ) : null}
                    </div>
                    <button type="button" onClick={() => removeLine(l.line_id)} aria-label={`Remove ${l.product_name}`} className="icon-btn shrink-0 bg-[#FDECEC] text-[#B93A3A]">
                      <X className="size-5" aria-hidden />
                    </button>
                  </div>
                  {l.unmatched ? (
                    <label className="label">
                      Pick the right product
                      <select value="" onChange={(e) => pickFor(l, e.target.value)} className="field mt-1" aria-label={`Pick the product for ${l.product_name}`}>
                        <option value="">Choose a product</option>
                        {skus
                          .filter((s) => !s.archived)
                          .map((s) => (
                            <option key={s.sku_id} value={s.sku_id}>
                              {s.display_name}
                            </option>
                          ))}
                      </select>
                    </label>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="flex items-center gap-1" role="group" aria-label={`How many ${l.product_name}`}>
                      <button type="button" className={stepBtn} onClick={() => (l.quantity <= 1 ? removeLine(l.line_id) : setLine(l.line_id, { quantity: l.quantity - 1 }))} aria-label="One less">
                        <Minus className="size-5" aria-hidden />
                      </button>
                      <span className="w-9 text-center text-[16px] font-extrabold tabular-nums" aria-live="polite">
                        {l.quantity}
                      </span>
                      <button type="button" className={stepBtn} disabled={l.quantity >= MAX_QTY} onClick={() => setLine(l.line_id, { quantity: l.quantity + 1 })} aria-label="One more">
                        <Plus className="size-5" aria-hidden />
                      </button>
                    </div>
                    <label className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px] font-bold text-[#556259]">
                      <span className="shrink-0">₦ each</span>
                      <input
                        inputMode="decimal"
                        defaultValue={l.unit_price === null ? "" : String(l.unit_price)}
                        key={`${l.line_id}-${l.unit_price ?? "none"}`}
                        onBlur={(e) => {
                          const p = parseOptionalNumber(e.target.value);
                          if (p.blank) setLine(l.line_id, { unit_price: null });
                          else if (p.ok) setLine(l.line_id, { unit_price: p.value });
                          else e.target.value = l.unit_price === null ? "" : String(l.unit_price);
                        }}
                        placeholder="Not set"
                        aria-label={`Price each for ${l.product_name}`}
                        className="field !min-h-11 w-full min-w-0"
                      />
                    </label>
                    <p className="amount w-full text-right text-[14px] font-extrabold text-[#0F1A14] sm:w-auto">{isMoney(l.unit_price) ? naira(l.unit_price * l.quantity) : "No price"}</p>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="rounded-2xl bg-[#F3F6F4] px-3 py-3 text-[14px] text-[#556259]">No items yet. Add one above, or save with just a name.</p>
        )}

        {shortages.length > 0 ? (
          <div role="alert" className="rounded-xl bg-[#FDECEC] px-3 py-2 text-[14px] font-semibold text-[#9A2B2B]">
            {shortages.map((s) => (
              <p key={s.sku_id}>{shortageText(s)}</p>
            ))}
            <p className="mt-1 font-medium">You can still save this order. Add new stock before you mark it as sold.</p>
          </div>
        ) : null}

        {showTotal ? (
        <p className="flex items-center justify-between rounded-2xl bg-[#0B4D35] px-4 py-3 text-white" data-testid={`${idPrefix}-total`}>
          <span className="text-[14px] font-bold">Total</span>
          <span className="amount text-[20px] font-extrabold">{total === null ? "No price yet" : naira(total)}</span>
        </p>
        ) : null}
      </div>
    );
  },
);
