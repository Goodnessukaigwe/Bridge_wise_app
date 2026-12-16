import { isWalkInName } from "@/lib/ai/identity";
import { buildSaleLines, shiftDateKey, type SaleLine } from "@/lib/stats/productStats";
import { groupProducts } from "@/lib/stock/model";
import type { Customer, LedgerEntry, Order, Sku } from "@/types/bridgewise";

/**
 * Every number in the business report is worked out here, on the phone, from
 * the ledger, orders, products and customers. The AI never does the arithmetic:
 * it only receives a summary of these results (see summary.ts).
 *
 * Money rules match the Pocket Statement exactly:
 *   sales    = SALE − RETURN
 *   capital  = SALE capital − RETURN capital
 *   expenses = EXPENSE + RESTOCK
 *   profit   = sales − capital − expenses
 */

export type ReportPeriod = "week" | "month" | "last30";

export const REPORT_PERIODS: { id: ReportPeriod; label: string }[] = [
  { id: "week", label: "This week" },
  { id: "month", label: "This month" },
  { id: "last30", label: "Last 30 days" },
];

export type DateRange = { from: string; to: string; days: number };

function parseKey(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y ?? 2000, (m ?? 1) - 1, d ?? 1);
}

/** The period and the one of the same length straight before it. */
export function periodRanges(
  period: ReportPeriod,
  today: string,
): { current: DateRange; previous: DateRange } {
  const t = parseKey(today);
  let days: number;
  if (period === "week") days = ((t.getDay() + 6) % 7) + 1; // Monday to today
  else if (period === "month") days = t.getDate(); // the 1st to today
  else days = 30;
  const from = shiftDateKey(today, -(days - 1));
  const prevTo = shiftDateKey(from, -1);
  const prevFrom = shiftDateKey(prevTo, -(days - 1));
  return {
    current: { from, to: today, days },
    previous: { from: prevFrom, to: prevTo, days },
  };
}

const inRange = (key: string, r: DateRange) => key >= r.from && key <= r.to;

export type Totals = {
  sales: number;
  capital: number;
  /** EXPENSE + RESTOCK, as on the Pocket Statement. */
  expenses: number;
  /** Money paid for goods (the RESTOCK part of expenses). */
  goodsBought: number;
  profit: number;
  /** SALE entries minus RETURN entries. */
  salesCount: number;
  averageSale: number | null;
};

export function ledgerTotals(ledger: LedgerEntry[], range: DateRange): Totals {
  let sales = 0;
  let capital = 0;
  let received = 0;
  let expenses = 0;
  let goods = 0;
  let count = 0;
  for (const e of ledger) {
    if (!inRange(e.date_key, range)) continue;
    switch (e.entry_type) {
      case "SALE":
        sales += e.gross_amount;
        count += 1;
        break;
      case "RETURN":
        sales -= e.gross_amount;
        count -= 1;
        break;
      case "PAYMENT":
        // Capital and profit are counted from money actually received (capital first).
        capital += e.capital_portion;
        received += e.net_profit_portion;
        break;
      case "EXPENSE":
        expenses += e.gross_amount;
        break;
      case "RESTOCK":
        expenses += e.gross_amount;
        goods += e.gross_amount;
        break;
    }
  }
  return {
    sales,
    capital,
    expenses,
    goodsBought: goods,
    profit: received - expenses,
    salesCount: count,
    averageSale: count > 0 ? sales / count : null,
  };
}

/** Whole-number percentage change, or `null` when there is nothing to compare with. */
export function pctChange(current: number, previous: number): number | null {
  if (!(previous > 0)) return null;
  return Math.round(((current - previous) / previous) * 100);
}

export type ProductResult = {
  key: string;
  name: string;
  units: number;
  revenue: number;
  profit: number;
  types: { label: string; units: number; revenue: number; profit: number }[];
};

export type StockAlert = {
  name: string;
  status: "out" | "low";
  left: number;
  /** For products with types: which types are affected. */
  types: string[];
};

export type CustomerResult = { name: string; spent: number; sales: number };

