import { db } from "@/lib/db/dexie";
import { commitConfirmedOrder, type CommitOrderResult } from "@/lib/db/transactions";
import { rememberUsed } from "@/lib/alert/used";
import { naira } from "@/lib/stock/model";
import type { AlertFields } from "@/lib/alert/types";

/** 'Paid by transfer, ₦30,000, 4 December at 2:14 pm'. Uses the alert's time if it has one. */
export function paidNoteText(amount: number | null, at: string | null, now: Date = new Date()): string {
  const when = at && !Number.isNaN(new Date(at).getTime()) ? new Date(at) : now;
  const day = when.toLocaleDateString("en-GB", { day: "numeric", month: "long" });
  const h = when.getHours();
  const time = `${h % 12 === 0 ? 12 : h % 12}:${String(when.getMinutes()).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
  return `Paid by transfer${amount !== null ? `, ${naira(amount)}` : ""}, ${day} at ${time}`;
}

/**
 * Called only when the vendor taps 'Mark as paid'. The sale goes through the
 * existing Confirm Sale function, so every guard still applies: stock, no
 * oversell, and doing nothing twice. The alert text is never kept; only a
 * short note and a hash are.
 */
export async function markPaidFromAlert(orderId: string, fields: AlertFields, fp: string, customer: string): Promise<CommitOrderResult> {
  const r = await commitConfirmedOrder(orderId);
  if (r.ok && r.outcome === "committed") {
    await db.orders.update(orderId, { paid_note: paidNoteText(fields.amount, fields.at) }).catch(() => {});
    rememberUsed({ fp, order_id: orderId, customer, at: Date.now() });
  }
  return r;
}
