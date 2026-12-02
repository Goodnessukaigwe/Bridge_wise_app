"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { AlertTriangle, X } from "lucide-react";
import { useId, useState } from "react";
import { db } from "@/lib/db/dexie";
import { stockColorForSku } from "@/lib/db/transactions";

/**
 * Known limit of offline sync: if two phones sell the same product before
 * they sync, one change to the count can be lost. Sync flags those products
 * (and any count below zero) instead of hiding or clamping it, and the vendor
 * sets the right number here.
 */
function useChecks() {
  return (
    useLiveQuery(async () => {
      if (typeof indexedDB === "undefined") return [];
      const checks = await db.stock_checks.toArray();
      const skus = await db.inventory.bulkGet(checks.map((c) => c.sku_id));
      return checks.map((c, i) => ({ ...c, sku: skus[i] }));
    }, []) ?? []
  );
}

export function StockCheckBanner() {
  const checks = useChecks();
  const [open, setOpen] = useState(false);
  if (checks.length === 0) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="mx-4 mt-3 flex items-center gap-3 rounded-2xl bg-[#FEF0C7] px-4 py-3 text-left text-[#7A4300]"
      >
        <AlertTriangle className="size-5 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 text-[14px]">
          <span className="block font-bold">Please check these products</span>
          {checks.length} product{checks.length === 1 ? "" : "s"} may have the wrong count. Tap to check.
        </span>
      </button>
      {open ? <StockCheckSheet onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function StockCheckSheet({ onClose }: { onClose: () => void }) {
  const titleId = useId();
  const checks = useChecks();
  const [counts, setCounts] = useState<Record<string, string>>({});

  async function save(skuId: string) {
    const qty = Number(counts[skuId]);
    if (!Number.isInteger(qty) || qty < 0) return;
    const sku = await db.inventory.get(skuId);
    if (sku) {
      await db.inventory.update(skuId, {
        stock_qty: qty,
        status_color: stockColorForSku({ stock_qty: qty, low_stock_threshold: sku.low_stock_threshold, last_restock_qty: sku.last_restock_qty }),
      });
    }
    await db.stock_checks.delete(skuId);
  }

  return (
    <div className="fixed inset-0 z-[55] flex justify-center">
      <div className="sheet-backdrop relative flex h-full w-full max-w-md items-end">
        <button type="button" className="absolute inset-0" aria-label="Close" onClick={onClose} />
        <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="sheet-panel relative max-h-[90%] w-full overflow-y-auto px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-3">
          <div className="sheet-grab" />
          <div className="mb-1 flex items-center justify-between">
            <h2 id={titleId} className="text-[20px] font-extrabold tracking-tight text-[#0F1A14]">
              Please check these products
            </h2>
            <button type="button" onClick={onClose} aria-label="Close" className="icon-btn bg-[#EEF3F0] text-[#2F3D35]">
              <X className="size-5" aria-hidden />
            </button>
          </div>
          <p className="mb-4 text-[15px] text-[#5D6B63]">
            These were changed on more than one phone before they synced, so the count might be wrong. Count what you have and
            type the right number.
          </p>
          {checks.length === 0 ? <p className="text-[15px] font-bold text-[#065F46]">All checked. Thank you.</p> : null}
          <div className="flex flex-col gap-3">
            {checks.map((c) => (
              <div key={c.sku_id} className="card px-4 py-3">
                <p className="font-bold text-[#0F1A14]">{c.sku?.display_name ?? c.sku_id}</p>
                <p className="text-[14px] text-[#5D6B63]">
                  OnRecord shows <span className={`font-bold ${(c.sku?.stock_qty ?? 0) < 0 ? "text-red-700" : ""}`}>{c.sku && typeof c.sku.stock_qty === "number" ? c.sku.stock_qty : "?"}</span>
                  {c.reason === "negative" ? ", which is below zero." : "."}
                </p>
                <div className="mt-2 flex gap-2">
                  <input
                    inputMode="numeric"
                    aria-label="Right count"
                    placeholder="Right count"
                    value={counts[c.sku_id] ?? ""}
                    onChange={(e) => setCounts({ ...counts, [c.sku_id]: e.target.value.replace(/\D/g, "") })}
                    className="field w-0 flex-1"
                  />
                  <button type="button" className="btn btn-primary" disabled={!counts[c.sku_id]} onClick={() => void save(c.sku_id)}>
                    Save
                  </button>
                </div>
                {c.sku && typeof c.sku.stock_qty === "number" && c.sku.stock_qty >= 0 ? (
                  <button type="button" className="mt-1 min-h-11 text-[14px] font-bold text-[#2F3D35] underline" onClick={() => void db.stock_checks.delete(c.sku_id)}>
                    The count is right
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
