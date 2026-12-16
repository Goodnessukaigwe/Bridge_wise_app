import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db/dexie";
import { confirmOnOrderDay, returnOnOrderDay } from "@/lib/db/testUtils";
import {
  addType,
  createProduct,
  createSku,
  moveIntoProduct,
  removeProduct,
  removeSkus,
  removeType,
  updateSku,
} from "@/lib/db/products";
import {
  commitRestock,
  createPendingOrder,
  updatePendingOrder,
} from "@/lib/db/transactions";
import { buildSaleLines, summarise } from "@/lib/stats/productStats";
import { groupProducts, healthOf, orderAmount } from "@/lib/stock/model";

const D = "2026-11-16";

beforeEach(async () => {
  await db.delete();
  await db.open();
});
afterEach(async () => {
  await db.delete();
});

const sku = (id: string) => db.inventory.get(id);

describe("no required fields", () => {
  it("a completely blank product is saved as 'Unnamed product', not counted, no prices", async () => {
    const [p] = await createProduct({});
    expect(p.display_name).toBe("Unnamed product");
    expect(p.stock_qty).toBeNull();
    expect(p.unit_cost_price).toBeNull();
    expect(p.unit_selling_price).toBeNull();
    expect(healthOf(p)).toBeNull();
    // Saving a second blank one does not collide.
    const [q] = await createProduct({});
    expect(q.sku_id).not.toBe(p.sku_id);
  });

  it("the older single-record API accepts blanks too", async () => {
    const s = await createSku({});
    expect(s.stock_qty).toBeNull();
    expect(s.display_name).toBe("Unnamed product");
  });

  it("a blank order is a pending inquiry with a walk-in name and no items", async () => {
    const o = await createPendingOrder({ date_key: D });
    expect(o.status).toBe("PENDING_INQUIRY");
    expect(o.ledger_committed).toBe(false);
    expect(o.customer_name).toMatch(/^Walk-in \/ Inquiry #\d{3}$/);
    expect(o.items).toEqual([]);
    expect(orderAmount(o)).toBeNull();
  });

  it("only checks the format of numbers that were typed", async () => {
    await expect(createProduct({ price: -5 })).rejects.toThrow(/numbers only/i);
    await expect(createProduct({ qty: 2.5 })).rejects.toThrow(/whole number/i);
    await expect(createProduct({ price: null, qty: null, cost: null })).resolves.toHaveLength(1);
  });

  it("partly filled product: price only", async () => {
    const [p] = await createProduct({ name: "Zobo", price: 500 });
    expect(p.unit_selling_price).toBe(500);
    expect(p.unit_cost_price).toBeNull();
    expect(p.stock_qty).toBeNull();
  });
});

describe("Confirm Sale with missing values", () => {
  it("uncounted stock never deducts and never blocks", async () => {
    const [p] = await createProduct({ name: "Wig", price: 20000, cost: 12000 });
    const o = await createPendingOrder({ items: [{ product_id: p.sku_id, quantity: 3 }], date_key: D });
    const r = await confirmOnOrderDay(o.order_id);
    expect(r.ok && r.outcome).toBe("committed");
    expect((await sku(p.sku_id))!.stock_qty).toBeNull();
    const [e] = await db.ledger_entries.toArray();
    expect(e.gross_amount).toBe(60000);
    expect(e.net_profit_portion).toBe(24000);
  });

  it("missing cost counts as ₦0 in the capital split and is flagged", async () => {
    const [p] = await createProduct({ name: "Bag", price: 5000, qty: 5 });
    const o = await createPendingOrder({ items: [{ product_id: p.sku_id, quantity: 2 }], date_key: D });
    await confirmOnOrderDay(o.order_id);
    const [e] = await db.ledger_entries.toArray();
    expect(e.capital_portion).toBe(0);
    expect(e.net_profit_portion).toBe(10000);
    const entries = await db.ledger_entries.toArray();
    const lines = buildSaleLines(entries, await db.orders.toArray(), await db.inventory.toArray());
    expect(lines[0].costMissing).toBe(true);
    expect(summarise(lines, "month", D).missingCost).toContain("Bag");
    expect((await sku(p.sku_id))!.stock_qty).toBe(3);
  });

  it("missing price and no total: asks for the amount, records nothing", async () => {
    const [p] = await createProduct({ name: "Shoe", qty: 4 });
    const o = await createPendingOrder({ items: [{ product_id: p.sku_id, quantity: 1 }], date_key: D });
    const r = await confirmOnOrderDay(o.order_id);
    expect(r).toMatchObject({ ok: false, outcome: "aborted", reason: "amount_needed" });
    expect(await db.ledger_entries.count()).toBe(0);
    expect((await sku(p.sku_id))!.stock_qty).toBe(4); // nothing deducted
    expect((await db.orders.get(o.order_id))!.ledger_committed).toBe(false);
  });

  it("a typed total makes an unpriced order confirmable, and is idempotent", async () => {
    const [p] = await createProduct({ name: "Shoe", qty: 4 });
    const o = await createPendingOrder({ items: [{ product_id: p.sku_id, quantity: 1 }], date_key: D });
    await updatePendingOrder({ order_id: o.order_id, total_amount: 9000 });
    expect((await confirmOnOrderDay(o.order_id)).ok).toBe(true);
    expect(await confirmOnOrderDay(o.order_id)).toMatchObject({ outcome: "noop", reason: "already_committed" });
    const sales = await db.ledger_entries.where("entry_type").equals("SALE").toArray();
    expect(sales).toHaveLength(1);
    expect(sales[0].gross_amount).toBe(9000);
    expect((await sku(p.sku_id))!.stock_qty).toBe(3); // taken once, not twice
  });

  it("an amount-only order with no items can be sold", async () => {
    const o = await createPendingOrder({ total_amount: 3500, date_key: D });
    expect((await confirmOnOrderDay(o.order_id)).ok).toBe(true);
    expect((await db.ledger_entries.toArray())[0].gross_amount).toBe(3500);
  });

  it("a ₦0 total is not a sale", async () => {
    const o = await createPendingOrder({ total_amount: 0, date_key: D });
    expect(await confirmOnOrderDay(o.order_id)).toMatchObject({ ok: false, reason: "amount_needed" });
    expect(await db.ledger_entries.count()).toBe(0);
  });

  it("a menu item records the sale and profit but changes no stock", async () => {
    const [m] = await createProduct({ name: "Jollof", kind: "menu", price: 2500, cost: 1200 });
    expect(m.stock_qty).toBeNull();
    const o = await createPendingOrder({ items: [{ product_id: m.sku_id, quantity: 4 }], date_key: D });
    await confirmOnOrderDay(o.order_id);
    expect((await sku(m.sku_id))!.stock_qty).toBeNull();
    const [e] = await db.ledger_entries.toArray();
    expect(e.gross_amount).toBe(10000);
    expect(e.net_profit_portion).toBe(5200);
  });

  it("a counted product at 0 still blocks, atomically", async () => {
    const [a] = await createProduct({ name: "A", price: 100, qty: 5 });
    const [b] = await createProduct({ name: "B", price: 100, qty: 0 });
    const o = await createPendingOrder({
      items: [
        { product_id: a.sku_id, quantity: 1 },
        { product_id: b.sku_id, quantity: 1 },
      ],
      date_key: D,
    });
    expect(await confirmOnOrderDay(o.order_id)).toMatchObject({ ok: false, reason: "out_of_stock", sku_id: b.sku_id });
    expect((await sku(a.sku_id))!.stock_qty).toBe(5); // nothing partly deducted
    expect(await db.ledger_entries.count()).toBe(0);
  });

  it("a counted product with too little stock aborts, one with enough goes below no zero", async () => {
    const [a] = await createProduct({ name: "A", price: 100, qty: 2 });
    const o = await createPendingOrder({ items: [{ product_id: a.sku_id, quantity: 3 }], date_key: D });
    expect((await confirmOnOrderDay(o.order_id)).ok).toBe(false);
    expect((await sku(a.sku_id))!.stock_qty).toBe(2);
  });

  it("a type is its own stock record and shows as 'Chanel bag (Black)'", async () => {
    const recs = await createProduct({
      name: "Chanel bag",
      price: 30000,
      types: [
        { label: "Black", qty: 3, cost: 18000 },
        { label: "Red", qty: 0 },
      ],
    });
    const black = recs.find((r) => r.type_label === "Black")!;
    const red = recs.find((r) => r.type_label === "Red")!;
    expect(black.display_name).toBe("Chanel bag (Black)");
    expect(black.group_id).toBe(red.group_id);
    // product-level price pre-fills every type
    expect(red.unit_selling_price).toBe(30000);
    const o = await createPendingOrder({ items: [{ product_id: black.sku_id, quantity: 2 }], date_key: D });
    expect(o.items[0].product_name).toBe("Chanel bag (Black)");
    await confirmOnOrderDay(o.order_id);
    expect((await sku(black.sku_id))!.stock_qty).toBe(1);
    expect((await sku(red.sku_id))!.stock_qty).toBe(0); // other type untouched
    // Red at 0 still blocks.
    const o2 = await createPendingOrder({ items: [{ product_id: red.sku_id, quantity: 1 }], date_key: D });
    expect((await confirmOnOrderDay(o2.order_id)).ok).toBe(false);
    // One card per product with total left and an attention pill.
    const [g] = groupProducts(await db.inventory.toArray());
    expect(g.name).toBe("Chanel bag");
    expect(g.totalLeft).toBe(1);
    expect(g.out).toBe(1);
  });

  it("a line whose product was deleted is recorded by name and price, with no stock change", async () => {
    const [p] = await createProduct({ name: "Old", price: 1000, qty: 5 });
    const o = await createPendingOrder({ items: [{ product_id: p.sku_id, quantity: 2 }], date_key: D });
    await db.inventory.delete(p.sku_id); // gone completely
    expect((await confirmOnOrderDay(o.order_id)).ok).toBe(true);
    expect((await db.ledger_entries.toArray())[0].gross_amount).toBe(2000);
  });

  it("return gives back only what the sale took", async () => {
    const [counted] = await createProduct({ name: "C", price: 100, qty: 5 });
    const [loose] = await createProduct({ name: "L", price: 100 }); // not counted at sale time
    const o = await createPendingOrder({
      items: [
        { product_id: counted.sku_id, quantity: 2 },
        { product_id: loose.sku_id, quantity: 1 },
      ],
      date_key: D,
    });
    await confirmOnOrderDay(o.order_id);
    // L starts counting after the sale.
    await updateSku({ sku_id: loose.sku_id, start_count: 10 });
    await returnOnOrderDay(o.order_id);
    expect((await sku(counted.sku_id))!.stock_qty).toBe(5);
    expect((await sku(loose.sku_id))!.stock_qty).toBe(10); // not inflated
    expect(await returnOnOrderDay(o.order_id)).toMatchObject({ outcome: "noop", reason: "already_refunded" });
  });

  it("return reverses a typed total exactly", async () => {
    const o = await createPendingOrder({ total_amount: 4000, date_key: D });
    await confirmOnOrderDay(o.order_id);
    await returnOnOrderDay(o.order_id);
    const st = await db.daily_statements.get(D);
    expect(st!.total_sales).toBe(0);
    expect(st!.net_profit).toBe(0);
  });
});

describe("stock counts and restock", () => {
  it("entering a number later starts counting from it", async () => {
    const [p] = await createProduct({ name: "X" });
    await updateSku({ sku_id: p.sku_id, start_count: 7 });
    expect((await sku(p.sku_id))!.stock_qty).toBe(7);
    // A later edit cannot overwrite a live count.
    await updateSku({ sku_id: p.sku_id, start_count: 99 });
    expect((await sku(p.sku_id))!.stock_qty).toBe(7);
  });

  it("restock on an uncounted product starts counting; per type; menu is refused", async () => {
    const recs = await createProduct({ name: "Tee", types: [{ label: "S" }, { label: "L", qty: 2 }] });
    const s = recs.find((r) => r.type_label === "S")!;
    const l = recs.find((r) => r.type_label === "L")!;
    await commitRestock({ sku_id: s.sku_id, qty: 6, total_cost: 3000 });
    expect((await sku(s.sku_id))!.stock_qty).toBe(6);
    expect((await sku(s.sku_id))!.unit_cost_price).toBe(500); // fills the missing cost
    expect((await sku(l.sku_id))!.stock_qty).toBe(2);
    const [m] = await createProduct({ name: "Soup", kind: "menu" });
    await expect(commitRestock({ sku_id: m.sku_id, qty: 1 })).rejects.toThrow(/menu/i);
  });

  it("restock with nothing typed does nothing", async () => {
    const [p] = await createProduct({ name: "Q", qty: 1 });
    expect((await commitRestock({ sku_id: p.sku_id })).qty).toBe(0);
    expect(await db.ledger_entries.count()).toBe(0);
  });
});

describe("delete products", () => {
  it("never used: deleted for good", async () => {
    const [p] = await createProduct({ name: "Fresh", qty: 1 });
    expect(await removeSkus([p.sku_id])).toEqual({ removed: 1, kept: 0 });
    expect(await sku(p.sku_id)).toBeUndefined();
  });

  it("used in an order: hidden, record kept, history still correct", async () => {
    const [p] = await createProduct({ name: "Seller", price: 2000, cost: 1000, qty: 5 });
    const o = await createPendingOrder({ customer_name: "Ada", items: [{ product_id: p.sku_id, quantity: 2 }], date_key: D });
    await confirmOnOrderDay(o.order_id);
    expect(await removeProduct(p.sku_id)).toEqual({ removed: 0, kept: 1 });
    const rec = await sku(p.sku_id);
    expect(rec?.archived).toBe(true);
    // Hidden from the picker list, but the old order and the statement are intact.
    expect(groupProducts(await db.inventory.toArray())).toHaveLength(0);
    const order = await db.orders.get(o.order_id);
    expect(order!.items[0].product_name).toBe("Seller");
    const st = await db.daily_statements.get(D);
    expect(st!.total_sales).toBe(4000);
    expect(st!.net_profit).toBe(2000);
    // And the sale can still be returned.
    expect((await returnOnOrderDay(o.order_id)).ok).toBe(true);
  });

  it("a pending order for a removed product keeps its name and price and can be confirmed", async () => {
    const [p] = await createProduct({ name: "Gone", price: 800, cost: 300, qty: 9 });
    const o = await createPendingOrder({ items: [{ product_id: p.sku_id, quantity: 2 }], date_key: D });
    await removeProduct(p.sku_id); // pending order counts as history → archived
    expect(o.items[0].product_name).toBe("Gone");
    expect((await confirmOnOrderDay(o.order_id)).ok).toBe(true);
    expect((await db.ledger_entries.toArray())[0].gross_amount).toBe(1600);
    expect((await sku(p.sku_id))!.stock_qty).toBe(9); // removed product: no stock change
  });

  it("deleting a type removes only that type; deleting a product removes all types", async () => {
    const recs = await createProduct({ name: "Cap", types: [{ label: "A" }, { label: "B" }, { label: "C" }] });
    await removeType(recs[0].sku_id);
    expect(groupProducts(await db.inventory.toArray())[0].items).toHaveLength(2);
    await removeProduct(recs[1].group_id!);
    expect(await db.inventory.count()).toBe(0);
  });

  it("deletions leave a tombstone for sync, archives sync as updates", async () => {
    const [gone] = await createProduct({ name: "Gone" });
    await db.sync_outbox.clear();
    await removeSkus([gone.sku_id]);
    const entry = await db.sync_outbox.get(`inventory:${gone.sku_id}`);
    expect(entry?.op).toBe("delete");
    const [kept] = await createProduct({ name: "Kept", price: 100, qty: 3 });
    const o = await createPendingOrder({ items: [{ product_id: kept.sku_id, quantity: 1 }], date_key: D });
    await confirmOnOrderDay(o.order_id);
    await db.sync_outbox.clear();
    await removeSkus([kept.sku_id]);
    expect((await db.sync_outbox.get(`inventory:${kept.sku_id}`))?.op).toBe("put");
  });
});

describe("types: add, group existing, rename", () => {
  it("adds a type to a single product, which becomes its first type", async () => {
    const [p] = await createProduct({ name: "Scarf", price: 1500, qty: 4 });
    const t = await addType(p.sku_id, { label: "Blue", qty: 2 });
    const g = groupProducts(await db.inventory.toArray())[0];
    expect(g.hasTypes).toBe(true);
    expect(g.items).toHaveLength(2);
    expect(t.display_name).toBe("Scarf (Blue)");
    // The original record kept its id, so old orders stay linked.
    expect(g.items.some((s) => s.sku_id === p.sku_id)).toBe(true);
  });

  it("moves an existing product into another, keeping ids, counts and history", async () => {
    const [a] = await createProduct({ name: "Bag", price: 100, qty: 3 });
    const [b] = await createProduct({ name: "Bag Black", price: 100, qty: 5 });
    const o = await createPendingOrder({ items: [{ product_id: b.sku_id, quantity: 1 }], date_key: D });
    await confirmOnOrderDay(o.order_id);
    const moved = await moveIntoProduct(b.sku_id, { key: a.sku_id }, "Black");
    expect(moved.sku_id).toBe(b.sku_id);
    expect(moved.stock_qty).toBe(4);
    const groups = groupProducts(await db.inventory.toArray());
    expect(groups).toHaveLength(1);
    expect(groups[0].name).toBe("Bag");
    expect(groups[0].totalLeft).toBe(7);
    // Old order text is unchanged.
    expect((await db.orders.get(o.order_id))!.items[0].product_name).toBe("Bag Black");
  });

  it("renaming a product renames every type's full name", async () => {
    const recs = await createProduct({ name: "Hat", types: [{ label: "Red" }, { label: "Blue" }] });
    await updateSku({ sku_id: recs[0].sku_id, name: "Cap" });
    const names = (await db.inventory.toArray()).map((s) => s.display_name).sort();
    expect(names).toEqual(["Cap (Blue)", "Cap (Red)"]);
  });

  it("product dashboard groups totals by product with types underneath", async () => {
    const recs = await createProduct({
      name: "Dress",
      price: 1000,
      cost: 400,
      types: [
        { label: "S", qty: 5 },
        { label: "M", qty: 5 },
      ],
    });
    for (const r of recs) {
      const o = await createPendingOrder({ items: [{ product_id: r.sku_id, quantity: 1 }], date_key: D });
      await confirmOnOrderDay(o.order_id);
    }
    const lines = buildSaleLines(await db.ledger_entries.toArray(), await db.orders.toArray(), await db.inventory.toArray());
    const s = summarise(lines, "month", D);
    expect(s.rows).toHaveLength(1);
    expect(s.rows[0].name).toBe("Dress");
    expect(s.rows[0].units).toBe(2);
    expect(s.rows[0].types.map((t) => t.label).sort()).toEqual(["M", "S"]);
  });
});

describe("older data keeps working (no database version change)", () => {
  it("a record saved before these changes is a counted product and behaves as before", async () => {
    // Exactly the shape older versions wrote: no kind, group, archived or stock_taken.
    await db.inventory.put({
      sku_id: "Black_Shoes_Size42",
      display_name: "Black Shoes Size 42",
      stock_qty: 3,
      low_stock_threshold: 4,
      unit_cost_price: 8000,
      unit_selling_price: 15000,
      status_color: "YELLOW",
    });
    await db.orders.put({
      order_id: "Chi_2026-11-16_Ord001",
      customer_name: "Chi",
      items: [{ product_id: "Black_Shoes_Size42", product_name: "Black Shoes Size 42", quantity: 2, unit_cost_price: 8000, unit_selling_price: 15000 }],
      delivery_address: "",
      status: "PENDING_INQUIRY",
      ledger_committed: false,
      capture_method: "manual",
      date_key: D,
      seq: 1,
    });
    expect((await confirmOnOrderDay("Chi_2026-11-16_Ord001")).ok).toBe(true);
    expect((await sku("Black_Shoes_Size42"))!.stock_qty).toBe(1);
    // A sale that has no stock_taken marks still returns its stock.
    await db.orders.update("Chi_2026-11-16_Ord001", {
      items: [{ product_id: "Black_Shoes_Size42", product_name: "Black Shoes Size 42", quantity: 2, unit_cost_price: 8000, unit_selling_price: 15000 }],
    });
    await returnOnOrderDay("Chi_2026-11-16_Ord001");
    expect((await sku("Black_Shoes_Size42"))!.stock_qty).toBe(3);
    expect(groupProducts(await db.inventory.toArray())[0].name).toBe("Black Shoes Size 42");
  });
});

describe("money is booked on the day it comes in", () => {
  it("an order started yesterday and paid today shows in today's balance, not yesterday's", async () => {
    const { commitConfirmedOrder } = await import("@/lib/db/transactions");
    const { todayDateKey } = await import("@/lib/db/dexie");
    const { shiftDateKey } = await import("@/lib/stats/productStats");
    const { moneyFor, rangeFor } = await import("@/lib/money/periods");
    const today = todayDateKey();
    const yesterday = shiftDateKey(today, -1);
    const [p] = await createProduct({ name: "Late payer", price: 1000, cost: 400, qty: 5 });
    const o = await createPendingOrder({ items: [{ product_id: p.sku_id, quantity: 2 }], date_key: yesterday });
    await commitConfirmedOrder(o.order_id); // today, by default
    // Sold, but nothing received yet: the sale shows, the keep and profit wait for the money.
    expect(await db.daily_statements.get(today)).toMatchObject({ total_sales: 2000, protected_capital: 0, net_profit: 0 });
    const { addPayment } = await import("@/lib/db/payments");
    await addPayment({ order_id: o.order_id, amount: 2000, method: "cash", paid_at: today });
    const st = await db.daily_statements.get(today);
    expect(st).toMatchObject({ total_sales: 2000, protected_capital: 800, net_profit: 1200 });
    expect(await db.daily_statements.get(yesterday)).toBeUndefined();
    // The Money tab's Day view agrees with Home.
    const ledger = await db.ledger_entries.toArray();
    expect(moneyFor(ledger, rangeFor("day", today, today, yesterday)).total).toBe(2000);
    expect(moneyFor(ledger, rangeFor("day", yesterday, today, yesterday)).total).toBe(0);
    // Marking it sold again changes nothing.
    await commitConfirmedOrder(o.order_id);
    expect((await db.daily_statements.get(today))!.total_sales).toBe(2000);
  });

  it("a return takes the money off the day it is returned", async () => {
    const { commitConfirmedOrder, processReturn } = await import("@/lib/db/transactions");
    const { todayDateKey } = await import("@/lib/db/dexie");
    const { shiftDateKey } = await import("@/lib/stats/productStats");
    const today = todayDateKey();
    const yesterday = shiftDateKey(today, -1);
    const [p] = await createProduct({ name: "Back", price: 500, cost: 200, qty: 5 });
    const o = await createPendingOrder({ items: [{ product_id: p.sku_id, quantity: 1 }], date_key: yesterday });
    await commitConfirmedOrder(o.order_id, { date_key: yesterday });
    await processReturn(o.order_id);
    expect((await db.daily_statements.get(yesterday))!.total_sales).toBe(500);
    expect((await db.daily_statements.get(today))!.total_sales).toBe(-500);
    // Over all time the sale and the return cancel out.
    const rows = await db.daily_statements.toArray();
    expect(rows.reduce((s, r) => s + r.total_sales, 0)).toBe(0);
  });
});
