import type { ReportNumbers, ReportPeriod } from "@/lib/report/compute";

/**
 * The only thing sent to the AI: totals and product names. No customer names,
 * phone numbers, addresses or chat text ever go in here. Product and type
 * names are the vendor's own words, so they are cleaned and treated as data.
 */

export type SummaryProduct = {
  product: string;
  units: number;
  sales: number;
  profit: number;
  types?: { type: string; units: number }[];
};

export type ReportSummary = {
  period: ReportPeriod;
  days: number;
  from: string;
  to: string;
  totals: {
    sales: number;
    profit: number;
    moneyKeptForRestocking: number;
    expenses: number;
    salesCount: number;
    averageSale: number | null;
  };
  previous: { sales: number; profit: number; salesCount: number };
  changePercent: { sales: number | null; profit: number | null; salesCount: number | null };
  someItemsHaveNoCostPrice: boolean;
  bestByUnits: SummaryProduct[];
  bestByProfit: SummaryProduct[];
  haveStockButNoSales: { product: string; left: number }[];
  lowOrOutOfStock: { product: string; status: "low" | "out"; left: number; types?: string[] }[];
  productsNotCounted: number;
  busiestWeekdays: { day: string; sales: number; count: number }[];
  customers: {
    namedBuyers: number;
    returning: number;
    newBuyers: number;
    topThreeSharePercent: number | null;
  };
  inquiries: {
    received: number;
    becameSales: number;
    stillWaiting: number;
    conversionPercent: number | null;
  };
};

const NAME_MAX = 40;
// Control characters, line/paragraph separators, zero-width and bidi marks.
const CONTROL_CHARS = new RegExp(
  "[\\u0000-\\u001F\\u007F-\\u009F\\u2028\\u2029\\u200B-\\u200F\\u202A-\\u202E\\u2066-\\u2069]",
  "g",
);

