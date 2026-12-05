import { isCounted, isMoney, safeQty } from "@/lib/stock/model";
import type { Order, OrderLine, Sku } from "@/types/bridgewise";

/**
 * Helpers for orders with many lines. Everything here is pure (no database),
 * so the order form, the order sheet, the receipts and the tests share it.
 * An order holds its lines in `items`; this is the one place that knows how to
 * name, merge, count and summarise them.
 */

export function newLineId(): string {
  const c = globalThis.crypto;
  return c?.randomUUID ? c.randomUUID() : `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** The same product and type, or the same typed name when there is no product. */
export function sameProduct(a: Pick<OrderLine, "product_id" | "product_name">, b: Pick<OrderLine, "product_id" | "product_name">): boolean {
  if (a.product_id || b.product_id) return !!a.product_id && a.product_id === b.product_id;
  return !!norm(a.product_name) && norm(a.product_name) === norm(b.product_name);
}

/** A key that identifies a line when merging two copies of an order. Older lines have no id, so product and name stand in. */
export function lineKey(l: OrderLine): string {
  return l.line_id ?? `${l.product_id}|${norm(l.product_name)}`;
}

/** What a line was sold for in total, or null when it has no price. */
export function lineTotal(l: Pick<OrderLine, "unit_selling_price" | "quantity">): number | null {
  return isMoney(l.unit_selling_price) ? l.unit_selling_price * safeQty(l.quantity) : null;
}

/** How many of this line are still with the customer (not given back). */
export function keptQty(l: Pick<OrderLine, "quantity" | "returned_qty">): number {
  return Math.max(0, safeQty(l.quantity) - (l.returned_qty && l.returned_qty > 0 ? l.returned_qty : 0));
}

export function returnableQty(l: Pick<OrderLine, "quantity" | "returned_qty">): number {
  return keptQty(l);
}

/** True when some, but not all, of a sold order has been given back. */
export function isPartlyReturned(o: Pick<Order, "items" | "status">): boolean {
  return o.status === "CONFIRMED_SALE" && o.items.some((l) => (l.returned_qty ?? 0) > 0);
}

/** Total number of items on the order. */
export function itemCount(o: Pick<Order, "items">): number {
  return o.items.reduce((n, l) => n + safeQty(l.quantity), 0);
}

const lineName = (l: Pick<OrderLine, "product_name">) => l.product_name?.trim() || "Item";

/** 'Jollof rice x2, Chicken x1 +1 more'. Shows the first `max` lines and counts the rest. */
export function summariseLines(items: Array<Pick<OrderLine, "product_name" | "quantity">>, max = 2): string {
  if (items.length === 0) return "";
  const shown = items.slice(0, max).map((l) => `${lineName(l)} x${safeQty(l.quantity)}`);
  const rest = items.length - shown.length;
  return rest > 0 ? `${shown.join(", ")} +${rest} more` : shown.join(", ");
}

/** The basket the vendor builds on screen. Prices are typed per sale, so null is 'not set'. */
export type BasketLine = {
  line_id: string;
  /** Empty for an item typed by name or not matched to a product. */
  product_id: string;
  product_name: string;
  type_label?: string;
  quantity: number;
  unit_price: number | null;
  unmatched?: boolean;
};

/**
 * Adds a line. The same product and type again adds to the quantity of the
 * line already there, so there is never a duplicate line.
 */
export function addToBasket(basket: BasketLine[], add: BasketLine): BasketLine[] {
  const i = basket.findIndex((l) => sameProduct(l, add));
  if (i < 0) return [...basket, add];
  return basket.map((l, k) =>
    k === i
      ? { ...l, quantity: l.quantity + add.quantity, unit_price: l.unit_price ?? add.unit_price, unmatched: l.unmatched && add.unmatched }
      : l,
  );
}

export type StockShortage = { sku_id: string; name: string; have: number; need: number };

/**
 * Which counted products are short for this basket. Lines with the same
 * product are added up first. Menu items and products with no count never
 * appear here, and neither do removed products.
 */
export function stockShortages(lines: Array<Pick<OrderLine, "product_id" | "quantity">>, skus: Sku[]): StockShortage[] {
  const need = new Map<string, number>();
  for (const l of lines) {
    if (!l.product_id) continue;
    need.set(l.product_id, (need.get(l.product_id) ?? 0) + safeQty(l.quantity));
  }
  const out: StockShortage[] = [];
  for (const [id, n] of need) {
    const sku = skus.find((s) => s.sku_id === id);
    if (!sku || sku.archived || !isCounted(sku)) continue;
    if (sku.stock_qty < n) out.push({ sku_id: id, name: sku.display_name, have: sku.stock_qty, need: n });
  }
  return out;
}

/** 'Not enough Chicken in stock (2 left, you need 3)' */
export function shortageText(s: StockShortage): string {
  return `Not enough ${s.name} in stock (${s.have} left, you need ${s.need})`;
}

/** Whole lines for the editor, from what an order already holds. */
export function basketFromOrder(o: Pick<Order, "items">): BasketLine[] {
  return o.items.map((l) => ({
    // An older line has no id yet: its product and name stand in, so it keeps one identity across edits.
    line_id: l.line_id ?? lineKey(l),
    product_id: l.product_id,
    product_name: l.product_name,
    ...(l.type_label ? { type_label: l.type_label } : {}),
    quantity: safeQty(l.quantity),
    unit_price: isMoney(l.unit_selling_price) ? l.unit_selling_price : null,
    ...(l.unmatched ? { unmatched: true } : {}),
  }));
}

/** The running total of a basket. Null while no line has a price. */
export function basketTotal(basket: BasketLine[]): number | null {
  let sum = 0;
  let any = false;
  for (const l of basket) {
    if (isMoney(l.unit_price)) {
      sum += l.unit_price * l.quantity;
      any = true;
    }
  }
  return any ? sum : null;
}
