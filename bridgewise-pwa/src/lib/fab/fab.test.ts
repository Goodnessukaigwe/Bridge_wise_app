import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db, todayDateKey } from "@/lib/db/dexie";
import { commitExpense } from "@/lib/db/transactions";
import { expenseList, firstDay, moneyFor, rangeFor } from "@/lib/money/periods";
import { FAB_ACTION_BY_TAB, FAB_INFO, fabVisible } from "@/lib/fab/config";

describe("what the green button does on each page", () => {
  it("Orders and Home start an order, Stock adds a product, Money adds an expense, Sell has none", () => {
    expect(FAB_ACTION_BY_TAB).toEqual({ home: "new_order", order: "new_order", stock: "add_product", statement: "add_expense", sell: null });
    expect(FAB_INFO.new_order).toEqual({ label: "New order", name: "New order" });
    expect(FAB_INFO.add_product.name).toBe("Add product");
    expect(FAB_INFO.add_expense.label).toBe("Add expense");
  });

  it("is hidden with no action, with anything open over the page, and while typing", () => {
    const base = { action: "new_order" as const, screenOpen: false, dialogOpen: false, typing: false };
    expect(fabVisible(base)).toBe(true);
    expect(fabVisible({ ...base, action: null })).toBe(false); // the Sell screen
    expect(fabVisible({ ...base, screenOpen: true })).toBe(false); // customers, account, assistant
    expect(fabVisible({ ...base, dialogOpen: true })).toBe(false); // any form or sheet
    expect(fabVisible({ ...base, typing: true })).toBe(false); // keyboard open
    expect(fabVisible({ ...base, action: "add_expense" })).toBe(true);
  });
});

describe("Add expense", () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
  });
  afterEach(async () => {
    await db.delete();
  });

  it("saves a normal expense that shows in the Pocket Statement and the Money numbers", async () => {
    const today = todayDateKey();
    await commitExpense({ amount: 5000, category: "Fuel" });
    const st = await db.daily_statements.get(today);
    expect(st).toMatchObject({ total_expenses: 5000, net_profit: -5000 });
    const ledger = await db.ledger_entries.toArray();
    expect(ledger[0]).toMatchObject({ entry_type: "EXPENSE", category: "Fuel", gross_amount: 5000 });
    const first = firstDay(ledger, [], today);
    expect(moneyFor(ledger, rangeFor("day", today, today, first)).expenses).toBe(5000);
    expect(expenseList(ledger, rangeFor("day", today, today, first))).toEqual([{ id: expect.any(String), label: "Fuel", amount: 5000 }]);
  });

  it("both details are optional: what it was for alone, or the amount alone, still saves", async () => {
    await commitExpense({ amount: 0, category: "Data" });
    await commitExpense({ amount: 1200 });
    const rows = await db.ledger_entries.toArray();
    expect(rows.map((r) => r.gross_amount).sort((a, b) => a - b)).toEqual([0, 1200]);
    expect((await db.daily_statements.get(todayDateKey()))!.total_expenses).toBe(1200);
  });

  it("refuses a bad number", async () => {
    await expect(commitExpense({ amount: -5 })).rejects.toThrow(/0 or more/);
    await expect(commitExpense({ amount: Number.NaN })).rejects.toThrow();
    expect(await db.ledger_entries.count()).toBe(0);
  });
});
