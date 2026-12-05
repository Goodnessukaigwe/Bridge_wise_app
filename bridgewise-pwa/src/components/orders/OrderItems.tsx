"use client";

import { useRef, useState } from "react";
import { LinesEditor, type LinesEditorHandle } from "@/components/orders/LinesEditor";
import { updatePendingOrder } from "@/lib/db/transactions";
import { basketFromOrder, keptQty, lineTotal, type BasketLine } from "@/lib/orders/lines";
import { isMoney, naira, orderAmount, safeQty } from "@/lib/stock/model";
import type { Order, Sku } from "@/types/bridgewise";

/**
 * Every line of an order with quantity, price and line total, then the order
 * total. A pending order can be edited (add, change, remove lines); a sold
 * order is only shown, as before.
 */
export function OrderItems({ order, skus, editable }: { order: Order; skus: Sku[]; editable: boolean }) {
  const [editing, setEditing] = useState(false);
  const [lines, setLines] = useState<BasketLine[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const ref = useRef<LinesEditorHandle>(null);
  const total = orderAmount(order);

  async function save() {
    if (busy) return;
    const all = ref.current?.commitDraft() ?? lines;
    setBusy(true);
    setNote(null);
    try {
      await updatePendingOrder({
        order_id: order.order_id,
        items: all.map((l) => ({
          line_id: l.line_id,
          product_id: l.product_id,
          product_name: l.product_name,
          quantity: l.quantity,
          unit_price: l.unit_price,
          ...(l.unmatched ? { unmatched: true } : {}),
        })),
      });
      setEditing(false);
    } catch (e) {
      setNote(e instanceof Error ? e.message : "Could not save the items. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  if (editing) {
    return (
      <section aria-label="Edit items" className="mb-3 rounded-2xl border border-[#E3EAE6] p-3">
        <LinesEditor ref={ref} skus={skus} lines={lines} onChange={setLines} idPrefix="edit-order" />
        {note ? (
          <p className="mt-2 rounded-xl bg-[#FEF6DC] px-3 py-2 text-[14px] font-semibold text-[#7A4300]" role="status">
            {note}
          </p>
        ) : null}
        <div className="mt-3 flex gap-2">
          <button type="button" disabled={busy} onClick={() => void save()} className="btn btn-primary min-h-12 flex-1">
            {busy ? "Saving…" : "Save items"}
          </button>
          <button type="button" disabled={busy} onClick={() => setEditing(false)} className="btn btn-quiet min-h-12">
            Cancel
          </button>
        </div>
      </section>
    );
  }

  return (
    <section aria-label="Items" className="mb-3 rounded-2xl border border-[#E3EAE6] px-4">
      {order.items.length === 0 ? (
        <p className="py-3 text-[14px] font-medium text-[#93A098]">No items yet</p>
      ) : (
        <ul className="divide-y divide-dashed divide-[#E3EAE6]">
          {order.items.map((l, i) => {
            const t = lineTotal(l);
            const back = l.returned_qty ?? 0;
            return (
              <li key={l.line_id ?? i} className="flex items-start justify-between gap-3 py-2.5 text-[14px]">
                <div className="min-w-0">
                  <p className="break-words font-bold text-[#0F1A14]">{l.product_name}</p>
                  <p className="text-[12.5px] text-[#556259]">
                    {safeQty(l.quantity)} x {isMoney(l.unit_selling_price) ? naira(l.unit_selling_price) : "Price not set"}
                  </p>
                  {l.unmatched ? <span className="pill pill-amber mt-0.5 inline-block">Not matched</span> : null}
                  {back > 0 ? (
                    <p className="text-[12.5px] font-bold text-[#7A4300]">
                      {back} back{keptQty(l) === 0 ? " (all returned)" : ""}
                    </p>
                  ) : null}
                </div>
                <p className="amount shrink-0 font-extrabold text-[#0F1A14]">{t !== null ? naira(t) : "–"}</p>
              </li>
            );
          })}
        </ul>
      )}
      <p className="flex items-center justify-between border-t border-[#E3EAE6] py-2.5 text-[15px] font-extrabold">
        <span>Total</span>
        <span className="amount">{total !== null ? naira(total) : "Price not set"}</span>
      </p>
      {editable ? (
        <button
          type="button"
          onClick={() => {
            setLines(basketFromOrder(order));
            setEditing(true);
          }}
          className="mb-3 min-h-11 text-[14px] font-extrabold text-[#11674A]"
        >
          {order.items.length === 0 ? "Add items" : "Edit items"}
        </button>
      ) : null}
    </section>
  );
}