export type ReportNumbers = {
  period: ReportPeriod;
  range: DateRange;
  previousRange: DateRange;
  totals: Totals;
  previous: Totals;
  salesChange: number | null;
  profitChange: number | null;
  countChange: number | null;
  /** Names of items sold in the period that have no cost price. */
  missingCost: string[];
  bestByUnits: ProductResult[];
  bestByProfit: ProductResult[];
  /** Counted products that have stock but sold nothing in the period. */
  unsoldWithStock: { name: string; left: number }[];
  lowOrOut: StockAlert[];
  /** Counted-kind products with no stock count. */
  stockNotCounted: number;
  busiestDays: { day: string; sales: number; count: number }[];
  bestDay: { date: string; sales: number } | null;
  customers: {
    /** Named customers who bought in the period. */
    buyers: number;
    returning: number;
    newBuyers: number;
    top: CustomerResult[];
    /** Share of named-customer sales made by the top three, as a whole percentage. */
    topThreeShare: number | null;
    walkInSales: number;
  };
  inquiries: {
    received: number;
    becameSales: number;
    stillWaiting: number;
    conversion: number | null;
  };
};

export type ReportInput = {
  today: string;
  period: ReportPeriod;
  ledger: LedgerEntry[];
  orders: Order[];
  skus: Sku[];
  customers?: Customer[];
};

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function byProduct(lines: SaleLine[]): ProductResult[] {
  const map = new Map<string, ProductResult>();
  for (const l of lines) {
    if (l.productId === "other-sales") continue;
    let row = map.get(l.productId);
    if (!row) {
      row = { key: l.productId, name: l.name, units: 0, revenue: 0, profit: 0, types: [] };
      map.set(l.productId, row);
    }
    row.units += l.qty;
    row.revenue += l.revenue;
    row.profit += l.profit;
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
  }
  for (const r of map.values()) r.types.sort((a, b) => b.units - a.units);
  return [...map.values()];
}

