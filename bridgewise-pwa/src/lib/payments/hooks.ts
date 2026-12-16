"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { useMemo } from "react";
import { db } from "@/lib/db/dexie";
import { useAllLedger, useOrders } from "@/lib/db/hooks";
import { orderPayState, paidOf, round2, type PayState } from "@/lib/payments/model";
import type { LedgerEntry, Order, Payment } from "@/types/bridgewise";

const canUseIdb = typeof indexedDB !== "undefined";

/** Every payment on this phone, including undone ones (they are shown struck through). */
export function usePayments() {
  return useLiveQuery(() => (canUseIdb ? db.payments.toArray() : []), []);
}

export function paymentsOf(all: Payment[] | undefined, orderId: string): Payment[] {
  return (all ?? []).filter((p) => p.order_id === orderId).sort((a, b) => a.created_at - b.created_at);
}

export type PayBook = {
  ready: boolean;
  payments: Payment[];
  /** Paid, balance and status for each order that can be paid. */
  stateOf(order: Order): PayState;
  /** What every customer's open sales still owe, by order. */
  owing: Array<{ order: Order; balance: number }>;
  /** Total still owed across sold orders. */
  owed: number;
};

/** Everything the screens need to show who has paid what. Works offline: it only reads this phone. */
export function usePayBook(): PayBook {
  const orders = useOrders();
  const ledger = useAllLedger();
  const payments = usePayments();
  return useMemo(() => {
    const ready = !!orders && !!ledger && !!payments;
    const byLedger = new Map<string, LedgerEntry[]>();
    for (const e of ledger ?? []) {
      if (!e.ref_order_id) continue;
      const list = byLedger.get(e.ref_order_id);
      if (list) list.push(e);
      else byLedger.set(e.ref_order_id, [e]);
    }
    const byPay = new Map<string, Payment[]>();
    for (const p of payments ?? []) {
      const list = byPay.get(p.order_id);
      if (list) list.push(p);
      else byPay.set(p.order_id, [p]);
    }
    const stateOf = (order: Order) => orderPayState(order, byLedger.get(order.order_id) ?? [], byPay.get(order.order_id) ?? []);
    const owing = (orders ?? [])
      .filter((o) => o.status === "CONFIRMED_SALE" && o.ledger_committed)
      .map((order) => ({ order, balance: stateOf(order).balance }))
      .filter((x) => x.balance > 0);
    return { ready, payments: payments ?? [], stateOf, owing, owed: round2(owing.reduce((n, x) => n + x.balance, 0)) };
  }, [orders, ledger, payments]);
}

/** Money received in a date range: payments minus refunds, undone ones left out. */
export function receivedBetween(payments: Payment[], from: string, to: string): number {
  return paidOf(payments.filter((p) => p.paid_at >= from && p.paid_at <= to));
}
