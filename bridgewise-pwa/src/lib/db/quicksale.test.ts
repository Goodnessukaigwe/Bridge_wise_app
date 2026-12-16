import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isWalkInName } from "@/lib/ai/identity";
import { db, todayDateKey } from "@/lib/db/dexie";
import { createProduct, updateSku } from "@/lib/db/products";
import { addCustomerToSale, commitConfirmedOrder, createPendingOrder, processReturn, recordQuickSale } from "@/lib/db/transactions";
import { buildSaleLines, summarise } from "@/lib/stats/productStats";
import { orderLinesText } from "@/lib/stock/model";

const TODAY = todayDateKey();

beforeEach(async () => {
  await db.delete();
  await db.open();
});
afterEach(async () => {
  await db.delete();
});

const stock = async (id: string) => (await db.inventory.get(id))!.stock_qty;
const counts = async () => ({
  orders: await db.orders.count(),
  ledger: await db.ledger_entries.count(),
  customers: await db.customers.count(),
});

describe("quick sale", () => {
  it("sells a counted product down to zero, and the next tap is refused", async () => {
    const [oil] = await createProduct({ name: "Palm oil", price: 700, cost: 500, qty: 3 });
    const sale = await recordQuickSale([{ kind: "product", product_id: oil.sku_id, quantity: 3 }]);
    expect(sale).toMatchObject({ ok: true, created: true, total: 2100 });
    expect(await stock(oil.sku_id)).toBe(0);
    const before = await counts();
    const again = await recordQuickSale([{ kind: "product", product_id: oil.sku_id, quantity: 1 }]);
    expect(again).toMatchObject({ ok: false, reason: "out_of_stock", sku_id: oil.sku_id });
    expect(await counts()).toEqual(before); // nothing saved
    expect(await stock(oil.sku_id)).toBe(0); // never below zero
  });

  it("books the same ledger entry and capital and profit split as any other sale", async () => {
    const [oil] = await createProduct({ name: "Palm oil", price: 700, cost: 500, qty: 10 });
    const sale = await recordQuickSale([{ kind: "product", product_id: oil.sku_id, quantity: 4 }]);
    if (!sale.ok) throw new Error("not ok");
    const [e] = await db.ledger_entries.where("entry_type").equals("SALE").toArray();
    expect(e).toMatchObject({ entry_type: "SALE", date_key: TODAY, ref_order_id: sale.order_id, gross_amount: 2800, capital_portion: 2000, net_profit_portion: 800 });
    expect(await db.daily_statements.get(TODAY)).toMatchObject({ total_sales: 2800, protected_capital: 2000, net_profit: 800 });
    const o = (await db.orders.get(sale.order_id))!;
    expect(o).toMatchObject({ status: "CONFIRMED_SALE", ledger_committed: true, source: "quick_sale", customer_name: "Walk-in sale" });
    expect(o.order_id).toMatch(/^WalkIn_\d{4}-\d{2}-\d{2}_Ord\d{3}$/);
    expect(o.customer_id).toBeUndefined();
  });

  it("creates no customer record, and walk-in sales never look like a customer", async () => {
    const [oil] = await createProduct({ name: "Palm oil", price: 700, qty: 10 });
    await recordQuickSale([{ kind: "product", product_id: oil.sku_id, quantity: 1 }]);
    await recordQuickSale([{ kind: "product", product_id: oil.sku_id, quantity: 2 }]);
    expect(await db.customers.count()).toBe(0);
    expect(isWalkInName("Walk-in sale")).toBe(true);
    expect(isWalkInName("Walk-in / Inquiry #004")).toBe(true);
    expect(isWalkInName("Walk-in Wendy")).toBe(false);
  });

  it("a product with types sells the chosen type only", async () => {
    const recs = await createProduct({ name: "Chanel bag", price: 30000, types: [{ label: "Black", qty: 2 }, { label: "Red", qty: 1 }] });
    const black = recs.find((r) => r.type_label === "Black")!;
    const red = recs.find((r) => r.type_label === "Red")!;
    const sale = await recordQuickSale([{ kind: "product", product_id: black.sku_id, quantity: 1 }]);
    if (!sale.ok) throw new Error("x");
    expect((await db.orders.get(sale.order_id))!.items[0].product_name).toBe("Chanel bag (Black)");
    expect(await stock(black.sku_id)).toBe(1);
    expect(await stock(red.sku_id)).toBe(1);
  });

  it("a menu item and a product that is not counted never block and change no stock", async () => {
    const [soup] = await createProduct({ name: "Jollof", kind: "menu", price: 2500, cost: 1200 });
    const [loose] = await createProduct({ name: "Loose", price: 300 });
    const sale = await recordQuickSale([{ kind: "product", product_id: soup.sku_id, quantity: 40 }, { kind: "product", product_id: loose.sku_id, quantity: 7 }]);
    expect(sale).toMatchObject({ ok: true, total: 40 * 2500 + 7 * 300 });
    expect(await stock(soup.sku_id)).toBeNull();
    expect(await stock(loose.sku_id)).toBeNull();
  });

  it("a product with no price needs a price for this sale, then sells at it", async () => {
    const [p] = await createProduct({ name: "Zobo", qty: 5 });
    expect(await recordQuickSale([{ kind: "product", product_id: p.sku_id, quantity: 1 }])).toMatchObject({ ok: false, reason: "amount_needed" });
    expect(await stock(p.sku_id)).toBe(5);
    const sale = await recordQuickSale([{ kind: "product", product_id: p.sku_id, quantity: 2, unit_price: 500 }]);
    expect(sale).toMatchObject({ ok: true, total: 1000 });
    // 'Use this price from now on' saves it on the product.
    await updateSku({ sku_id: p.sku_id, unit_selling_price: 500 });
    expect(await recordQuickSale([{ kind: "product", product_id: p.sku_id, quantity: 1 }])).toMatchObject({ ok: true, total: 500 });
  });

  it("changing the price for one sale does not change the product's price", async () => {
    const [p] = await createProduct({ name: "Palm oil", price: 700, cost: 500, qty: 5 });
    await recordQuickSale([{ kind: "product", product_id: p.sku_id, quantity: 1, unit_price: 600 }]);
    expect((await db.inventory.get(p.sku_id))!.unit_selling_price).toBe(700);
    expect((await db.ledger_entries.toArray())[0].gross_amount).toBe(600);
  });

  it("'Other item' records the amount with no cost, flagged as an unknown cost", async () => {
    const sale = await recordQuickSale([{ kind: "other", amount: 1500, note: "Delivery" }]);
    if (!sale.ok) throw new Error("x");
    const o = (await db.orders.get(sale.order_id))!;
    expect(o.items[0]).toMatchObject({ product_id: "", product_name: "Delivery", unit_selling_price: 1500, unit_cost_price: null, quantity: 1 });
    expect((await db.ledger_entries.toArray())[0]).toMatchObject({ gross_amount: 1500, capital_portion: 0, net_profit_portion: 1500 });
    const lines = buildSaleLines(await db.ledger_entries.toArray(), await db.orders.toArray(), await db.inventory.toArray());
    expect(summarise(lines, "month", TODAY).missingCost).toContain("Delivery");
    expect((await recordQuickSale([{ kind: "other", amount: 0 }])).ok).toBe(false);
    expect((await recordQuickSale([{ kind: "other", amount: -5 }])).ok).toBe(false);
  });

  it("a mixed basket is one sale with one ledger entry", async () => {
    const [oil] = await createProduct({ name: "Palm oil", price: 700, cost: 500, qty: 10 });
    const [soup] = await createProduct({ name: "Jollof", kind: "menu", price: 2500, cost: 1200 });
    const sale = await recordQuickSale([
      { kind: "product", product_id: oil.sku_id, quantity: 2 },
      { kind: "product", product_id: soup.sku_id, quantity: 1 },
      { kind: "other", amount: 500, note: "Bag" },
    ]);
    if (!sale.ok) throw new Error("x");
    expect(sale.total).toBe(1400 + 2500 + 500);
    expect(await db.ledger_entries.where("entry_type").equals("SALE").count()).toBe(1);
    const o = (await db.orders.get(sale.order_id))!;
    expect(orderLinesText(o)).toBe("2× Palm oil, 1× Jollof, 1× Bag");
    expect(await stock(oil.sku_id)).toBe(8);
  });

  it("is atomic: if one line runs short, nothing is deducted, ordered or booked", async () => {
    const [a] = await createProduct({ name: "A", price: 100, cost: 40, qty: 5 });
    const [b] = await createProduct({ name: "B", price: 100, cost: 40, qty: 1 });
    const before = await counts();
    const r = await recordQuickSale([{ kind: "product", product_id: a.sku_id, quantity: 2 }, { kind: "product", product_id: b.sku_id, quantity: 2 }]);
    expect(r).toMatchObject({ ok: false, reason: "out_of_stock", sku_id: b.sku_id });
    expect(await stock(a.sku_id)).toBe(5);
    expect(await stock(b.sku_id)).toBe(1);
    expect(await counts()).toEqual(before);
    expect(await db.daily_statements.count()).toBe(0);
  });

  it("a double tap with the same basket key makes one sale, and stock goes down once", async () => {
    const [oil] = await createProduct({ name: "Palm oil", price: 700, cost: 500, qty: 10 });
    const line = [{ kind: "product" as const, product_id: oil.sku_id, quantity: 2 }];
    const [one, two] = await Promise.all([recordQuickSale(line, { key: "basket-1" }), recordQuickSale(line, { key: "basket-1" })]);
    expect(one.ok && two.ok).toBe(true);
    expect(await db.orders.count()).toBe(1);
    expect(await db.ledger_entries.where("entry_type").equals("SALE").count()).toBe(1);
    expect(await db.payments.count()).toBe(1); // paid once, not twice
    expect(await stock(oil.sku_id)).toBe(8);
    // A new basket is a new sale.
    await recordQuickSale(line, { key: "basket-2" });
    expect(await db.orders.count()).toBe(2);
    expect(await stock(oil.sku_id)).toBe(6);
  });

  it("undo uses the existing return: stock comes back, the ledger is reversed, the record stays", async () => {
    const [oil] = await createProduct({ name: "Palm oil", price: 700, cost: 500, qty: 10 });
    const sale = await recordQuickSale([{ kind: "product", product_id: oil.sku_id, quantity: 4 }]);
    if (!sale.ok) throw new Error("x");
    expect(await stock(oil.sku_id)).toBe(6);
    expect((await processReturn(sale.order_id)).ok).toBe(true);
    expect(await stock(oil.sku_id)).toBe(10);
    const o = (await db.orders.get(sale.order_id))!;
    expect(o.status).toBe("REFUNDED"); // kept, never deleted
    expect(await db.orders.count()).toBe(1);
    const rows = await db.ledger_entries.toArray();
    // The sale, the return, and the money coming in and going back out.
    expect(rows.map((r) => r.entry_type).sort()).toEqual(["PAYMENT", "PAYMENT", "RETURN", "SALE"]);
    expect((await db.payments.toArray()).map((p) => p.amount).sort((a, b) => a - b)).toEqual([-2800, 2800]);
    expect(await db.daily_statements.get(TODAY)).toMatchObject({ total_sales: 0, protected_capital: 0, net_profit: 0 });
    // Undoing twice does nothing more.
    expect(await processReturn(sale.order_id)).toMatchObject({ outcome: "noop", reason: "already_refunded" });
    expect(await stock(oil.sku_id)).toBe(10);
  });

  it("the Pocket Statement matches the sales taken", async () => {
    const [oil] = await createProduct({ name: "Palm oil", price: 700, cost: 500, qty: 100 });
    for (let i = 0; i < 5; i += 1) await recordQuickSale([{ kind: "product", product_id: oil.sku_id, quantity: i + 1 }]);
    const st = (await db.daily_statements.get(TODAY))!;
    expect(st.total_sales).toBe(15 * 700);
    expect(st.protected_capital).toBe(15 * 500);
    expect(st.net_profit).toBe(15 * 200);
  });

  it("adding a customer afterwards uses the usual matching; adding nothing creates nothing", async () => {
    const [oil] = await createProduct({ name: "Palm oil", price: 700, qty: 10 });
    const sale = await recordQuickSale([{ kind: "product", product_id: oil.sku_id, quantity: 1 }]);
    if (!sale.ok) throw new Error("x");
    expect(await addCustomerToSale(sale.order_id, {})).toEqual({ ok: true });
    expect(await db.customers.count()).toBe(0);
    const r = await addCustomerToSale(sale.order_id, { name: "Chioma", phone: "0803 123 4567" });
    expect(r.ok).toBe(true);
    expect(await db.customers.count()).toBe(1);
    const o = (await db.orders.get(sale.order_id))!;
    expect(o).toMatchObject({ customer_name: "Chioma", source: "quick_sale", status: "CONFIRMED_SALE" });
    expect(o.customer_id).toBeTruthy();
    // The same person again matches by phone, so there is still one customer.
    const second = await recordQuickSale([{ kind: "product", product_id: oil.sku_id, quantity: 1 }]);
    if (!second.ok) throw new Error("x");
    await addCustomerToSale(second.order_id, { name: "Chioma N", phone: "2348031234567" });
    expect(await db.customers.count()).toBe(1);
    // It only works on quick sales.
    const normal = await createPendingOrder({ customer_name: "Ada", items: [], total_amount: 100 });
    expect((await addCustomerToSale(normal.order_id, { name: "Hacker" })).ok).toBe(false);
  });

  it("phone only attaches no new customer", async () => {
    const [oil] = await createProduct({ name: "Palm oil", price: 700, qty: 10 });
    const sale = await recordQuickSale([{ kind: "product", product_id: oil.sku_id, quantity: 1 }]);
    if (!sale.ok) throw new Error("x");
    await addCustomerToSale(sale.order_id, { phone: "08031234567" });
    expect(await db.customers.count()).toBe(0);
    expect((await db.orders.get(sale.order_id))!.customer_phone).toBe("08031234567");
  });

  it("normal orders still confirm exactly as before", async () => {
    const [oil] = await createProduct({ name: "Palm oil", price: 700, cost: 500, qty: 10 });
    const o = await createPendingOrder({ customer_name: "Ada", items: [{ product_id: oil.sku_id, quantity: 3 }] });
    expect((await commitConfirmedOrder(o.order_id)).ok).toBe(true);
    expect(await commitConfirmedOrder(o.order_id)).toMatchObject({ outcome: "noop", reason: "already_committed" });
    expect(await stock(oil.sku_id)).toBe(7);
    expect(await db.customers.count()).toBe(1); // a normal order still makes its customer
  });

  it("an empty basket and bad numbers are refused", async () => {
    const [oil] = await createProduct({ name: "Palm oil", price: 700, qty: 10 });
    expect(await recordQuickSale([])).toMatchObject({ ok: false, reason: "empty" });
    expect(await recordQuickSale([{ kind: "product", product_id: oil.sku_id, quantity: 0 }])).toMatchObject({ ok: false, reason: "bad_input" });
    expect(await recordQuickSale([{ kind: "product", product_id: oil.sku_id, quantity: 1.5 }])).toMatchObject({ ok: false, reason: "bad_input" });
  });
});
