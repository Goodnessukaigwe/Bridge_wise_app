import type { Order, OrderLine, Sku, SkuKind, StockColor } from "@/types/bridgewise";

/**
 * Pure helpers for products, types, stock health and order amounts.
 * No database access here, so screens, the assistant and the report share them.
 */

// ── Stock health ─────────────────────────────────────────────────────────────

export function stockColorFor(qty: number, threshold: number): StockColor {
  if (qty <= 0) return "RED";
  if (qty <= threshold) return "YELLOW";
  return "GREEN";
}

/**
 * Vendor threshold wins when higher. After a restock batch is known,
 * floor is 20% of that qty. Unknown batch keeps the stored threshold (default 4).
 */
export function effectiveLowStockThreshold(sku: {
  low_stock_threshold: number;
  last_restock_qty?: number;
}): number {
  const vendor = sku.low_stock_threshold;
  const batch = sku.last_restock_qty;
  if (typeof batch === "number" && batch > 0) {
    return Math.max(vendor, Math.ceil(0.2 * batch));
  }
  return vendor;
}

export function stockColorForSku(
  sku: Pick<Sku, "stock_qty" | "low_stock_threshold"> & { last_restock_qty?: number },
): StockColor {
  // Not counted: stored as GREEN so the index is never empty, but never shown.
  if (typeof sku.stock_qty !== "number") return "GREEN";
  return stockColorFor(sku.stock_qty, effectiveLowStockThreshold(sku));
}

// ── Kinds ────────────────────────────────────────────────────────────────────

export function skuKind(sku: Pick<Sku, "kind">): SkuKind {
  return sku.kind === "menu" ? "menu" : "counted";
}

export function isMenu(sku: Pick<Sku, "kind">): boolean {
  return skuKind(sku) === "menu";
}

/** True when stock is being counted: a counted product with a number. */
export function isCounted<T extends Pick<Sku, "kind" | "stock_qty">>(sku: T): sku is T & { stock_qty: number } {
  return skuKind(sku) === "counted" && typeof sku.stock_qty === "number" && Number.isFinite(sku.stock_qty);
}

/** Badge colour, or `null` when there is nothing to show (menu or not counted). */
export function healthOf(sku: Sku): StockColor | null {
  return isCounted(sku) ? stockColorForSku(sku) : null;
}

export function isActive(sku: Pick<Sku, "archived">): boolean {
  return !sku.archived;
}

// ── Names, prices, money ─────────────────────────────────────────────────────

export function productNameOf(sku: Sku): string {
  return (sku.product_name ?? sku.display_name).trim() || "Unnamed product";
}

export function typeLabelOf(sku: Sku): string {
  return (sku.type_label ?? "").trim();
}

export function fullName(name: string, type: string): string {
  const n = name.trim() || "Unnamed product";
  const t = type.trim();
  return t ? `${n} (${t})` : n;
}

export function isMoney(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n) && n >= 0;
}

export function naira(n: number): string {
  return `₦${Math.round(n).toLocaleString("en-NG")}`;
}

/** "₦1,500", or "Price not set" when there is no price. */
export function priceText(n: number | null | undefined): string {
  return isMoney(n) ? naira(n) : "Price not set";
}

export function costText(n: number | null | undefined): string {
  return isMoney(n) ? naira(n) : "Cost not set";
}

// ── Order amounts ────────────────────────────────────────────────────────────

/** The line's value, or `null` when its price is not set. */
export function lineValue(line: Pick<OrderLine, "unit_selling_price" | "quantity">): number | null {
  return isMoney(line.unit_selling_price) ? line.unit_selling_price * safeQty(line.quantity) : null;
}

export function safeQty(q: unknown): number {
  return typeof q === "number" && Number.isFinite(q) && q > 0 ? q : 1;
}

/**
 * What the sale is worth, or `null` when it is not known yet.
 * A typed total wins; otherwise the sum of the priced lines. Zero is "not known".
 */
export function orderAmount(order: Pick<Order, "items" | "total_amount">): number | null {
  if (isMoney(order.total_amount) && order.total_amount > 0) return order.total_amount;
  let sum = 0;
  let priced = false;
  for (const line of order.items) {
    const v = lineValue(line);
    if (v !== null) {
      sum += v;
      priced = true;
    }
  }
  return priced && sum > 0 ? sum : null;
}

