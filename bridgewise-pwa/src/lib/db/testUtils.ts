import { db } from "@/lib/db/dexie";
import { addPayment } from "@/lib/db/payments";
import { commitConfirmedOrder, processReturn } from "@/lib/db/transactions";
import { loadOrderPay } from "@/lib/db/payments";

/**
 * Tests use orders dated in the past. These book the sale or return on the
 * order's own date so their expected dates stay fixed. The app itself books
 * them on the day the money moves (today).
 *
 * `confirmOnOrderDay` is a sale that was paid in full on the day, which is what
 * every sale meant before payments could be part-paid. Use `confirmUnpaidOnOrderDay`
 * for a sale where nothing has been received yet.
 */
export async function confirmUnpaidOnOrderDay(orderId: string) {
  const o = await db.orders.get(orderId);
  return commitConfirmedOrder(orderId, o ? { date_key: o.date_key } : {});
}

export async function confirmOnOrderDay(orderId: string) {
  const r = await confirmUnpaidOnOrderDay(orderId);
  if (r.ok && r.outcome === "committed") await payInFull(orderId);
  return r;
}

/** Everything still owed on the order is paid, in cash, on the order's day. */
export async function payInFull(orderId: string) {
  const state = await loadOrderPay(orderId);
  if (!state || state.money.total === null) return null;
  const owed = Math.floor(state.money.total - state.paid);
  if (owed <= 0) return null;
  return addPayment({ order_id: orderId, amount: owed, method: "cash", paid_at: state.order.date_key });
}

export async function returnOnOrderDay(orderId: string, refund?: number) {
  const o = await db.orders.get(orderId);
  return processReturn(orderId, { ...(o ? { date_key: o.date_key } : {}), ...(refund !== undefined ? { refund } : {}) });
}
