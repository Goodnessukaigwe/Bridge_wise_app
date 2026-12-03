import { db } from "@/lib/db/dexie";
import { commitConfirmedOrder, processReturn } from "@/lib/db/transactions";

/**
 * Tests use orders dated in the past. These book the sale or return on the
 * order's own date so their expected dates stay fixed. The app itself books
 * them on the day the money moves (today).
 */
export async function confirmOnOrderDay(orderId: string) {
  const o = await db.orders.get(orderId);
  return commitConfirmedOrder(orderId, o ? { date_key: o.date_key } : {});
}

export async function returnOnOrderDay(orderId: string) {
  const o = await db.orders.get(orderId);
  return processReturn(orderId, o ? { date_key: o.date_key } : {});
}