/** One short line: no control characters or line breaks, no markup, trimmed. */
export function sanitiseName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .normalize("NFKC")
    .replace(CONTROL_CHARS, " ")
    .replace(/[<>{}`\\[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, NAME_MAX);
}

const PERIODS = new Set<ReportPeriod>(["week", "month", "last30"]);
const DAYS = new Set(["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function num(v: unknown, max = 1e12): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.max(-max, Math.min(max, Math.round(v))) : 0;
}
function numOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null;
}
function arr(v: unknown, max: number): Record<string, unknown>[] {
  return Array.isArray(v)
    ? (v.filter((x) => x && typeof x === "object" && !Array.isArray(x)).slice(0, max) as Record<string, unknown>[])
    : [];
}

function products(list: ReportNumbers["bestByUnits"]): SummaryProduct[] {
  return list.slice(0, 5).map((p) => ({
    product: sanitiseName(p.name) || "Unnamed product",
    units: Math.round(p.units),
    sales: Math.round(p.revenue),
    profit: Math.round(p.profit),
    ...(p.types.length > 0
      ? { types: p.types.slice(0, 6).map((t) => ({ type: sanitiseName(t.label), units: Math.round(t.units) })) }
      : {}),
  }));
}

export function buildSummary(n: ReportNumbers): ReportSummary {
  return {
    period: n.period,
    days: n.range.days,
    from: n.range.from,
    to: n.range.to,
    totals: {
      sales: Math.round(n.totals.sales),
      profit: Math.round(n.totals.profit),
      moneyKeptForRestocking: Math.round(n.totals.capital),
      expenses: Math.round(n.totals.expenses),
      salesCount: n.totals.salesCount,
      averageSale: n.totals.averageSale === null ? null : Math.round(n.totals.averageSale),
    },
    previous: {
      sales: Math.round(n.previous.sales),
      profit: Math.round(n.previous.profit),
      salesCount: n.previous.salesCount,
    },
    changePercent: { sales: n.salesChange, profit: n.profitChange, salesCount: n.countChange },
    someItemsHaveNoCostPrice: n.missingCost.length > 0,
    bestByUnits: products(n.bestByUnits),
    bestByProfit: products(n.bestByProfit),
    haveStockButNoSales: n.unsoldWithStock.slice(0, 8).map((p) => ({
      product: sanitiseName(p.name) || "Unnamed product",
      left: p.left,
    })),
    lowOrOutOfStock: n.lowOrOut.slice(0, 8).map((a) => ({
      product: sanitiseName(a.name) || "Unnamed product",
      status: a.status,
      left: a.left,
      ...(a.types.length > 0 ? { types: a.types.slice(0, 6).map(sanitiseName) } : {}),
    })),
    productsNotCounted: n.stockNotCounted,
    busiestWeekdays: n.busiestDays.map((d) => ({ day: d.day, sales: Math.round(d.sales), count: d.count })),
    customers: {
      namedBuyers: n.customers.buyers,
      returning: n.customers.returning,
      newBuyers: n.customers.newBuyers,
      topThreeSharePercent: n.customers.topThreeShare,
    },
    inquiries: {
      received: n.inquiries.received,
      becameSales: n.inquiries.becameSales,
      stillWaiting: n.inquiries.stillWaiting,
      conversionPercent: n.inquiries.conversion,
    },
  };
}

function cleanProducts(raw: unknown): SummaryProduct[] {
  return arr(raw, 5).map((p) => ({
    product: sanitiseName(p.product) || "Unnamed product",
    units: num(p.units),
    sales: num(p.sales),
    profit: num(p.profit),
    ...(Array.isArray(p.types) && p.types.length > 0
      ? {
          types: arr(p.types, 6).map((t) => ({ type: sanitiseName(t.type), units: num(t.units) })),
        }
      : {}),
  }));
}

/**
 * Server side: rebuilds the summary from known fields only, so unknown keys,
 * odd types and over-long strings can never reach the prompt. `null` when the
 * body is not a summary at all.
 */
export function validateSummary(raw: unknown): ReportSummary | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!PERIODS.has(r.period as ReportPeriod)) return null;
  if (typeof r.from !== "string" || !DATE.test(r.from) || typeof r.to !== "string" || !DATE.test(r.to)) return null;
  const t = (r.totals ?? {}) as Record<string, unknown>;
  const p = (r.previous ?? {}) as Record<string, unknown>;
  const c = (r.changePercent ?? {}) as Record<string, unknown>;
  const cu = (r.customers ?? {}) as Record<string, unknown>;
  const q = (r.inquiries ?? {}) as Record<string, unknown>;
  return {
    period: r.period as ReportPeriod,
    days: Math.max(1, Math.min(31, num(r.days))),
    from: r.from,
    to: r.to,
    totals: {
      sales: num(t.sales),
      profit: num(t.profit),
      moneyKeptForRestocking: num(t.moneyKeptForRestocking),
      expenses: num(t.expenses),
      salesCount: num(t.salesCount),
      averageSale: numOrNull(t.averageSale),
    },
    previous: { sales: num(p.sales), profit: num(p.profit), salesCount: num(p.salesCount) },
    changePercent: { sales: numOrNull(c.sales), profit: numOrNull(c.profit), salesCount: numOrNull(c.salesCount) },
    someItemsHaveNoCostPrice: r.someItemsHaveNoCostPrice === true,
    bestByUnits: cleanProducts(r.bestByUnits),
    bestByProfit: cleanProducts(r.bestByProfit),
    haveStockButNoSales: arr(r.haveStockButNoSales, 8).map((x) => ({
      product: sanitiseName(x.product) || "Unnamed product",
      left: num(x.left),
    })),
    lowOrOutOfStock: arr(r.lowOrOutOfStock, 8).map((x) => ({
      product: sanitiseName(x.product) || "Unnamed product",
      status: x.status === "out" ? ("out" as const) : ("low" as const),
      left: num(x.left),
      ...(Array.isArray(x.types) && x.types.length > 0
        ? { types: (x.types as unknown[]).slice(0, 6).map(sanitiseName).filter(Boolean) }
        : {}),
    })),
    productsNotCounted: num(r.productsNotCounted),
    busiestWeekdays: arr(r.busiestWeekdays, 3)
      .filter((d) => typeof d.day === "string" && DAYS.has(d.day))
      .map((d) => ({ day: d.day as string, sales: num(d.sales), count: num(d.count) })),
    customers: {
      namedBuyers: num(cu.namedBuyers),
      returning: num(cu.returning),
      newBuyers: num(cu.newBuyers),
      topThreeSharePercent: numOrNull(cu.topThreeSharePercent),
    },
    inquiries: {
      received: num(q.received),
      becameSales: num(q.becameSales),
      stillWaiting: num(q.stillWaiting),
      conversionPercent: numOrNull(q.conversionPercent),
    },
  };
}

// ── The AI's answer ──────────────────────────────────────────────────────────

export type ReportAdvice = {
  headline: string;
  goingWell: string[];
  needsAttention: string[];
  advice: string[];
  doFirst: string;
};

function text(v: unknown, max: number): string {
  return typeof v === "string" ? v.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";
}
function list(v: unknown, items: number, max: number): string[] {
  return Array.isArray(v) ? v.map((x) => text(x, max)).filter(Boolean).slice(0, items) : [];
}

/** Keeps only the expected fields, with length limits. `null` if there is no usable headline. */
export function coerceAdvice(raw: unknown): ReportAdvice | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const headline = text(r.headline, 200);
  if (!headline) return null;
  return {
    headline,
    goingWell: list(r.going_well ?? r.goingWell, 5, 300),
    needsAttention: list(r.needs_attention ?? r.needsAttention, 5, 300),
    advice: list(r.advice, 6, 300),
    doFirst: text(r.do_first ?? r.doFirst, 300),
  };
}
