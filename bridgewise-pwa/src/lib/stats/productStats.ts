import { keptQty } from "@/lib/orders/lines";
import { groupKey, isMoney, lineValue, productNameOf, safeQty, typeLabelOf } from "@/lib/stock/model";
import type { LedgerEntry, Order, Sku } from "@/types/bridgewise";

/** Read-only maths for "How your products are doing". No writes, no new stores. */

export type Period = "today" | "week" | "month";

export const PERIOD_DAYS: Record<Period, number> = {
  today: 1,
  week: 7,
  month: 30,
};

export type SaleLine = {
  dateKey: string;
  /** The product (group key when the product has types). */
  productId: string;
  /** The product name, without the type. */
  name: string;
  /** The type, e.g. "Black", when the product has types. */
  typeLabel: string;
  qty: number;
  revenue: number;
  profit: number;
  /** The line had no cost price, so profit may look higher than it really is. */
  costMissing: boolean;
};

export type Bar = { label: string; value: number; highlight: boolean };

export type TypeRow = { label: string; units: number; revenue: number; profit: number };

export type ProductRow = {
  productId: string;
  name: string;
  units: number;
  revenue: number;
  profit: number;
  prevUnits: number;
  trend: number[];
  /** Per-type totals, only for products that have types. */
  types: TypeRow[];
};

export type Summary = {
  rows: ProductRow[];
  revenue: number;
  prevRevenue: number;
  units: number;
  bestSeller: ProductRow | null;
  topProfit: ProductRow | null;
  bars: Bar[];
  /** Names of products sold in this period with no cost price. */
  missingCost: string[];
};

function toDate(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1);
}

function toKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function shiftDateKey(key: string, days: number): string {
  const d = toDate(key);
  d.setDate(d.getDate() + days);
  return toKey(d);
}

/**
 * Sold orders only (returns are excluded), dated by the sale's ledger entry.
 * The ledger entry's amount is the truth: when a total was typed, or some
 * prices were not set, it is shared across the lines so the totals match the
 * ledger exactly. Pass `skus` to group types under their product.
 */
export function buildSaleLines(
  entries: LedgerEntry[],
  orders: Order[],
  skus: Sku[] = [],
): SaleLine[] {
  const byId = new Map(orders.map((o) => [o.order_id, o]));
  const bySku = new Map(skus.map((s) => [s.sku_id, s]));
  const lines: SaleLine[] = [];
  for (const entry of entries) {
    if (entry.entry_type !== "SALE" || !entry.ref_order_id) continue;
    const order = byId.get(entry.ref_order_id);
    if (!order || order.status !== "CONFIRMED_SALE") continue;
    const gross = entry.gross_amount;

    if (order.items.length === 0) {
      lines.push({
        dateKey: entry.date_key,
        productId: "other-sales",
        name: "Other sales",
        typeLabel: "",
        qty: 0,
        revenue: gross,
        profit: gross,
        costMissing: false,
      });
      continue;
    }

    const values = order.items.map((l) => lineValue(l));
    const priced = values.reduce<number>((sum, v) => sum + (v ?? 0), 0);
    // The ledger amount wins when it is real; a missing or zero one falls back to the lines.
    const exact = !(gross > 0) || (values.every((v) => v !== null) && Math.abs(priced - gross) < 0.5);
    const weights = order.items.map((l, i) =>
      priced > 0 ? (values[i] ?? 0) : safeQty(l.quantity),
    );
    const weightSum = weights.reduce((a, b) => a + b, 0) || 1;

    order.items.forEach((item, i) => {
      // Units given back in a part return no longer count as sold.
      const kept = keptQty(item) / safeQty(item.quantity);
      if (kept <= 0) return;
      const revenue = (exact ? (values[i] ?? 0) : (gross * weights[i]) / weightSum) * kept;
      const cost = (isMoney(item.unit_cost_price) ? item.unit_cost_price * safeQty(item.quantity) : 0) * kept;
      const sku = item.product_id ? bySku.get(item.product_id) : undefined;
      const name = sku ? productNameOf(sku) : item.product_name || "Item";
      lines.push({
        dateKey: entry.date_key,
        productId: sku ? groupKey(sku) : item.product_id || item.product_name || "item",
        name,
        typeLabel: sku ? typeLabelOf(sku) : "",
        qty: keptQty(item),
        revenue,
        profit: revenue - cost,
        costMissing: !isMoney(item.unit_cost_price),
      });
    });
  }
  return lines;
}

function inRange(key: string, from: string, to: string): boolean {
  return key >= from && key <= to;
}

function dailySeries(lines: SaleLine[], today: string, days: number): number[] {
  const out = new Array<number>(days).fill(0);
  const first = shiftDateKey(today, -(days - 1));
  for (const l of lines) {
    if (!inRange(l.dateKey, first, today)) continue;
    const idx = Math.round(
      (toDate(l.dateKey).getTime() - toDate(first).getTime()) / 86_400_000,
    );
    if (idx >= 0 && idx < days) out[idx] += l.revenue;
  }
  return out;
}

