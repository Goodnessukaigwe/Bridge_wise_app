import { db, nextTxnId, todayDateKey } from "@/lib/db/dexie";
import { nextLedgerSeq, recalculateDailyPocketStatement } from "@/lib/db/ledgerCore";
import { retryOnAbort } from "@/lib/db/retry";
import {
  checkPaymentAmount,
  orderMoney,
  paidOf,
  receivedDelta,
  round2,
  type Received,
} from "@/lib/payments/model";
import type { LedgerEntry, Order, Payment, PaymentMethod, PaymentSource } from "@/types/bridgewise";

/** The tables every payment change touches, in one transaction. */
export const PAYMENT_TABLES = () => [db.orders, db.payments, db.ledger_entries, db.daily_statements];

/** `PAY_2026-11-12_001` */
export function paymentIdFor(dateKey: string, seq: number): string {
  return `PAY_${dateKey}_${String(seq).padStart(3, "0")}`;
}

export async function nextPaymentSeq(dateKey: string): Promise<number> {
  const rows = await db.payments.where("paid_at").equals(dateKey).toArray();
  let max = 0;
  for (const row of rows) {
    const parsed = Number(row.id.split("_").pop());
    if (Number.isFinite(parsed)) max = Math.max(max, parsed);
  }
  return max + 1;
}

/** The id a new payment on this day would get. The Add payment sheet takes one when it opens, so a double tap saves once. */
export async function nextPaymentId(dateKey: string = todayDateKey()): Promise<string> {
  return paymentIdFor(dateKey, await nextPaymentSeq(dateKey));
}

export type AddPaymentInput = {
  order_id: string;
  amount: number;
  method: PaymentMethod;
  note?: string;
  /** The day the money came in. Today by default. */
  paid_at?: string;
  /** Saving the same id twice saves once. */
  id?: string;
  source?: PaymentSource;
};

export type AddPaymentResult =
  | { ok: true; outcome: "saved" | "noop"; id: string }
  | {
      ok: false;
      reason: "missing_order" | "not_open" | "not_whole" | "too_small" | "over_balance" | "no_total" | "bad_date";
      balance?: number;
    };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Everything about one order's money that a payment change needs. Call inside a transaction. */
export async function loadOrderPay(orderId: string) {
  const order = await db.orders.get(orderId);
  if (!order) return null;
  const [ledger, payments] = await Promise.all([
    db.ledger_entries.where("ref_order_id").equals(orderId).toArray(),
    db.payments.where("order_id").equals(orderId).toArray(),
  ]);
  const money = orderMoney(order, ledger);
  return { order, ledger, payments, money, paid: paidOf(payments), committed: order.ledger_committed && order.status === "CONFIRMED_SALE" };
}

/**
 * Writes the PAYMENT ledger row for a change in what was received, then
 * rebuilds that day's statement. `moved` is the capital and profit that moved
 * (all zero for a deposit on an order that is not sold yet, or a refund before the sale).
 */
export async function writePaymentLedger(row: {
  order_id: string;
  date_key: string;
  amount: number;
  moved: Received;
  note?: string;
}): Promise<string> {
  const seq = await nextLedgerSeq(row.date_key, "PAYMENT");
  const entry: LedgerEntry = {
    txn_id: nextTxnId(row.date_key, "PAYMENT", seq),
    date_key: row.date_key,
    ref_order_id: row.order_id,
    entry_type: "PAYMENT",
    gross_amount: row.amount,
    capital_portion: row.moved.capital,
    net_profit_portion: row.moved.profit,
    ...(row.note ? { note: row.note } : {}),
    created_at: Date.now(),
  };
  await db.ledger_entries.add(entry);
  return entry.txn_id;
}

/** Inside a transaction. A payment, or with a negative amount a refund, and its one ledger row. */
export async function recordPaymentInTx(input: {
  order: Order;
  paidBefore: number;
  money: { total: number | null; capital: number; profit: number };
  committed: boolean;
  amount: number;
  method: PaymentMethod;
  note?: string;
  paid_at: string;
  id?: string;
  source: PaymentSource;
  /** Overrides the ledger portions (a return books its own). */
  moved?: Received;
  ledgerNote?: string;
}): Promise<string> {
  const seq = await nextPaymentSeq(input.paid_at);
  let id = input.id ?? paymentIdFor(input.paid_at, seq);
  if (await db.payments.get(id)) id = paymentIdFor(input.paid_at, seq);
  const payment: Payment = {
    id,
    order_id: input.order.order_id,
    amount: input.amount,
    method: input.method,
    paid_at: input.paid_at,
    ...(input.note?.trim() ? { note: input.note.trim().slice(0, 120) } : {}),
    created_at: Date.now(),
    voided_at: null,
    void_reason: null,
    source: input.source,
  };
  await db.payments.add(payment);
  const moved =
    input.moved ??
    (input.committed
      ? receivedDelta(
          { paid: input.paidBefore, capital: input.money.capital, profit: input.money.profit },
          { paid: round2(input.paidBefore + input.amount), capital: input.money.capital, profit: input.money.profit },
        )
      : { capital: 0, profit: 0 });
  await writePaymentLedger({
    order_id: input.order.order_id,
    date_key: input.paid_at,
    amount: input.amount,
    moved,
    note: input.ledgerNote ?? (input.committed ? undefined : "Deposit, not sold yet"),
  });
  await recalculateDailyPocketStatement(input.paid_at);
  return id;
}

