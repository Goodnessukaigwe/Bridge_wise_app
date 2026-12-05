"use client";

import { Minus, Plus } from "lucide-react";
import { useState } from "react";
import { Sheet } from "@/components/ui/Sheet";
import { returnableQty } from "@/lib/orders/lines";
import { isMoney, naira, safeQty } from "@/lib/stock/model";
import type { Order } from "@/types/bridgewise";

/**
 * 'Customer returned this': give back the whole order, or choose which items
 * and how many. Stock for returned items goes back and their money is
 * reversed. Nothing here deletes the order.
 */
export function ReturnSheet({ order, busy, onClose, onReturn }: { order: Order; busy: boolean; onClose: () => void; onReturn: (lines?: Array<{ index: number; quantity: number }>) => void }) {
  const single = order.items.length <= 1;
  const [mode, setMode] = useState<"all" | "some">("all");
  const [take, setTake] = useState<number[]>(() => order.items.map(() => 0));
  const chosen = take.reduce((n, q) => n + q, 0);
  const step = "flex size-11 shrink-0 items-center justify-center rounded-full border border-[#C9D6CF] bg-white text-[#0B4D35] disabled:opacity-40";

  return (
    <Sheet title="Customer returned this" onClose={onClose} z={65}>
      <div className="flex flex-col gap-3">
        {!single ? (
          <div role="group" aria-label="What came back" className="flex gap-1 rounded-2xl bg-[#E7EEEA] p-1">
            {(["all", "some"] as const).map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={mode === m}
                onClick={() => setMode(m)}
                className={`min-h-11 flex-1 rounded-xl text-[14px] font-extrabold ${mode === m ? "bg-white text-[#0B4D35] shadow-sm" : "text-[#556259]"}`}
              >
                {m === "all" ? "The whole order" : "Choose items"}
              </button>
            ))}
          </div>
        ) : null}

        {mode === "some" && !single ? (
          <ul className="divide-y divide-[#EEF3F0] rounded-2xl border border-[#E3EAE6] px-3">
            {order.items.map((l, i) => {
              const max = returnableQty(l);
              return (
                <li key={l.line_id ?? i} className="flex items-center gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-[15px] font-bold text-[#0F1A14]">{l.product_name}</p>
                    <p className="text-[12.5px] text-[#556259]">
                      Sold {safeQty(l.quantity)}
                      {(l.returned_qty ?? 0) > 0 ? `, ${l.returned_qty} already back` : ""}
                      {isMoney(l.unit_selling_price) ? ` · ${naira(l.unit_selling_price)} each` : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-1" role="group" aria-label={`How many ${l.product_name} came back`}>
                    <button type="button" className={step} disabled={take[i] <= 0} onClick={() => setTake((t) => t.map((q, k) => (k === i ? q - 1 : q)))} aria-label="One less">
                      <Minus className="size-5" aria-hidden />
                    </button>
                    <span className="w-8 text-center text-[16px] font-extrabold tabular-nums" aria-live="polite">
                      {take[i]}
                    </span>
                    <button type="button" className={step} disabled={take[i] >= max} onClick={() => setTake((t) => t.map((q, k) => (k === i ? q + 1 : q)))} aria-label="One more">
                      <Plus className="size-5" aria-hidden />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-[14.5px] text-[#2F3D35]">Everything on this order goes back to your stock and comes off your money.</p>
        )}

        <button
          type="button"
          disabled={busy || (mode === "some" && chosen === 0)}
          onClick={() => {
            if (mode === "all" || single) onReturn();
            else onReturn(take.flatMap((q, index) => (q > 0 ? [{ index, quantity: q }] : [])));
          }}
          className="btn btn-primary min-h-[54px]"
        >
          {mode === "some" && !single ? `Return ${chosen} item${chosen === 1 ? "" : "s"}` : "Return the whole order"}
        </button>
        <p className="text-[12.5px] text-[#556259]">The order stays in your list. Nothing is deleted.</p>
      </div>
    </Sheet>
  );
}
