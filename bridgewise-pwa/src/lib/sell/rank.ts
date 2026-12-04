import { groupKey, type ProductGroup } from "@/lib/stock/model";
import type { Order, Sku } from "@/types/bridgewise";

/**
 * The order of the tiles: what sold most in the last two weeks comes first,
 * then what sold most recently, then A to Z. Products never sold go last.
 */
export function rankGroups(groups: ProductGroup[], orders: Order[], skus: Sku[], now = Date.now()): ProductGroup[] {
  const keyOf = new Map(skus.map((s) => [s.sku_id, groupKey(s)]));
  const since = now - 14 * 86_400_000;
  const units = new Map<string, number>();
  const last = new Map<string, number>();
  for (const o of orders) {
    if (o.status !== "CONFIRMED_SALE") continue;
    const at = typeof o.created_at === "number" ? o.created_at : 0;
    for (const l of o.items) {
      const k = keyOf.get(l.product_id);
      if (!k) continue;
      if (at >= since) units.set(k, (units.get(k) ?? 0) + (Number.isFinite(l.quantity) ? l.quantity : 1));
      if (at > (last.get(k) ?? 0)) last.set(k, at);
    }
  }
  return [...groups].sort(
    (a, b) =>
      (units.get(b.key) ?? 0) - (units.get(a.key) ?? 0) ||
      (last.get(b.key) ?? 0) - (last.get(a.key) ?? 0) ||
      a.name.localeCompare(b.name),
  );
}

/** The state of one product on the Sell screen. */
export type TileState =
  | { kind: "ready" }
  | { kind: "sold_out" }
  | { kind: "limit"; left: number };

/** How many of a product can still be added, given what is already in the basket. `null` means no limit. */
export function leftToAdd(stock: number | null, inBasket: number): number | null {
  return stock === null ? null : Math.max(0, stock - inBasket);
}

export const MAX_PER_LINE = 99;