/** Days of trend shown: "today" borrows the last week so the line has shape. */
export function trendDays(period: Period): number {
  return period === "today" ? 7 : PERIOD_DAYS[period];
}

export function buildBars(
  lines: SaleLine[],
  period: Period,
  today: string,
): Bar[] {
  if (period === "month") {
    const daily = dailySeries(lines, today, 30);
    const bars: Bar[] = [];
    for (let b = 0; b < 6; b++) {
      const slice = daily.slice(b * 5, b * 5 + 5);
      const startKey = shiftDateKey(today, -(29 - b * 5));
      bars.push({
        label: toDate(startKey).toLocaleDateString("en-GB", {
          day: "numeric",
          month: "short",
        }),
        value: slice.reduce((s, v) => s + v, 0),
        highlight: b === 5,
      });
    }
    return bars;
  }
  const daily = dailySeries(lines, today, 7);
  return daily.map((value, i) => ({
    label: toDate(shiftDateKey(today, -(6 - i))).toLocaleDateString("en-GB", {
      weekday: "short",
    }),
    value,
    highlight: i === 6,
  }));
}

export function summarise(
  lines: SaleLine[],
  period: Period,
  today: string,
): Summary {
  const days = PERIOD_DAYS[period];
  const from = shiftDateKey(today, -(days - 1));
  const prevTo = shiftDateKey(today, -days);
  const prevFrom = shiftDateKey(today, -(2 * days - 1));

  const rows = new Map<string, ProductRow>();
  let revenue = 0;
  let prevRevenue = 0;
  let units = 0;
  const missing: string[] = [];

  for (const l of lines) {
    const cur = inRange(l.dateKey, from, today);
    const prev = inRange(l.dateKey, prevFrom, prevTo);
    if (!cur && !prev) continue;
    let row = rows.get(l.productId);
    if (!row) {
      row = {
        productId: l.productId,
        name: l.name,
        units: 0,
        revenue: 0,
        profit: 0,
        prevUnits: 0,
        trend: [],
        types: [],
      };
      rows.set(l.productId, row);
    }
    if (cur) {
      row.units += l.qty;
      row.revenue += l.revenue;
      row.profit += l.profit;
      revenue += l.revenue;
      units += l.qty;
      if (l.costMissing && !missing.includes(l.name)) missing.push(l.name);
      if (l.typeLabel) {
        let t = row.types.find((x) => x.label === l.typeLabel);
        if (!t) {
          t = { label: l.typeLabel, units: 0, revenue: 0, profit: 0 };
          row.types.push(t);
        }
        t.units += l.qty;
        t.revenue += l.revenue;
        t.profit += l.profit;
      }
    } else {
      row.prevUnits += l.qty;
      prevRevenue += l.revenue;
    }
  }

  const trendLen = trendDays(period);
  const ranked = [...rows.values()]
    .filter((r) => r.units > 0 || r.revenue > 0)
    .sort((a, b) => b.revenue - a.revenue || a.name.localeCompare(b.name));
  for (const r of ranked) {
    r.trend = dailySeries(
      lines.filter((l) => l.productId === r.productId),
      today,
      trendLen,
    );
  }

  const bestSeller =
    [...ranked]
      .filter((r) => r.units > 0)
      .sort((a, b) => b.units - a.units || b.revenue - a.revenue)[0] ?? null;
  const topProfit = [...ranked].sort((a, b) => b.profit - a.profit)[0] ?? null;

  return {
    rows: ranked,
    revenue,
    prevRevenue,
    units,
    bestSeller,
    topProfit,
    bars: buildBars(lines, period, today),
    missingCost: missing,
  };
}

export type Tone = "up" | "down" | "same";

export function periodWord(period: Period): string {
  return period === "today"
    ? "yesterday"
    : period === "week"
      ? "last week"
      : "last month";
}

/** Plain-words comparison for one product (units sold). */
export function compareProduct(
  units: number,
  prevUnits: number,
  period: Period,
): { tone: Tone; text: string } {
  const word = periodWord(period);
  if (prevUnits === 0 && units > 0) {
    return { tone: "up", text: `New seller: nothing sold ${word}` };
  }
  if (units > prevUnits) {
    return { tone: "up", text: `Selling faster than ${word}` };
  }
  if (units < prevUnits) {
    return { tone: "down", text: `Slower than ${word}` };
  }
  return { tone: "same", text: `Same as ${word}` };
}

/** Plain-words comparison for all sales (money). */
export function compareTotal(
  revenue: number,
  prevRevenue: number,
  period: Period,
): { tone: Tone; text: string } {
  const word = periodWord(period);
  if (prevRevenue === 0 && revenue > 0) {
    return { tone: "up", text: `You made money. Nothing was sold ${word}` };
  }
  if (revenue > prevRevenue) {
    return { tone: "up", text: `You sold more than ${word}` };
  }
  if (revenue < prevRevenue) {
    return { tone: "down", text: `You sold less than ${word}` };
  }
  return { tone: "same", text: `About the same as ${word}` };
}

export function shortNaira(n: number): string {
  if (n >= 1_000_000) return `₦${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `₦${(n / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return `₦${Math.round(n)}`;
}
