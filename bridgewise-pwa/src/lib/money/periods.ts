import { ledgerTotals, type DateRange, type Totals } from "@/lib/report/compute";
import { buildSaleLines, shiftDateKey, type SaleLine } from "@/lib/stats/productStats";
import type { LedgerEntry, Order, Sku } from "@/types/bridgewise";

/**
 * Money tab maths: the period switch, the arrows, the three numbers and the
 * small chart. Everything comes from the ledger, so it always matches the
 * Pocket Statement: total balance = keep for restock + profit + expenses.
 */

export type MoneyPeriod = "day" | "week" | "month" | "all";

export const MONEY_PERIODS: { id: MoneyPeriod; label: string }[] = [
  { id: "day", label: "Day" },
  { id: "week", label: "Week" },
  { id: "month", label: "Month" },
  { id: "all", label: "All time" },
];

function parse(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y ?? 2000, (m ?? 1) - 1, d ?? 1);
}
function key(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function daysBetween(from: string, to: string): number {
  return Math.round((parse(to).getTime() - parse(from).getTime()) / 86_400_000) + 1;
}

/** The first day anything was recorded, or today. */
export function firstDay(ledger: LedgerEntry[], orders: Order[], today: string): string {
  let first = today;
  for (const e of ledger) if (e.date_key < first) first = e.date_key;
  for (const o of orders) if (o.date_key < first) first = o.date_key;
  return first;
}

export function rangeFor(period: MoneyPeriod, anchor: string, today: string, first: string): DateRange {
  if (period === "day") return { from: anchor, to: anchor, days: 1 };
  if (period === "week") {
    const a = parse(anchor);
    const from = shiftDateKey(anchor, -((a.getDay() + 6) % 7)); // Monday
    return { from, to: shiftDateKey(from, 6), days: 7 };
  }
  if (period === "month") {
    const a = parse(anchor);
    const from = key(new Date(a.getFullYear(), a.getMonth(), 1));
    const to = key(new Date(a.getFullYear(), a.getMonth() + 1, 0));
    return { from, to, days: daysBetween(from, to) };
  }
  return { from: first, to: today, days: daysBetween(first, today) };
}

/** Move one period back (-1) or forward (+1). All time never moves. */
export function shiftAnchor(period: MoneyPeriod, anchor: string, dir: -1 | 1): string {
  if (period === "day") return shiftDateKey(anchor, dir);
  if (period === "week") return shiftDateKey(anchor, 7 * dir);
  if (period === "month") {
    const a = parse(anchor);
    return key(new Date(a.getFullYear(), a.getMonth() + dir, 1));
  }
  return anchor;
}

/** There is nothing after the period that holds today. */
export function canGoForward(period: MoneyPeriod, anchor: string, today: string, first: string): boolean {
  if (period === "all") return false;
  return rangeFor(period, anchor, today, first).to < today;
}

export function canGoBack(period: MoneyPeriod, anchor: string, today: string, first: string): boolean {
  if (period === "all") return false;
  return rangeFor(period, anchor, today, first).from > first;
}

const SHORT = { day: "numeric", month: "short" } as const;
function fmt(k: string, o: Intl.DateTimeFormatOptions): string {
  return parse(k).toLocaleDateString("en-GB", o);
}

/** A clear label for the date range being shown. */
export function periodLabel(period: MoneyPeriod, anchor: string, today: string, first: string): string {
  const r = rangeFor(period, anchor, today, first);
  if (period === "day") {
    if (anchor === today) return `Today, ${fmt(anchor, { weekday: "short", ...SHORT })}`;
    if (anchor === shiftDateKey(today, -1)) return `Yesterday, ${fmt(anchor, { weekday: "short", ...SHORT })}`;
    return fmt(anchor, { weekday: "short", ...SHORT, year: "numeric" });
  }
  if (period === "week") {
    const thisWeek = rangeFor("week", today, today, first).from;
    const a = r.from === thisWeek ? "This week, " : r.from === shiftDateKey(thisWeek, -7) ? "Last week, " : "";
    const sameMonth = parse(r.from).getMonth() === parse(r.to).getMonth();
    return `${a}${sameMonth ? parse(r.from).getDate() : fmt(r.from, SHORT)} to ${fmt(r.to, SHORT)}`;
  }
  if (period === "month") {
    const name = parse(anchor).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
    return rangeFor("month", today, today, first).from === r.from ? `This month, ${name}` : name;
  }
  return `All time, since ${fmt(first, { ...SHORT, year: "numeric" })}`;
}

export type MoneyNumbers = {
  range: DateRange;
  totals: Totals;
  /** Total balance: all the money received from sales (minus returns). */
  total: number;
  keep: number;
  profit: number;
  expenses: number;
};

export function moneyFor(ledger: LedgerEntry[], range: DateRange): MoneyNumbers {
  const t = ledgerTotals(ledger, range);
  return { range, totals: t, total: t.sales, keep: t.capital, profit: t.profit, expenses: t.expenses };
}

// ── Chart ────────────────────────────────────────────────────────────────────

export type MoneyChart = { title: string; labels: string[]; values: number[]; highlight: number };

function net(e: LedgerEntry): number {
  return e.entry_type === "SALE" ? e.gross_amount : e.entry_type === "RETURN" ? -e.gross_amount : 0;
}

const HOURS = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20];

