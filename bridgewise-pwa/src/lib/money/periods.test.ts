import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db/dexie";
import { confirmOnOrderDay, returnOnOrderDay } from "@/lib/db/testUtils";
import { createProduct } from "@/lib/db/products";
import { commitExpense, createPendingOrder } from "@/lib/db/transactions";
import {
  canGoBack,
  canGoForward,
  chartFor,
  expenseList,
  firstDay,
  keepByProduct,
  moneyFor,
  periodLabel,
  rangeFor,
  salesList,
  shiftAnchor,
  weekSoFar,
} from "@/lib/money/periods";
import { weekWords } from "@/components/home/HomeScreen";

const TODAY = "2026-12-02"; // a Wednesday

beforeEach(async () => {
  await db.delete();
  await db.open();
});
afterEach(async () => {
  await db.delete();
});

async function sell(day: string, skuId: string, qty: number, who = "Ada", at?: number, total?: number) {
  const o = await createPendingOrder({
    customer_name: who,
    items: skuId ? [{ product_id: skuId, quantity: qty }] : [],
    total_amount: total ?? null,
    date_key: day,
  });
  await confirmOnOrderDay(o.order_id);
  if (at !== undefined) {
    const e = (await db.ledger_entries.toArray()).find((x) => x.ref_order_id === o.order_id && x.entry_type === "SALE")!;
    await db.ledger_entries.update(e.txn_id, { created_at: at });
  }
  return o;
}

async function seed() {
  const [oil] = await createProduct({ name: "Palm oil", price: 700, cost: 500, qty: 500 });
  const [bag] = await createProduct({ name: "Handbag", price: 15000, cost: 10700, qty: 20 });
  const at = (d: string, h: number) => new Date(`${d}T${String(h).padStart(2, "0")}:15:00`).getTime();
  await sell("2026-12-02", oil.sku_id, 10, "Ada", at("2026-12-02", 9));
  await sell("2026-12-02", bag.sku_id, 1, "Grace", at("2026-12-02", 16));
  await sell("2026-12-01", oil.sku_id, 20, "Ada", at("2026-12-01", 11));
  await sell("2026-11-30", bag.sku_id, 2, "Bisi", at("2026-11-30", 14));
  await sell("2026-11-24", oil.sku_id, 5, "Grace", at("2026-11-24", 10));
  await sell("2026-10-05", bag.sku_id, 1, "Ada", at("2026-10-05", 12));
  await commitExpense({ amount: 1000, category: "Fuel", date_key: "2026-12-02" });
  return { oil, bag };
}

const all = () => db.ledger_entries.toArray();

describe("periods and arrows", () => {
  it("week runs Monday to Sunday, month the whole month, all time from the first record", () => {
    expect(rangeFor("day", "2026-12-02", TODAY, "2026-10-05")).toEqual({ from: "2026-12-02", to: "2026-12-02", days: 1 });
    expect(rangeFor("week", "2026-12-02", TODAY, "2026-10-05")).toEqual({ from: "2026-11-30", to: "2026-12-06", days: 7 });
    expect(rangeFor("month", "2026-12-02", TODAY, "2026-10-05")).toEqual({ from: "2026-12-01", to: "2026-12-31", days: 31 });
    expect(rangeFor("all", "2026-12-02", TODAY, "2026-10-05")).toEqual({ from: "2026-10-05", to: "2026-12-02", days: 59 });
  });

  it("arrows move one period and stop at today and at the first record", () => {
    expect(shiftAnchor("day", TODAY, -1)).toBe("2026-12-01");
    expect(shiftAnchor("week", TODAY, -1)).toBe("2026-11-25");
    expect(shiftAnchor("month", TODAY, -1)).toBe("2026-11-01");
    expect(shiftAnchor("month", "2026-01-01", -1)).toBe("2025-12-01");
    expect(shiftAnchor("all", TODAY, -1)).toBe(TODAY);
    const first = "2026-10-05";
    expect(canGoForward("day", TODAY, TODAY, first)).toBe(false);
    expect(canGoForward("day", "2026-12-01", TODAY, first)).toBe(true);
    expect(canGoForward("week", TODAY, TODAY, first)).toBe(false); // this week holds today
    expect(canGoForward("month", "2026-11-01", TODAY, first)).toBe(true);
    expect(canGoBack("day", first, TODAY, first)).toBe(false);
    expect(canGoBack("day", TODAY, TODAY, first)).toBe(true);
    expect(canGoBack("all", TODAY, TODAY, first)).toBe(false);
    expect(canGoForward("all", TODAY, TODAY, first)).toBe(false);
  });

  it("labels say which dates are shown", () => {
    const first = "2026-03-03";
    expect(periodLabel("day", TODAY, TODAY, first)).toMatch(/^Today, Wed,? 2 Dec/);
    expect(periodLabel("day", "2026-12-01", TODAY, first)).toMatch(/^Yesterday, Tue,? 1 Dec/);
    expect(periodLabel("day", "2026-11-20", TODAY, first)).toMatch(/Fri,? 20 Nov 2026/);
    expect(periodLabel("week", TODAY, TODAY, first)).toBe("This week, 30 Nov to 6 Dec");
    expect(periodLabel("week", "2026-11-25", TODAY, first)).toBe("Last week, 23 to 29 Nov");
    expect(periodLabel("month", TODAY, TODAY, first)).toBe("This month, December 2026");
    expect(periodLabel("month", "2026-11-01", TODAY, first)).toBe("November 2026");
    expect(periodLabel("all", TODAY, TODAY, first)).toBe("All time, since 3 Mar 2026");
  });
});

