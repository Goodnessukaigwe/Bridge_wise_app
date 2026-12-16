"use client";

import { useEffect, useState } from "react";
import { Sheet } from "@/components/ui/Sheet";
import { addPayment, nextPaymentId } from "@/lib/db/payments";
import { todayDateKey } from "@/lib/db/dexie";
import { payBalanceAmount, type PayState } from "@/lib/payments/model";
import { naira } from "@/lib/stock/model";
import type { PaymentMethod, PaymentSource } from "@/types/bridgewise";

const METHODS: { id: PaymentMethod; label: string }[] = [
  { id: "cash", label: "Cash" },
  { id: "transfer", label: "Transfer" },
  { id: "other", label: "Other" },
];

/** Plain words for every way a payment can be refused. Never a silent change to the amount. */
export function paymentProblem(reason: string, balance?: number): string {
  switch (reason) {
    case "over_balance":
      return `That is more than the balance of ${naira(balance ?? 0)}`;
    case "not_whole":
      return "Use a whole number, like 4000.";
    case "too_small":
      return "Type an amount above 0.";
    case "no_total":
      return "Add the amount for this order first.";
    case "bad_date":
      return "Pick a date.";
    case "not_open":
      return "This order is closed, so it cannot take a payment.";
    default:
      return "We could not save that payment. Please try again.";
  }
}

/**
 * Add a payment. Opens with the amount empty (or filled in by a matched bank alert, which the
 * vendor still has to save). Nothing is saved until 'Save payment' is tapped.
 */
export function AddPaymentSheet({
  orderId,
  customer,
  state,
  initialAmount,
  source = "manual",
  onClose,
  onSaved,
}: {
  orderId: string;
  customer: string;
  state: PayState;
  initialAmount?: number;
  source?: PaymentSource;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const [amount, setAmount] = useState(initialAmount && initialAmount > 0 ? String(Math.round(initialAmount)) : "");
  const [method, setMethod] = useState<PaymentMethod>("cash");
  const [note, setNote] = useState("");
  const [date, setDate] = useState(todayDateKey());
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One id for this sheet, so a double tap saves one payment.
  const [payId, setPayId] = useState<string | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void nextPaymentId(date).then((id) => live && setPayId(id));
    return () => {
      live = false;
    };
  }, [date]);

  const full = payBalanceAmount(state);

  async function save() {
    if (busy) return;
    const n = Number(amount.replace(/[, ]/g, ""));
    if (!amount.trim() || !Number.isFinite(n)) {
      setProblem("Type how much was paid.");
      return;
    }
    setBusy(true);
    try {
      const r = await addPayment({ order_id: orderId, amount: n, method, note, paid_at: date, id: payId, source });
      if (!r.ok) {
        setProblem(paymentProblem(r.reason, r.balance));
        return;
      }
      onSaved?.();
      onClose();
    } catch {
      setProblem("We could not save that payment. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title="Add payment" onClose={onClose} z={65}>
      <div className="flex flex-col gap-3">
        <p className="text-[14.5px] text-[#556259]">
          {customer} · Balance <b className="amount text-[#0F1A14]">{naira(state.balance)}</b>
        </p>
        <div>
          <label className="label" htmlFor="pay-amount">
            Amount paid (₦)
          </label>
          <div className="mt-1 flex gap-2">
            <input
              id="pay-amount"
              inputMode="numeric"
              pattern="[0-9]*"
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value.replace(/[^0-9]/g, ""));
                setProblem(null);
              }}
              placeholder="0"
              className="field amount min-w-0 flex-1 text-[20px] font-extrabold"
              autoComplete="off"
            />
            <button
              type="button"
              disabled={full <= 0}
              onClick={() => {
                setAmount(String(full));
                setProblem(null);
              }}
              className="btn btn-secondary shrink-0"
            >
              Pay balance
            </button>
          </div>
        </div>
        <div role="group" aria-label="How did they pay?" className="flex gap-2">
          {METHODS.map((m) => (
            <button
              key={m.id}
              type="button"
              aria-pressed={method === m.id}
              onClick={() => setMethod(m.id)}
              className={`min-h-11 flex-1 rounded-full text-[14.5px] font-extrabold ${method === m.id ? "bg-[#0B4D35] text-white" : "bg-[#EEF3F0] text-[#2F3D35]"}`}
            >
              {m.label}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="label" htmlFor="pay-date">
              Date
            </label>
            <input id="pay-date" type="date" value={date} max={todayDateKey()} onChange={(e) => setDate(e.target.value)} className="field mt-1" />
          </div>
          <div>
            <label className="label" htmlFor="pay-note">
              Note (optional)
            </label>
            <input id="pay-note" value={note} maxLength={120} onChange={(e) => setNote(e.target.value)} className="field mt-1" placeholder="e.g. First part" />
          </div>
        </div>
        {problem ? (
          <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-[14px] font-semibold text-red-800">
            {problem}
          </p>
        ) : null}
        <button type="button" disabled={busy} onClick={() => void save()} className="btn btn-success min-h-[54px]">
          Save payment
        </button>
      </div>
    </Sheet>
  );
}