/** Cost of the lines. A line with no cost counts as ₦0 (and is flagged by `linesMissingCost`). */
export function orderCost(order: Pick<Order, "items">): number {
  return order.items.reduce(
    (s, l) => s + (isMoney(l.unit_cost_price) ? l.unit_cost_price * safeQty(l.quantity) : 0),
    0,
  );
}

/** Names of lines that have no cost price. */
export function linesMissingCost(order: Pick<Order, "items">): string[] {
  return order.items.filter((l) => !isMoney(l.unit_cost_price)).map((l) => l.product_name || "Item");
}

export function lineLabel(line: Pick<OrderLine, "quantity" | "product_name">): string {
  return `${safeQty(line.quantity)}× ${line.product_name?.trim() || "Item"}`;
}

export function orderLinesText(order: Pick<Order, "items">): string {
  return order.items.map(lineLabel).join(", ");
}

// ── Grouping: one card per product ───────────────────────────────────────────

export type ProductGroup = {
  /** group_id, or the sku_id of a single record. */
  key: string;
  name: string;
  kind: SkuKind;
  /** True when the records are linked by a group id (the product has types). */
  hasTypes: boolean;
  items: Sku[];
  /** Sum of counted stock across types. */
  totalLeft: number;
  /** Number of types with a stock count. */
  countedTypes: number;
  low: number;
  out: number;
  /** Types with no stock count (menu items never count). */
  uncounted: number;
};

export function groupKey(sku: Sku): string {
  return sku.group_id ?? sku.sku_id;
}

/** Active records grouped into products, sorted by name. */
export function groupProducts(skus: Sku[]): ProductGroup[] {
  const map = new Map<string, ProductGroup>();
  for (const sku of skus) {
    if (!isActive(sku)) continue;
    const key = groupKey(sku);
    let g = map.get(key);
    if (!g) {
      g = {
        key,
        name: productNameOf(sku),
        kind: skuKind(sku),
        hasTypes: !!sku.group_id,
        items: [],
        totalLeft: 0,
        countedTypes: 0,
        low: 0,
        out: 0,
        uncounted: 0,
      };
      map.set(key, g);
    }
    g.items.push(sku);
    const health = healthOf(sku);
    if (isCounted(sku)) {
      g.totalLeft += sku.stock_qty;
      g.countedTypes += 1;
    } else if (!isMenu(sku)) {
      g.uncounted += 1;
    }
    if (health === "RED") g.out += 1;
    else if (health === "YELLOW") g.low += 1;
  }
  const out = [...map.values()];
  for (const g of out) g.items.sort((a, b) => typeLabelOf(a).localeCompare(typeLabelOf(b)));
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Worst health among a product's types: RED, then YELLOW, then GREEN, or null. */
export function groupHealth(g: ProductGroup): StockColor | null {
  if (g.out > 0) return "RED";
  if (g.low > 0) return "YELLOW";
  return g.countedTypes > 0 ? "GREEN" : null;
}

/** Cost of the stock on hand, counting only products with a count and a cost. */
export function shelfValue(skus: Sku[]): number {
  let v = 0;
  for (const s of skus) {
    if (isActive(s) && isCounted(s) && isMoney(s.unit_cost_price)) {
      v += Math.max(0, s.stock_qty) * s.unit_cost_price;
    }
  }
  return v;
}

// ── Number input helpers (format only, never "required") ─────────────────────

export type Parsed = { blank: true } | { blank: false; ok: true; value: number } | { blank: false; ok: false };

/** Blank is fine. Typed text must be digits (or a decimal for money), not negative. */
export function parseOptionalNumber(raw: string, whole = false): Parsed {
  const t = raw.replace(/[,\s₦]/g, "");
  if (t === "") return { blank: true };
  const okFormat = whole ? /^\d+$/.test(t) : /^\d+(\.\d{1,2})?$/.test(t);
  if (!okFormat) return { blank: false, ok: false };
  const value = Number(t);
  return Number.isFinite(value) ? { blank: false, ok: true, value } : { blank: false, ok: false };
}

/** Value for saving: number, `null` for blank. `undefined` when the text has a bad format. */
export function numberOrNull(raw: string, whole = false): number | null | undefined {
  const p = parseOptionalNumber(raw, whole);
  if (p.blank) return null;
  return p.ok ? p.value : undefined;
}
