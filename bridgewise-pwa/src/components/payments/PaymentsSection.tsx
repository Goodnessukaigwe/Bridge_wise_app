"use client";

import { useState } from "react";
import { AddPaymentSheet, paymentProblem } from "@/components/payments/AddPaymentSheet";
import { PayBadge } from "@/components/payments/PayBadge";
import { undoPayment } from "@/lib/db/payments";
import type { PayState } from "@/lib/payments/model";
import { naira } from "@/lib/stock/model";
import type { Payment } from "@/types/bridgewise";

const METHOD_WORD = { cash: "Cash", transfer: "Transfer", other: "Other" } as const;

function dayText(dateKey: string): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  if (!y || !m || !d) return dateKey;
  return new Date(y, m - 1, d).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

/**
 * 'Paid ₦4,000 of ₦10,000', a bar, the balance, the payments so far (each one can be undone)
 * and the Add payment button. It reads and writes this phone only, so it works offline.
 */
export function PaymentsSection({
  orderId,
  customer,
  state,
  payments,
  canPay,
  initialAmount,
  openAdd,
}: {
  orderId: string;
  customer: string;
  state: PayState;
  payments: Payment[];
  /** False once the order is cancelled, expired or returned. */
  canPay: boolean;
  initialAmount?: number;
  openAdd?: boolean;
}) {
  const [adding, setAdding] = useState(!!openAdd);
  const [problem, setProblem] = useState<string | null>(null);
  const total = state.total;
  const pct = total && total > 0 ? Math.max(0, Math.min(100, Math.round((state.paid / total) * 100))) : 0;

  async function undo(p: Payment) {
    setProblem(null);
    const r = await undoPayment(p.id);
    if (!r.ok) {
      setProblem(
        r.reason === "already_given_back"
          ? "This money was already given back, so it cannot be undone."
          : r.reason === "is_refund"
            ? "A refund cannot be undone."
            : paymentProblem("not_open"),
      );
    }
  }

  return (
    <section className="mt-3 rounded-2xl bg-[#F3F6F4] px-3 py-3" aria-label="Payments">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[15px] font-extrabold text-[#0F1A14]">Payments</h3>
        <PayBadge state={state} />
      </div>
      {total !== null ? (
        <>
          <p className="amount mt-1 text-[15px] font-bold text-[#0F1A14]">
            Paid {naira(state.paid)} of {naira(total)}
          </p>
          <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-[#DDE6E1]" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="How much is paid">
            <div className="h-full rounded-full bg-[#11674A]" style={{ width: `${pct}%` }} />
          </div>
          <p className="amount mt-1 text-[14px] font-semibold text-[#556259]">Balance {naira(state.balance)}</p>
        </>
      ) : (
        <p className="mt-1 text-[14px] text-[#556259]">Add the amount for this order to take a payment.</p>
      )}

      {payments.length > 0 ? (
        <ul className="mt-2 divide-y divide-[#E1E9E4]">
          {payments.map((p) => {
            const undone = !!p.voided_at;
            return (
              <li key={p.id} className="flex items-center gap-2 py-2">
                <div className="min-w-0 flex-1">
                  <p className={`amount text-[14.5px] font-bold ${undone ? "text-[#93A098] line-through" : p.amount < 0 ? "text-[#B93A3A]" : "text-[#0F1A14]"}`}>
                    {p.amount < 0 ? `Refund ${naira(-p.amount)}` : naira(p.amount)}
                  </p>
                  <p className="truncate text-[12.5px] text-[#556259]">
                    {dayText(p.paid_at)} · {METHOD_WORD[p.method]}
                    {p.note ? ` · ${p.note}` : ""}
                    {undone ? " · Undone" : ""}
                  </p>
                </div>
                {!undone && p.amount > 0 && canPay ? (
                  <button type="button" onClick={() => void undo(p)} className="min-h-11 px-2 text-[13.5px] font-bold text-[#B93A3A] underline underline-offset-2">
                    Undo
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {problem ? (
        <p role="alert" className="mt-2 rounded-xl bg-red-50 px-3 py-2 text-[13.5px] font-semibold text-red-800">
          {problem}
        </p>
      ) : null}

      {canPay && total !== null && state.balance > 0 ? (
        <button type="button" onClick={() => setAdding(true)} className="btn btn-primary mt-2 w-full !min-h-12">
          Add payment
        </button>
      ) : null}
      {adding ? <AddPaymentSheet orderId={orderId} customer={customer} state={state} initialAmount={initialAmount} onClose={() => setAdding(false)} /> : null}
    </section>
  );
}
