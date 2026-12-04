import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { confirmOnOrderDay } from "@/lib/db/testUtils";
import { db, todayDateKey } from "@/lib/db/dexie";
import { createProduct } from "@/lib/db/products";
import { createPendingOrder, recordQuickSale } from "@/lib/db/transactions";
import { computeReport } from "@/lib/report/compute";
import { leftToAdd, rankGroups } from "@/lib/sell/rank";
import { groupProducts } from "@/lib/stock/model";

beforeEach(async () => {
  await db.delete();
  await db.open();
});
afterEach(async () => {
  await db.delete();
});

describe("tile order", () => {
  it("most sold first, then most recent, then A to Z, never sold last", async () => {
    const [a] = await createProduct({ name: "Apple", price: 100, qty: 100 });
    const [b] = await createProduct({ name: "Banana", price: 100, qty: 100 });
    const [c] = await createProduct({ name: "Cherry", price: 100, qty: 100 });
    await createProduct({ name: "Date", price: 100, qty: 100 });
    await recordQuickSale([{ kind: "product", product_id: c.sku_id, quantity: 5 }]);
    await recordQuickSale([{ kind: "product", product_id: b.sku_id, quantity: 2 }]);
    await recordQuickSale([{ kind: "product", product_id: a.sku_id, quantity: 2 }]);
    const skus = await db.inventory.toArray();
    const ranked = rankGroups(groupProducts(skus), await db.orders.toArray(), skus);
    expect(ranked.map((g) => g.name)).toEqual(["Cherry", "Apple", "Banana", "Date"]);
  });

  it("how many can still be added", () => {
    expect(leftToAdd(3, 1)).toBe(2);
    expect(leftToAdd(3, 5)).toBe(0);
    expect(leftToAdd(null, 50)).toBeNull();
  });
});

describe("quick sales in the rest of the app", () => {
  it("do not count as customers or enquiries in the business report", async () => {
    const [oil] = await createProduct({ name: "Palm oil", price: 700, cost: 500, qty: 100 });
    const today = todayDateKey();
    for (let i = 0; i < 6; i += 1) await recordQuickSale([{ kind: "product", product_id: oil.sku_id, quantity: 1 }]);
    const o = await createPendingOrder({ customer_name: "Ada", items: [{ product_id: oil.sku_id, quantity: 1 }], date_key: today });
    await confirmOnOrderDay(o.order_id);
    const n = computeReport({
      today,
      period: "last30",
      ledger: await db.ledger_entries.toArray(),
      orders: await db.orders.toArray(),
      skus: await db.inventory.toArray(),
    });
    expect(n.totals.salesCount).toBe(7); // they are sales like any other
    expect(n.totals.sales).toBe(7 * 700);
    expect(n.customers.buyers).toBe(1); // only Ada is a customer
    expect(n.customers.walkInSales).toBe(6);
    expect(n.inquiries.received).toBe(1); // only Ada's order was an enquiry
    expect(n.bestByUnits[0]).toMatchObject({ name: "Palm oil", units: 7 });
  });
});