export function computeReport(input: ReportInput): ReportNumbers {
  const { today, period, ledger, orders, skus } = input;
  const { current, previous } = periodRanges(period, today);
  const totals = ledgerTotals(ledger, current);
  const prevTotals = ledgerTotals(ledger, previous);

  const allLines = buildSaleLines(ledger, orders, skus);
  const lines = allLines.filter((l) => inRange(l.dateKey, current));
  const products = byProduct(lines);

  const missingCost = [...new Set(lines.filter((l) => l.costMissing).map((l) => l.name))];
  const bestByUnits = products
    .filter((p) => p.units > 0)
    .sort((a, b) => b.units - a.units || b.revenue - a.revenue)
    .slice(0, 5);
  const bestByProfit = products
    .filter((p) => p.profit > 0)
    .sort((a, b) => b.profit - a.profit)
    .slice(0, 5);

  // Stock: counted products only.
  const groups = groupProducts(skus);
  const soldKeys = new Set(products.filter((p) => p.units > 0).map((p) => p.key));
  const unsoldWithStock = groups
    .filter((g) => g.kind === "counted" && g.totalLeft > 0 && !soldKeys.has(g.key))
    .map((g) => ({ name: g.name, left: g.totalLeft }))
    .sort((a, b) => b.left - a.left)
    .slice(0, 8);
  const lowOrOut: StockAlert[] = [];
  for (const g of groups) {
    if (g.kind !== "counted" || (g.out === 0 && g.low === 0)) continue;
    const bad = g.items.filter((s) => {
      const q = s.stock_qty;
      if (typeof q !== "number") return false;
      return q <= 0 || q <= Math.max(s.low_stock_threshold, 0);
    });
    lowOrOut.push({
      name: g.name,
      status: g.out > 0 ? "out" : "low",
      left: g.totalLeft,
      types: g.hasTypes ? bad.map((s) => s.type_label ?? "").filter(Boolean) : [],
    });
  }
  lowOrOut.sort((a, b) => (a.status === b.status ? a.name.localeCompare(b.name) : a.status === "out" ? -1 : 1));
  const stockNotCounted = groups.filter((g) => g.kind === "counted" && g.countedTypes === 0).length;

  // Busiest days, from the SALE entries.
  const weekday = new Map<number, { sales: number; count: number }>();
  const dates = new Map<string, number>();
  for (const e of ledger) {
    if (!inRange(e.date_key, current)) continue;
    if (e.entry_type !== "SALE" && e.entry_type !== "RETURN") continue;
    const sign = e.entry_type === "SALE" ? 1 : -1;
    const d = parseKey(e.date_key).getDay();
    const w = weekday.get(d) ?? { sales: 0, count: 0 };
    w.sales += sign * e.gross_amount;
    w.count += sign;
    weekday.set(d, w);
    dates.set(e.date_key, (dates.get(e.date_key) ?? 0) + sign * e.gross_amount);
  }
  const busiestDays = [...weekday.entries()]
    .filter(([, v]) => v.count > 0)
    .sort((a, b) => b[1].sales - a[1].sales)
    .slice(0, 3)
    .map(([d, v]) => ({ day: DAY_NAMES[d], sales: v.sales, count: v.count }));
  const bestDayEntry = [...dates.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1])[0];

  // Customers: named buyers only. Refunded orders are not sales.
  const orderById = new Map(orders.map((o) => [o.order_id, o]));
  const first = new Map<string, string>(); // customer key → first sale date (ever)
  const inPeriod = new Map<string, CustomerResult>();
  let walkInSales = 0;
  const saleEntries = ledger
    .filter((e) => e.entry_type === "SALE" && e.ref_order_id)
    .sort((a, b) => a.date_key.localeCompare(b.date_key));
  for (const e of saleEntries) {
    const o = orderById.get(e.ref_order_id!);
    if (!o || o.status !== "CONFIRMED_SALE") continue;
    const named = !isWalkInName(o.customer_name) && o.customer_name.trim() !== "";
    const key = named ? (o.customer_id ?? `n:${o.customer_name.trim().toLowerCase()}`) : "";
    if (named && !first.has(key)) first.set(key, e.date_key);
    if (!inRange(e.date_key, current)) continue;
    if (!named) {
      walkInSales += 1;
      continue;
    }
    const row = inPeriod.get(key) ?? { name: o.customer_name.trim(), spent: 0, sales: 0 };
    row.spent += e.gross_amount;
    row.sales += 1;
    inPeriod.set(key, row);
  }
  const buyers = [...inPeriod.entries()];
  const returning = buyers.filter(([k, v]) => v.sales >= 2 || (first.get(k) ?? "") < current.from).length;
  const newBuyers = buyers.filter(([k]) => (first.get(k) ?? "") >= current.from).length;
  const top = buyers
    .map(([, v]) => v)
    .sort((a, b) => b.spent - a.spent)
    .slice(0, 5);
  const namedTotal = buyers.reduce((s, [, v]) => s + v.spent, 0);
  const topThree = top.slice(0, 3).reduce((s, v) => s + v.spent, 0);

  // Inquiries that became sales.
  // Walk-in quick sales were never enquiries, so they stay out of the enquiry numbers.
  const inRangeOrders = orders.filter((o) => inRange(o.date_key, current) && o.source !== "quick_sale");
  const becameSales = inRangeOrders.filter((o) => o.status === "CONFIRMED_SALE").length;
  const stillWaiting = inRangeOrders.filter((o) => o.status === "PENDING_INQUIRY").length;

  return {
    period,
    range: current,
    previousRange: previous,
    totals,
    previous: prevTotals,
    salesChange: pctChange(totals.sales, prevTotals.sales),
    profitChange: pctChange(totals.profit, prevTotals.profit),
    countChange: pctChange(totals.salesCount, prevTotals.salesCount),
    missingCost,
    bestByUnits,
    bestByProfit,
    unsoldWithStock,
    lowOrOut,
    stockNotCounted,
    busiestDays,
    bestDay: bestDayEntry ? { date: bestDayEntry[0], sales: bestDayEntry[1] } : null,
    customers: {
      buyers: buyers.length,
      returning,
      newBuyers,
      top,
      topThreeShare: namedTotal > 0 ? Math.round((topThree / namedTotal) * 100) : null,
      walkInSales,
    },
    inquiries: {
      received: inRangeOrders.length,
      becameSales,
      stillWaiting,
      conversion: inRangeOrders.length > 0 ? Math.round((becameSales / inRangeOrders.length) * 100) : null,
    },
  };
}

// ── Is there enough to say anything? ─────────────────────────────────────────

export const MIN_SALES = 5;
export const MIN_DAYS = 3;

export type Readiness = { ready: boolean; sales: number; days: number };

/** At least 5 confirmed sales and 3 different days of records, over everything recorded. */
export function readiness(ledger: LedgerEntry[], orders: Order[]): Readiness {
  const sales = ledger.filter((e) => e.entry_type === "SALE").length;
  const days = new Set<string>();
  for (const e of ledger) days.add(e.date_key);
  for (const o of orders) days.add(o.date_key);
  return { ready: sales >= MIN_SALES && days.size >= MIN_DAYS, sales, days: days.size };
}
