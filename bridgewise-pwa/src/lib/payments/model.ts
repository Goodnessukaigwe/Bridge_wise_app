import { orderAmount } from "@/lib/stock/model";
import type { LedgerEntry, Order, Payment } from "@/types/bridgewise";

/**
 * Payments, worked out. Nothing here is stored on the order: the four order
 * states stay as they are, and "paid / part paid / not paid" is derived.
 */

export type PayStatus = "unpaid" | "part_paid" | "paid";

/** Less than this left to pay counts as paid (amounts are whole naira, but part returns can leave kobo). */
const SETTLED_BELOW = 1;

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Payments that count: not undone. Refunds (negative) count too. */
export function livePayments(payments: Payment[]): Payment[] {
  return payments.filter((p) => !p.voided_at);
}

/** Money received so far for one order: payments minus refunds, undone ones left out. */
export function paidOf(payments: Payment[]): number {
  return round2(livePayments(payments).reduce((n, p) => n + p.amount, 0));
}

export type OrderMoney = {
  /** What the customer owes for the sale after any returns. `null` when the price is not set yet. */
  total: number | null;
  /** The part of the total that is the vendor's own money back (cost). */
  capital: number;
  /** The part of the total that is profit. */
  profit: number;
};

/**
 * The order's money. Once a sale is confirmed it comes from the ledger rows the sale
 * and any returns wrote (the amount that was booked, less what went back). Before that
 * it is the order's own amount. Capital and profit are only known for a confirmed sale.
 */
export function orderMoney(order: Order, ledgerForOrder: LedgerEntry[]): OrderMoney {
  const sale = ledgerForOrder.find((e) => e.entry_type === "SALE");
  if (!sale) {
    const total = orderAmount(order);
    return { total, capital: 0, profit: 0 };
  }
  let gross = sale.gross_amount;
  let capital = sale.capital_portion;
  for (const e of ledgerForOrder) {
    if (e.entry_type !== "RETURN") continue;
    gross -= e.gross_amount;
    capital -= e.capital_portion;
  }
  gross = Math.max(0, round2(gross));
  capital = Math.max(0, Math.min(gross, round2(capital)));
  return { total: gross, capital, profit: round2(gross - capital) };
}

export type PayState = {
  paid: number;
  total: number | null;
  /** What is still owed. 0 when the total is not known or when overpaid. */
  balance: number;
  status: PayStatus;
};

export function payState(total: number | null, paid: number): PayState {
  if (total === null) return { paid, total, balance: 0, status: paid > 0 ? "part_paid" : "unpaid" };
  const balance = Math.max(0, round2(total - paid));
  const status: PayStatus = paid <= 0 ? "unpaid" : balance < SETTLED_BELOW ? "paid" : "part_paid";
  return { paid, total, balance: balance < SETTLED_BELOW ? 0 : balance, status };
}

/** The same, from the order, its ledger rows and its payments. */
export function orderPayState(order: Order, ledgerForOrder: LedgerEntry[], payments: Payment[]): PayState {
  return payState(orderMoney(order, ledgerForOrder).total, paidOf(payments));
}

export type Received = { capital: number; profit: number };

/**
 * Capital first, then profit: so the vendor never spends profit they have not been paid.
 *   capital_received = min(paid, capital_total)
 *   profit_received  = min(max(paid - capital_total, 0), profit_total)
 */
export function allocateReceived(paid: number, capitalTotal: number, profitTotal: number): Received {
  const p = Math.max(0, paid);
  const capital = Math.min(p, capitalTotal);
  const profit = Math.min(Math.max(p - capitalTotal, 0), profitTotal);
  return { capital: round2(capital), profit: round2(profit) };
}

/** How the received money for an order moves when `paid` changes (or its totals do). */
export function receivedDelta(
  before: { paid: number; capital: number; profit: number },
  after: { paid: number; capital: number; profit: number },
): Received {
  const a = allocateReceived(before.paid, before.capital, before.profit);
  const b = allocateReceived(after.paid, after.capital, after.profit);
  return { capital: round2(b.capital - a.capital), profit: round2(b.profit - a.profit) };
}

export type AmountCheck = { ok: true; amount: number } | { ok: false; reason: "not_whole" | "too_small" | "over_balance" | "no_total"; balance?: number };

/** A payment must be a whole number above 0 and not more than what is still owed. No rounding to fit. */
export function checkPaymentAmount(raw: number, total: number | null, paid: number): AmountCheck {
  if (!Number.isFinite(raw) || !Number.isInteger(raw)) return { ok: false, reason: "not_whole" };
  if (raw <= 0) return { ok: false, reason: "too_small" };
  if (total === null) return { ok: false, reason: "no_total" };
  const balance = Math.max(0, round2(total - paid));
  if (raw > balance) return { ok: false, reason: "over_balance", balance };
  return { ok: true, amount: raw };
}

/** Whole naira the "Pay balance" button fills in. */
export function payBalanceAmount(state: PayState): number {
  return Math.floor(state.balance);
}

