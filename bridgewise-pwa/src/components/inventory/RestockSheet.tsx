"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Hint, Sheet } from "@/components/ui/Sheet";
import { describeDbError } from "@/lib/db/retry";
import { commitRestock } from "@/lib/db/transactions";
import {
  groupKey,
  groupProducts,
  isCounted,
  numberOrNull,
  typeLabelOf,
  type ProductGroup,
} from "@/lib/stock/model";
import type { Sku } from "@/types/bridgewise";

/**
 * Add stock that came in. Every field is optional. A restock is logged per
 * type: pick the product, then the type. A product that was not counted starts
 * counting from the number that came in.
 */
export function RestockSheet({
  skus,
  initialSkuId = "",
  initialQty = "",
  initialTotal = "",
  productHint,
  onClose,
  onSaved,
  z,
}: {
  skus: Sku[];
  initialSkuId?: string;
  initialQty?: string;
  initialTotal?: string;
  productHint?: string;
  onClose: () => void;
  onSaved?: () => void;
  /** Stacking level; raise it when opened on top of another sheet. */
  z?: number;
}) {
  const groups = useMemo(() => groupProducts(skus).filter((g) => g.kind === "counted"), [skus]);
  const initialSku = skus.find((s) => s.sku_id === initialSkuId);
  const [key, setKey] = useState(initialSku ? groupKey(initialSku) : "");
  const [typeId, setTypeId] = useState(initialSku?.group_id ? initialSku.sku_id : "");
  const [qty, setQty] = useState(initialQty);
  const [total, setTotal] = useState(initialTotal);
  const [batchCost, setBatchCost] = useState("");
  const [batchQty, setBatchQty] = useState("");
  const [hint, setHint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const group: ProductGroup | undefined = groups.find((g) => g.key === key);
  const target: Sku | undefined = group ? (group.hasTypes ? group.items.find((s) => s.sku_id === typeId) : group.items[0]) : undefined;
  const isMaker = target?.product_type === "maker";

  // Pre-fill batch fields from the product's defaults when switching to a maker product.
  useEffect(() => {
    if (isMaker && target) {
      setBatchCost(target.batch_cost != null ? String(target.batch_cost) : "");
      setBatchQty(target.batch_qty != null ? String(target.batch_qty) : "");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target?.sku_id]);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setHint(null);

    const typed = isMaker ? batchCost.trim() || batchQty.trim() : qty.trim() || total.trim();
    if (!key && !typed) {
      setHint("Add at least one detail to save.");
      return;
    }
    if (!target) {
      setHint(group ? "Pick which type this stock is for." : "Pick the product this stock is for.");
      return;
    }

    const units = numberOrNull(isMaker ? batchQty : qty, true);
    const cost = numberOrNull(isMaker ? batchCost : total);
    if (units === undefined || cost === undefined || (units !== null && units < 1)) {
      setHint("Use numbers only (whole numbers for how many, no minus sign).");
      return;
    }

    setBusy(true);
    try {
      await commitRestock({
        sku_id: target.sku_id,
        qty: units,
        total_cost: cost,
        ...(isMaker && cost !== null && units !== null ? { batch_cost: cost, batch_qty: units } : {}),
      });
      onSaved?.();
      onClose();
    } catch (err) {
      setHint(describeDbError(err, "Could not add the stock. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  const label = (g: ProductGroup) =>
    g.hasTypes ? `${g.name} · ${g.items.length} types` : isCounted(g.items[0]) ? `${g.name} · ${g.totalLeft} left` : `${g.name} · Stock not counted`;

  return (
    <Sheet title="Add new stock" onClose={onClose} z={z}>
      {productHint ? (
        <p className="mb-3 rounded-xl bg-[#FEF0C7] px-3 py-2 text-[14px] font-semibold text-[#7A4300]">
          We could not match &ldquo;{productHint}&rdquo;. Please pick the product.
        </p>
      ) : null}
      <form onSubmit={onSubmit} className="flex flex-col gap-3" noValidate>
        <label className="label">
          Product
          <select
            value={key}
            onChange={(e) => {
              setKey(e.target.value);
              setTypeId("");
              setHint(null);
            }}
            className="field mt-1"
          >
            <option value="">Choose a product</option>
            {groups.map((g) => (
              <option key={g.key} value={g.key}>
                {label(g)}
              </option>
            ))}
          </select>
        </label>
        {group?.hasTypes ? (
          <div>
            <p className="label">Which type?</p>
            <div className="mt-1 flex flex-wrap gap-2" role="group" aria-label="Pick a type">
              {group.items.map((s) => {
                const on = s.sku_id === typeId;
                return (
                  <button
                    key={s.sku_id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setTypeId(on ? "" : s.sku_id)}
                    className={`rounded-full border px-3.5 py-2 text-[14px] font-bold ${
                      on ? "border-[#0B4D35] bg-[#0B4D35] text-white" : "border-[#D5DFD9] bg-white text-[#2F3D35]"
                    }`}
                  >
                    {typeLabelOf(s) || "Type"}
                    {isCounted(s) ? ` · ${s.stock_qty} left` : ""}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
        {isMaker ? (
          <>
            <label className="label">
              What the batch cost you (₦)
              <input
                inputMode="decimal"
                value={batchCost}
                onChange={(e) => setBatchCost(e.target.value)}
                className="field mt-1"
                placeholder="Total spent on this batch"
                autoComplete="off"
              />
            </label>
            <label className="label">
              Items in this batch
              <input
                inputMode="numeric"
                value={batchQty}
                onChange={(e) => setBatchQty(e.target.value)}
                className="field mt-1"
                placeholder="How many this batch makes"
                autoComplete="off"
              />
            </label>
          </>
        ) : (
          <>
            <label className="label">
              How many came in?
              <input
                inputMode="numeric"
                value={qty}
                onChange={(e) => setQty(e.target.value)}
                className="field mt-1"
                autoComplete="off"
              />
            </label>
            <label className="label">
              Total you paid (₦)
              <input
                inputMode="decimal"
                value={total}
                onChange={(e) => setTotal(e.target.value)}
                className="field mt-1"
                placeholder="Leave blank if you are not sure"
                autoComplete="off"
              />
            </label>
          </>
        )}
        {target && !isCounted(target) ? (
          <p className="hint">This product is not being counted yet. The number that came in becomes your starting count.</p>
        ) : null}
        {hint ? <Hint>{hint}</Hint> : null}
        <button type="submit" disabled={busy} className="btn btn-primary mt-1 min-h-[54px]">
          {busy ? "Saving…" : "Save new stock"}
        </button>
      </form>
    </Sheet>
  );
}
