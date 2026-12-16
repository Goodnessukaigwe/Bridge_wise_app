"use client";

import { useState } from "react";
import { Sheet } from "@/components/ui/Sheet";
import { naira } from "@/lib/stock/model";

/**
 * 'Refund ₦X?' when an order that has been paid on is cancelled or returned. The amount can be
 * changed, down to 0 (the shop keeps the money), but never above what was paid. The answer is
 * written as a negative payment, so no money is left unaccounted for.
 */
export function RefundSheet({
  paid,
  suggested,
  title,
  confirmLabel,
  busy,
  onConfirm,
  onClose,
}: {
  paid: number;
  suggested: number;
  title: string;
  confirmLabel: string;
  busy?: boolean;
  onConfirm: (refund: number) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(String(Math.max(0, Math.floor(suggested))));
  const [problem, setProblem] = useState<string | null>(null);
  const n = text.trim() === "" ? NaN : Number(text);

  function go() {
    if (!Number.isInteger(n) || n < 0) {
      setProblem("Type a whole number, or 0 to give back nothing.");
      return;
    }
    if (n > paid) {
      setProblem(`That is more than the ${naira(paid)} that was paid.`);
      return;
    }
    onConfirm(n);
  }

  return (
    <Sheet title={title} onClose={onClose} z={75}>
      <div className="flex flex-col gap-3">
        <p className="text-[15px] text-[#0F1A14]">
          Refund <b className="amount">{naira(Number.isFinite(n) && n >= 0 ? n : 0)}</b>?
        </p>
        <p className="text-[13.5px] text-[#556259]">
          {naira(paid)} was paid on this order. You can change the amount. Type 0 if you are keeping the money.
        </p>
        <div>
          <label className="label" htmlFor="refund-amount">
            Amount to give back (₦)
          </label>
          <input
            id="refund-amount"
            inputMode="numeric"
            pattern="[0-9]*"
            value={text}
            onChange={(e) => {
              setText(e.target.value.replace(/[^0-9]/g, ""));
              setProblem(null);
            }}
            className="field amount mt-1 text-[20px] font-extrabold"
            autoComplete="off"
          />
        </div>
        {problem ? (
          <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-[14px] font-semibold text-red-800">
            {problem}
          </p>
        ) : null}
        <button type="button" disabled={busy} onClick={go} className="btn btn-danger min-h-[54px]">
          {confirmLabel}
        </button>
        <button type="button" onClick={onClose} className="btn btn-quiet">
          Go back
        </button>
      </div>
    </Sheet>
  );
}