export function chartFor(period: MoneyPeriod, range: DateRange, ledger: LedgerEntry[], today: string): MoneyChart {
  const inside = ledger.filter((e) => e.date_key >= range.from && e.date_key <= range.to && net(e) !== 0);
  if (period === "day") {
    const values = HOURS.map(() => 0);
    for (const e of inside) {
      if (typeof e.created_at !== "number") continue;
      const h = new Date(e.created_at).getHours();
      values[Math.min(Math.max(h, HOURS[0]), HOURS[HOURS.length - 1]) - HOURS[0]] += net(e);
    }
    const labels = HOURS.map((h) => (h % 4 === 0 ? `${h > 12 ? h - 12 : h}${h >= 12 ? "pm" : "am"}` : ""));
    return { title: "By hour", labels, values, highlight: values.indexOf(Math.max(...values)) };
  }
  if (period === "week") {
    const values = Array.from({ length: 7 }, () => 0);
    for (const e of inside) values[daysBetween(range.from, e.date_key) - 1] += net(e);
    const labels = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    const todayIdx = today >= range.from && today <= range.to ? daysBetween(range.from, today) - 1 : values.indexOf(Math.max(...values));
    return { title: "By day", labels, values, highlight: todayIdx };
  }
  if (period === "month") {
    const weeks = Math.ceil(range.days / 7);
    const values = Array.from({ length: weeks }, () => 0);
    for (const e of inside) values[Math.floor((daysBetween(range.from, e.date_key) - 1) / 7)] += net(e);
    const labels = values.map((_, i) => {
      const from = i * 7 + 1;
      const to = Math.min(range.days, from + 6);
      return `${from} to ${to}`;
    });
    return { title: "By week", labels, values, highlight: values.indexOf(Math.max(...values)) };
  }
  // All time: by month, the most recent 12.
  const first = parse(range.from);
  const last = parse(range.to);
  const months: { k: string; label: string }[] = [];
  for (let d = new Date(first.getFullYear(), first.getMonth(), 1); d <= last; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
    months.push({ k: key(d).slice(0, 7), label: d.toLocaleDateString("en-GB", { month: "short" }) });
  }
  const shown = months.slice(-12);
  const values = shown.map(() => 0);
  for (const e of inside) {
    const i = shown.findIndex((m) => m.k === e.date_key.slice(0, 7));
    if (i >= 0) values[i] += net(e);
  }
  return { title: "By month", labels: shown.map((m) => m.label), values, highlight: values.length - 1 };
}

// ── "Where this came from" ───────────────────────────────────────────────────

export type SaleRow = { id: string; name: string; items: string; amount: number; date_key: string };
export type ProductMoney = { key: string; name: string; units: number; keep: number };

/** The sales that make up the total balance. Sold-then-returned orders cancel out and are left out. */
export function salesList(ledger: LedgerEntry[], orders: Order[], range: DateRange): SaleRow[] {
  const byId = new Map(orders.map((o) => [o.order_id, o]));
  return ledger
    .filter((e) => e.entry_type === "SALE" && e.date_key >= range.from && e.date_key <= range.to)
    .map((e) => ({ e, o: e.ref_order_id ? byId.get(e.ref_order_id) : undefined }))
    .filter(({ o }) => !o || o.status === "CONFIRMED_SALE")
    .map(({ e, o }) => ({
      id: e.txn_id,
      name: o?.customer_name?.trim() || "Customer",
      items: o && o.items.length > 0 ? o.items.map((l) => `${l.quantity}× ${l.product_name || "Item"}`).join(", ") : "Amount only",
      amount: e.gross_amount,
      date_key: e.date_key,
    }))
    .sort((a, b) => b.date_key.localeCompare(a.date_key) || b.amount - a.amount);
}

/** The money to keep for restocking, split by product. */
export function keepByProduct(ledger: LedgerEntry[], orders: Order[], skus: Sku[], range: DateRange): ProductMoney[] {
  const lines: SaleLine[] = buildSaleLines(
    ledger.filter((e) => e.date_key >= range.from && e.date_key <= range.to),
    orders,
    skus,
  );
  const map = new Map<string, ProductMoney>();
  for (const l of lines) {
    const keep = l.revenue - l.profit;
    if (l.productId === "other-sales") continue;
    const row = map.get(l.productId) ?? { key: l.productId, name: l.name, units: 0, keep: 0 };
    row.units += l.qty;
    row.keep += keep;
    map.set(l.productId, row);
  }
  return [...map.values()].sort((a, b) => b.keep - a.keep);
}

/** Expense lines in the period (EXPENSE and RESTOCK), for the profit page. */
export function expenseList(ledger: LedgerEntry[], range: DateRange): { id: string; label: string; amount: number }[] {
  return ledger
    .filter((e) => (e.entry_type === "EXPENSE" || e.entry_type === "RESTOCK") && e.date_key >= range.from && e.date_key <= range.to)
    .map((e) => ({
      id: e.txn_id,
      label: e.entry_type === "RESTOCK" ? "Stock bought" : e.category?.trim() || "Spending",
      amount: e.gross_amount,
    }))
    .sort((a, b) => b.amount - a.amount);
}

// ── Home: this week against last week ────────────────────────────────────────

export function weekSoFar(ledger: LedgerEntry[], today: string): { chart: MoneyChart; change: number; thisWeek: number; lastWeek: number } {
  const first = today;
  const range = rangeFor("week", today, today, first);
  const chart = chartFor("week", range, ledger, today);
  const elapsed = daysBetween(range.from, today);
  const lastFrom = shiftDateKey(range.from, -7);
  const lastTo = shiftDateKey(lastFrom, elapsed - 1);
  const thisWeek = ledgerTotals(ledger, { from: range.from, to: today, days: elapsed }).sales;
  const lastWeek = ledgerTotals(ledger, { from: lastFrom, to: lastTo, days: elapsed }).sales;
  return { chart, change: thisWeek - lastWeek, thisWeek, lastWeek };
}