describe("the three numbers always add up", () => {
  it("keep for restock + profit + expenses = total balance, for every period", async () => {
    await seed();
    const ledger = await all();
    const first = firstDay(ledger, await db.orders.toArray(), TODAY);
    for (const p of ["day", "week", "month", "all"] as const) {
      const n = moneyFor(ledger, rangeFor(p, TODAY, TODAY, first));
      expect(n.keep + n.profit + n.expenses).toBe(n.total);
    }
    const day = moneyFor(ledger, rangeFor("day", TODAY, TODAY, first));
    expect(day.total).toBe(10 * 700 + 15000);
    expect(day.keep).toBe(10 * 500 + 10700);
    expect(day.expenses).toBe(1000);
    expect(day.profit).toBe(day.total - day.keep - 1000);
  });

  it("matches the Pocket Statement day by day", async () => {
    await seed();
    const ledger = await all();
    const first = firstDay(ledger, await db.orders.toArray(), TODAY);
    const all_ = moneyFor(ledger, rangeFor("all", TODAY, TODAY, first));
    const rows = await db.daily_statements.toArray();
    expect(all_.total).toBe(rows.reduce((s, r) => s + r.total_sales, 0));
    expect(all_.keep).toBe(rows.reduce((s, r) => s + r.protected_capital, 0));
    expect(all_.profit).toBe(rows.reduce((s, r) => s + r.net_profit, 0));
  });

  it("a returned sale leaves every number", async () => {
    const { oil } = await seed();
    const o = await sell("2026-12-02", oil.sku_id, 4, "Zed");
    const ledger0 = await all();
    const first = firstDay(ledger0, await db.orders.toArray(), TODAY);
    const before = moneyFor(ledger0, rangeFor("day", TODAY, TODAY, first));
    await returnOnOrderDay(o.order_id);
    const after = moneyFor(await all(), rangeFor("day", TODAY, TODAY, first));
    expect(after.total).toBe(before.total - 2800);
    expect(after.keep + after.profit + after.expenses).toBe(after.total);
  });
});

describe("where this came from", () => {
  it("the sales list adds up to the total balance, and keep-by-product to keep for restock", async () => {
    const { oil, bag } = await seed();
    // An order with a typed total and one with no items.
    await sell("2026-12-02", oil.sku_id, 3, "Typed", undefined, 5000);
    await sell("2026-12-02", "", 0, "Amount only", undefined, 800);
    void bag;
    const ledger = await all();
    const orders = await db.orders.toArray();
    const skus = await db.inventory.toArray();
    const first = firstDay(ledger, orders, TODAY);
    for (const p of ["day", "week", "all"] as const) {
      const r = rangeFor(p, TODAY, TODAY, first);
      const n = moneyFor(ledger, r);
      expect(salesList(ledger, orders, r).reduce((s, x) => s + x.amount, 0)).toBe(n.total);
      const keep = keepByProduct(ledger, orders, skus, r).reduce((s, x) => s + x.keep, 0);
      // Amount-only sales have no goods, so they keep ₦0.
      expect(Math.round(keep)).toBe(Math.round(n.keep));
    }
  });

  it("lists expenses for the profit page", async () => {
    await seed();
    const ledger = await all();
    const first = firstDay(ledger, await db.orders.toArray(), TODAY);
    const e = expenseList(ledger, rangeFor("day", TODAY, TODAY, first));
    expect(e).toEqual([{ id: expect.any(String), label: "Fuel", amount: 1000 }]);
  });
});

describe("charts", () => {
  it("day: by hour, week: by day, month: by week, all: by month, all adding up to the sales", async () => {
    await seed();
    const ledger = await all();
    const first = firstDay(ledger, await db.orders.toArray(), TODAY);
    const total = (v: number[]) => v.reduce((a, b) => a + b, 0);
    const day = chartFor("day", rangeFor("day", TODAY, TODAY, first), ledger, TODAY);
    expect(day.title).toBe("By hour");
    expect(total(day.values)).toBe(22000);
    expect(day.values[9 - 8]).toBe(7000); // 9am
    expect(day.values[16 - 8]).toBe(15000); // 4pm
    const week = chartFor("week", rangeFor("week", TODAY, TODAY, first), ledger, TODAY);
    expect(week.labels).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
    expect(week.values[2]).toBe(22000); // Wednesday
    expect(week.highlight).toBe(2); // today
    const month = chartFor("month", rangeFor("month", TODAY, TODAY, first), ledger, TODAY);
    expect(month.title).toBe("By week");
    expect(total(month.values)).toBe(22000 + 14000);
    const allT = chartFor("all", rangeFor("all", TODAY, TODAY, first), ledger, TODAY);
    expect(allT.title).toBe("By month");
    expect(allT.labels).toEqual(["Oct", "Nov", "Dec"]);
    expect(total(allT.values)).toBe(moneyFor(ledger, rangeFor("all", TODAY, TODAY, first)).total);
  });
});

describe("home: this week against last week", () => {
  it("compares the same days and says it in plain words", async () => {
    await seed();
    const w = weekSoFar(await all(), TODAY);
    // Mon 30 Nov to Wed 2 Dec, against Mon 23 to Wed 25 Nov.
    expect(w.thisWeek).toBe(10 * 700 + 15000 + 20 * 700 + 2 * 15000);
    expect(w.lastWeek).toBe(5 * 700);
    expect(w.change).toBe(w.thisWeek - w.lastWeek);
    expect(weekWords(w.thisWeek, w.lastWeek)).toMatch(/more than the same days last week$/);
    expect(weekWords(0, 0)).toBe("No sales yet this week");
    expect(weekWords(1000, 1000)).toBe("Same as the same days last week");
    expect(weekWords(1000, 3500)).toBe("₦2,500 less than the same days last week");
  });
});
