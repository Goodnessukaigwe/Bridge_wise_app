import { authFetch, currentAccount } from "@/lib/auth/client";
import { createLinkOrder } from "@/lib/db/transactions";
import { loadShopLocal, saveShopLocal } from "@/lib/shop/client";
import type { InboxOrder } from "@/lib/shop/types";

export const LINK_ORDERS_EVENT = "onrecord-link-orders";

let running: Promise<number> | null = null;

/**
 * Collects new buyer orders and creates them on this phone as pending orders.
 * The server never writes into the phone: the phone downloads, creates each
 * order itself, then says it has them. If the 'got them' message is lost, the
 * same orders come again next time and are skipped, so nothing doubles.
 * Returns how many new orders were created.
 */
export function importBuyerOrders(): Promise<number> {
  if (running) return running;
  running = (async () => {
    if (!currentAccount()) return 0;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return 0;
    let orders: InboxOrder[];
    try {
      const res = await authFetch("/api/store/inbox", { cache: "no-store" });
      if (!res.ok) return 0;
      orders = ((await res.json()) as { orders?: InboxOrder[] }).orders ?? [];
    } catch {
      return 0;
    }
    if (orders.length === 0) return 0;

    let created = 0;
    const done: string[] = [];
    for (const o of orders) {
      try {
        const r = await createLinkOrder({
          link_id: o.id,
          code: o.code,
          buyer_name: o.buyer_name,
          buyer_phone: o.buyer_phone,
          note: o.delivery_note,
          lines: o.items,
        });
        if (r.created) created += 1;
        done.push(o.id);
      } catch {
        /* Leave it in the inbox; it comes again next time. */
      }
    }
    if (done.length > 0) {
      try {
        await authFetch("/api/store/inbox/ack", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: done }),
        });
      } catch {
        /* Safe: the next import skips these. */
      }
    }
    if (created > 0) {
      window.dispatchEvent(new CustomEvent(LINK_ORDERS_EVENT, { detail: { count: created } }));
      saveShopLocal({ orderCount: loadShopLocal().orderCount + created });
    }
    return created;
  })().finally(() => {
    running = null;
  });
  return running;
}