/**
 * Records one payment against an order. Allowed on a pending order (a deposit:
 * nothing changes in stock or the Pocket Statement until Confirm Sale) and on a
 * sold order. The amount must be a whole number above 0 and not more than the
 * balance; it is refused with the balance, never changed to fit.
 * One transaction over payments, ledger and statements, safe to repeat by id.
 */
export async function addPayment(input: AddPaymentInput): Promise<AddPaymentResult> {
  const paidAt = input.paid_at ?? todayDateKey();
  if (!DATE_RE.test(paidAt) || Number.isNaN(Date.parse(`${paidAt}T00:00:00Z`))) return { ok: false, reason: "bad_date" };
  return retryOnAbort(() =>
    db.transaction("rw", PAYMENT_TABLES(), async (): Promise<AddPaymentResult> => {
      if (input.id) {
        const again = await db.payments.get(input.id);
        if (again && again.order_id === input.order_id) return { ok: true, outcome: "noop", id: again.id };
      }
      const state = await loadOrderPay(input.order_id);
      if (!state) return { ok: false, reason: "missing_order" };
      const open = state.order.status === "PENDING_INQUIRY" || (state.order.status === "CONFIRMED_SALE" && state.order.ledger_committed);
      if (!open) return { ok: false, reason: "not_open" };
      const check = checkPaymentAmount(input.amount, state.money.total, state.paid);
      if (!check.ok) return { ok: false, reason: check.reason, balance: check.balance };
      const id = await recordPaymentInTx({
        order: state.order,
        paidBefore: state.paid,
        money: state.money,
        committed: state.committed,
        amount: check.amount,
        method: input.method,
        note: input.note,
        paid_at: paidAt,
        id: input.id,
        source: input.source ?? "manual",
      });
      return { ok: true, outcome: "saved", id };
    }),
  );
}

export type UndoPaymentResult =
  | { ok: true; outcome: "undone" | "noop" }
  | { ok: false; reason: "missing_payment" | "not_open" | "is_refund" | "already_given_back" };

/**
 * Undo: the payment stays in the list, marked undone, and a reversing ledger row
 * is written. A refund cannot be undone, and a payment cannot be undone once
 * the money has been given back (it would leave a negative total).
 */
export async function undoPayment(paymentId: string, reason = "Undone by you", day: string = todayDateKey()): Promise<UndoPaymentResult> {
  return retryOnAbort(() =>
    db.transaction("rw", PAYMENT_TABLES(), async (): Promise<UndoPaymentResult> => {
      const payment = await db.payments.get(paymentId);
      if (!payment) return { ok: false, reason: "missing_payment" };
      if (payment.voided_at) return { ok: true, outcome: "noop" };
      if (payment.amount < 0) return { ok: false, reason: "is_refund" };
      const state = await loadOrderPay(payment.order_id);
      if (!state) return { ok: false, reason: "missing_payment" };
      const open = state.order.status === "PENDING_INQUIRY" || (state.order.status === "CONFIRMED_SALE" && state.order.ledger_committed);
      if (!open) return { ok: false, reason: "not_open" };
      const after = round2(state.paid - payment.amount);
      if (after < 0) return { ok: false, reason: "already_given_back" };
      await db.payments.update(paymentId, { voided_at: Date.now(), void_reason: reason.slice(0, 120) });
      const moved = state.committed
        ? receivedDelta(
            { paid: state.paid, capital: state.money.capital, profit: state.money.profit },
            { paid: after, capital: state.money.capital, profit: state.money.profit },
          )
        : { capital: 0, profit: 0 };
      await writePaymentLedger({
        order_id: payment.order_id,
        date_key: day,
        amount: -payment.amount,
        moved,
        note: `Undone: ${payment.id}`,
      });
      await recalculateDailyPocketStatement(day);
      return { ok: true, outcome: "undone" };
    }),
  );
}

/**
 * Gives money back inside an open transaction (a cancel or a return). `refund`
 * is the amount the vendor chose: 0 records no payment. The ledger row carries
 * `moved` (what the pocket gives back) so no money is left unaccounted for.
 */
export async function refundInTx(args: {
  order: Order;
  paid: number;
  refund: number;
  day: string;
  moved: Received;
  note: string;
}): Promise<void> {
  if (args.refund > 0) {
    await recordPaymentInTx({
      order: args.order,
      paidBefore: args.paid,
      money: { total: null, capital: 0, profit: 0 },
      committed: false,
      amount: -args.refund,
      method: "other",
      note: args.note,
      paid_at: args.day,
      source: "manual",
      moved: args.moved,
      ledgerNote: args.note,
    });
  } else if (args.moved.capital !== 0 || args.moved.profit !== 0) {
    await writePaymentLedger({ order_id: args.order.order_id, date_key: args.day, amount: 0, moved: args.moved, note: args.note });
    await recalculateDailyPocketStatement(args.day);
  }
}

/** A refund the vendor typed: a whole number from 0 up to what has been paid. */
export function checkRefund(refund: number | undefined, paid: number): { ok: true; amount: number } | { ok: false } {
  const amount = refund === undefined ? Math.max(0, Math.floor(paid)) : refund;
  if (!Number.isInteger(amount) || amount < 0 || amount > paid) return { ok: false };
  return { ok: true, amount };
}

