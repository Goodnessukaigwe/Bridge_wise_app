"use client";

import { useState, type FormEvent } from "react";
import { Hint, Sheet } from "@/components/ui/Sheet";
import { describeDbError } from "@/lib/db/retry";
import { commitExpense } from "@/lib/db/transactions";
import { parseOptionalNumber } from "@/lib/stock/model";

/** A small 'Add expense' form. Both boxes are optional; at least one detail is needed to save. */
export function ExpenseSheet({
  onClose,
  onSaved,
  initialWhat = "",
  initialAmount,
  z,
}: {
  onClose: () => void;
  onSaved?: () => void;
  initialWhat?: string;
  initialAmount?: number | null;
  z?: number;
}) {
  const [what, setWhat] = useState(initialWhat);
  const [amount, setAmount] = useState(initialAmount ? String(initialAmount) : "");
  const [hint, setHint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setHint(null);
    if (!what.trim() && !amount.trim()) {
      setHint("Add at least one detail to save.");
      return;
    }
    const n = parseOptionalNumber(amount);
    if (!n.blank && !n.ok) {
      setHint("Use numbers only for the amount, with no minus sign.");
      return;
    }
    setBusy(true);
    try {
      await commitExpense({ amount: n.blank ? 0 : n.ok ? n.value : 0, category: what.trim().slice(0, 60) });
      onSaved?.();
      onClose();
    } catch (err) {
      setHint(describeDbError(err, "Could not save the expense. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title="Add expense" onClose={onClose} z={z}>
      <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
        <p className="text-[14px] text-[#556259]">Money you spent that is not stock, like fuel, transport or data. It comes off your profit.</p>
        <label className="label">
          What was it for?
          <input value={what} onChange={(e) => setWhat(e.target.value)} className="field mt-1" placeholder="Fuel" autoComplete="off" maxLength={60} />
        </label>
        <label className="label">
          Amount (₦)
          <input value={amount} onChange={(e) => setAmount(e.target.value)} className="field mt-1" inputMode="decimal" placeholder="5,000" autoComplete="off" />
        </label>
        {hint ? <Hint>{hint}</Hint> : null}
        <button type="submit" disabled={busy} className="btn btn-primary min-h-[54px]">
          {busy ? "Saving…" : "Save expense"}
        </button>
      </form>
    </Sheet>
  );
}
