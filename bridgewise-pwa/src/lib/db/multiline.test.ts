import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { matchParsedLines } from "@/lib/ai/skuMatch";
import { coerceParseResult } from "@/lib/ai/coerceParse";
import { PARSE_SYSTEM_INSTRUCTION } from "@/lib/ai/prompts";
import { db, todayDateKey } from "@/lib/db/dexie";
import { searchCustomers } from "@/lib/db/customerSearch";
import { createProduct } from "@/lib/db/products";
import {
  applyParseToPendingOrder,
  cancelOrArchiveOrder,
  commitConfirmedOrder,
  createLinkOrder,
  createPendingDraft,
  createPendingOrder,
  processReturn,
  recordQuickSale,
  updatePendingOrder,
} from "@/lib/db/transactions";
import { addToBasket, basketFromOrder, basketTotal, isPartlyReturned, itemCount, newLineId, shortageText, stockShortages, summariseLines } from "@/lib/orders/lines";
import { receiptShareText } from "@/lib/receipt/helpers";
import { buildSaleLines, summarise } from "@/lib/stats/productStats";
import { orderAmount, orderCost, linesMissingCost } from "@/lib/stock/model";
import { paymentDetailsMessage } from "@/lib/pay/accounts";
import type { Order, Sku } from "@/types/bridgewise";

beforeEach(async () => {
  await db.delete();
  await db.open();
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await db.delete();
});

const stock = async (id: string) => (await db.inventory.get(id))!.stock_qty;
const snapshot = async () => ({
  orders: await db.orders.toArray(),
  inventory: await db.inventory.toArray(),
  ledger: await db.ledger_entries.toArray(),
  statements: await db.daily_statements.toArray(),
});

/** Jollof, Chicken (with a cost) and Zobo (no cost), plus a menu item. */
async function shop() {
  const [jollof] = await createProduct({ name: "Jollof rice", price: 1500, cost: 900, qty: 10 });
  const [chicken] = await createProduct({ name: "Chicken", price: 2500, cost: 1800, qty: 5 });
  const [zobo] = await createProduct({ name: "Zobo", price: 500, qty: 20 }); // no cost
  const [cake] = await createProduct({ name: "Cake slice", kind: "menu", price: 1000, cost: 400 });
  return { jollof, chicken, zobo, cake };
}

describe("an order with several lines", () => {
  it("is one order with three lines, one customer and one id", async () => {
    const { jollof, chicken, zobo } = await shop();
    const o = await createPendingOrder({
      customer_name: "Chioma",
      items: [
        { product_id: jollof.sku_id, quantity: 2 },
        { product_id: chicken.sku_id, quantity: 1 },
        { product_id: zobo.sku_id, quantity: 3 },
      ],
    });
    expect(await db.orders.count()).toBe(1);
    expect(o.items).toHaveLength(3);
    expect(o.items.map((l) => l.quantity)).toEqual([2, 1, 3]);
    expect(o.items.every((l) => !!l.line_id)).toBe(true);
    expect(o.order_id).toMatch(/Chioma/);
    expect(orderAmount(o)).toBe(2 * 1500 + 2500 + 3 * 500);
    expect(itemCount(o)).toBe(6);
    expect(summariseLines(o.items, 2)).toBe("Jollof rice x2, Chicken x1 +1 more");
    expect(await db.customers.count()).toBe(1);
  });

  it("the same product added twice becomes one line with the quantities added", async () => {
    const { jollof } = await shop();
    const o = await createPendingOrder({ customer_name: "Ada", items: [{ product_id: jollof.sku_id, quantity: 2 }, { product_id: jollof.sku_id, quantity: 3 }] });
    expect(o.items).toHaveLength(1);
    expect(o.items[0].quantity).toBe(5);
    // And in the basket on screen.
    const line = { line_id: newLineId(), product_id: jollof.sku_id, product_name: "Jollof rice", quantity: 1, unit_price: 1500 };
    const basket = addToBasket(addToBasket([], line), { ...line, line_id: newLineId(), quantity: 2 });
    expect(basket).toHaveLength(1);
    expect(basket[0].quantity).toBe(3);
    expect(basketTotal(basket)).toBe(4500);
  });

  it("can be edited while pending: change a quantity and a price, add a line, remove a line", async () => {
    const { jollof, chicken, zobo } = await shop();
    const o = await createPendingOrder({ customer_name: "Ada", items: [{ product_id: jollof.sku_id, quantity: 2 }, { product_id: chicken.sku_id, quantity: 1 }] });
    const basket = basketFromOrder(o);
    const edited = [
      { ...basket[0], quantity: 4, unit_price: 1400 }, // quantity and price
      { line_id: newLineId(), product_id: zobo.sku_id, product_name: "Zobo", quantity: 2, unit_price: 500 }, // a new line; chicken removed
    ];
    const r = await updatePendingOrder({
      order_id: o.order_id,
      items: edited.map((l) => ({ line_id: l.line_id, product_id: l.product_id, product_name: l.product_name, quantity: l.quantity, unit_price: l.unit_price })),
    });
    expect(r.outcome).toBe("updated");
    const after = (await db.orders.get(o.order_id))!;
    expect(after.items.map((l) => [l.product_name, l.quantity, l.unit_selling_price])).toEqual([["Jollof rice", 4, 1400], ["Zobo", 2, 500]]);
    expect(after.order_id).toBe(o.order_id);
    expect(after.removed_line_ids).toContain(o.items[1].line_id);
    // Nothing moved in stock or money.
    expect(await stock(jollof.sku_id)).toBe(10);
    expect(await db.ledger_entries.count()).toBe(0);
  });

  it("an order with no lines can still be saved as a pending inquiry, but cannot be confirmed", async () => {
    const o = await createPendingOrder({ customer_name: "Ada" });
    expect(o.items).toHaveLength(0);
    expect(o.status).toBe("PENDING_INQUIRY");
    expect(await commitConfirmedOrder(o.order_id)).toMatchObject({ ok: false, reason: "amount_needed" });
    expect(await db.ledger_entries.count()).toBe(0);
  });

  it("a confirmed order is not edited", async () => {
    const { jollof } = await shop();
    const o = await createPendingOrder({ customer_name: "Ada", items: [{ product_id: jollof.sku_id, quantity: 1 }] });
    await commitConfirmedOrder(o.order_id);
    const r = await updatePendingOrder({ order_id: o.order_id, items: [{ product_id: jollof.sku_id, quantity: 9 }] });
    expect(r).toMatchObject({ outcome: "noop", reason: "already_committed" });
    expect((await db.orders.get(o.order_id))!.items[0].quantity).toBe(1);
  });
});

describe("Confirm Sale on many lines", () => {
  it("takes stock for every counted line, leaves menu items alone, and writes one ledger entry from the lines", async () => {
    const { jollof, chicken, zobo, cake } = await shop();
    const o = await createPendingOrder({
      customer_name: "Chioma",
      items: [
        { product_id: jollof.sku_id, quantity: 2 },
        { product_id: chicken.sku_id, quantity: 1 },
        { product_id: zobo.sku_id, quantity: 3 },
        { product_id: cake.sku_id, quantity: 2 },
      ],
    });
    const r = await commitConfirmedOrder(o.order_id);
    expect(r).toMatchObject({ ok: true, outcome: "committed" });
    expect(await stock(jollof.sku_id)).toBe(8);
    expect(await stock(chicken.sku_id)).toBe(4);
    expect(await stock(zobo.sku_id)).toBe(17);
    const entries = await db.ledger_entries.where("entry_type").equals("SALE").toArray();
    expect(entries).toHaveLength(1);
    const sale = 2 * 1500 + 2500 + 3 * 500 + 2 * 1000;
    // Capital is quantity x cost for each line. Zobo has no cost, so it counts as ₦0.
    const capital = 2 * 900 + 1800 + 0 + 2 * 400;
    expect(entries[0]).toMatchObject({ entry_type: "SALE", gross_amount: sale, capital_portion: capital, net_profit_portion: sale - capital });
    expect(entries[0].txn_id).toMatch(/SALE/);
    // Sold but not paid yet: the sale shows, nothing is counted as kept or profit.
    expect(await db.daily_statements.get(todayDateKey())).toMatchObject({ total_sales: sale, protected_capital: 0, net_profit: 0 });
    const { addPayment } = await import("@/lib/db/payments");
    await addPayment({ order_id: o.order_id, amount: sale, method: "cash" });
    const st = (await db.daily_statements.get(todayDateKey()))!;
    expect(st).toMatchObject({ total_sales: sale, protected_capital: capital, net_profit: sale - capital });
    const done = (await db.orders.get(o.order_id))!;
    expect(done.status).toBe("CONFIRMED_SALE");
    expect(done.items.map((l) => l.stock_taken)).toEqual([true, true, true, false]);
    expect(linesMissingCost(done)).toEqual(["Zobo"]);
    expect(orderCost(done)).toBe(capital);
  });

  it("aborts the whole order, and changes nothing, if any one line is short", async () => {
    const { jollof, chicken, zobo } = await shop();
    const o = await createPendingOrder({
      customer_name: "Chioma",
      items: [
        { product_id: jollof.sku_id, quantity: 2 },
        { product_id: chicken.sku_id, quantity: 6 }, // only 5 in stock
        { product_id: zobo.sku_id, quantity: 3 },
      ],
    });
    const before = await snapshot();
    const r = await commitConfirmedOrder(o.order_id);
    expect(r).toMatchObject({ ok: false, outcome: "aborted", reason: "out_of_stock", sku_id: chicken.sku_id });
    expect(await snapshot()).toEqual(before);
    expect(await stock(jollof.sku_id)).toBe(10);
    expect(await stock(zobo.sku_id)).toBe(20);
    expect(await db.ledger_entries.count()).toBe(0);
    expect(stockShortages(o.items, await db.inventory.toArray()).map(shortageText)).toEqual(["Not enough Chicken in stock (5 left, you need 6)"]);
  });

  it("adds up the same product on more than one line before checking stock", async () => {
    const { chicken } = await shop(); // 5 in stock
    // Two lines for the same product at different prices stay separate lines.
    const o = await createPendingOrder({ customer_name: "Ada", items: [{ product_id: chicken.sku_id, quantity: 3, unit_price: 2500 }, { product_id: chicken.sku_id, quantity: 3, unit_price: 2000 }] });
    expect(o.items).toHaveLength(2);
    const before = await snapshot();
    expect(await commitConfirmedOrder(o.order_id)).toMatchObject({ ok: false, reason: "out_of_stock" }); // 3 + 3 = 6 > 5
    expect(await snapshot()).toEqual(before);
    expect(stockShortages(o.items, await db.inventory.toArray()).map(shortageText)).toEqual(["Not enough Chicken in stock (5 left, you need 6)"]);
    const ok = await createPendingOrder({ customer_name: "Bola", items: [{ product_id: chicken.sku_id, quantity: 3, unit_price: 2500 }, { product_id: chicken.sku_id, quantity: 2, unit_price: 2000 }] });
    expect(await commitConfirmedOrder(ok.order_id)).toMatchObject({ ok: true, outcome: "committed" });
    expect(await stock(chicken.sku_id)).toBe(0); // 3 + 2 taken together
  });

  it("confirming the same order twice does nothing the second time", async () => {
    const { jollof, chicken } = await shop();
    const o = await createPendingOrder({ customer_name: "Ada", items: [{ product_id: jollof.sku_id, quantity: 2 }, { product_id: chicken.sku_id, quantity: 1 }] });
    await commitConfirmedOrder(o.order_id);
    const before = await snapshot();
    expect(await commitConfirmedOrder(o.order_id)).toMatchObject({ ok: true, outcome: "noop", reason: "already_committed" });
    expect(await snapshot()).toEqual(before);
  });

  it("cancelling a pending order touches no stock or money", async () => {
    const { jollof, chicken } = await shop();
    const o = await createPendingOrder({ customer_name: "Ada", items: [{ product_id: jollof.sku_id, quantity: 2 }, { product_id: chicken.sku_id, quantity: 1 }] });
    const before = await snapshot();
    await cancelOrArchiveOrder(o.order_id);
    const after = await snapshot();
    expect(after.inventory).toEqual(before.inventory);
    expect(after.ledger).toEqual([]);
    expect((await db.orders.get(o.order_id))!.status).toBe("CANCELLED");
  });

  it("Quick Sell makes one order with many lines through the same Confirm Sale", async () => {
    const { jollof, chicken, zobo } = await shop();
    const r = await recordQuickSale([
      { kind: "product", product_id: jollof.sku_id, quantity: 2 },
      { kind: "product", product_id: chicken.sku_id, quantity: 1 },
      { kind: "product", product_id: zobo.sku_id, quantity: 3 },
    ]);
    expect(r.ok).toBe(true);
    expect(await db.orders.count()).toBe(1);
    expect((await db.orders.toArray())[0].items).toHaveLength(3);
    expect(await db.ledger_entries.where("entry_type").equals("SALE").count()).toBe(1);
  });
});

describe("returns on many lines", () => {
  async function sold() {
    const s = await shop();
    const o = await createPendingOrder({
      customer_name: "Chioma",
      items: [
        { product_id: s.jollof.sku_id, quantity: 4 }, // 1500 each, cost 900
        { product_id: s.chicken.sku_id, quantity: 2 }, // 2500 each, cost 1800
        { product_id: s.cake.sku_id, quantity: 1 }, // menu 1000, cost 400
      ],
    });
    await commitConfirmedOrder(o.order_id);
    return { ...s, id: o.order_id };
  }
  const sale = 4 * 1500 + 2 * 2500 + 1000; // 12000

  it("the whole order goes back: stock restored, money reversed, status REFUNDED", async () => {
    const s = await sold();
    expect(await processReturn(s.id)).toMatchObject({ ok: true, outcome: "refunded" });
    expect(await stock(s.jollof.sku_id)).toBe(10);
    expect(await stock(s.chicken.sku_id)).toBe(5);
    const st = (await db.daily_statements.get(todayDateKey()))!;
    expect(st).toMatchObject({ total_sales: 0, net_profit: 0, protected_capital: 0 });
    expect((await db.orders.get(s.id))!.status).toBe("REFUNDED");
    expect(await processReturn(s.id)).toMatchObject({ outcome: "noop", reason: "already_refunded" });
  });

  it("a part return gives back only the chosen lines and units, and the order stays a sold order", async () => {
    const s = await sold();
    const r = await processReturn(s.id, { lines: [{ index: 0, quantity: 1 }, { index: 1, quantity: 2 }] });
    expect(r).toMatchObject({ ok: true, outcome: "part_returned" });
    expect(await stock(s.jollof.sku_id)).toBe(10 - 4 + 1);
    expect(await stock(s.chicken.sku_id)).toBe(5);
    const o = (await db.orders.get(s.id))!;
    expect(o.status).toBe("CONFIRMED_SALE");
    expect(isPartlyReturned(o)).toBe(true);
    expect(o.items.map((l) => l.returned_qty ?? 0)).toEqual([1, 2, 0]);
    const ret = (await db.ledger_entries.toArray()).filter((e) => e.entry_type === "RETURN");
    expect(ret).toHaveLength(1);
    // The share of the sale for 1 jollof and 2 chicken, and their cost.
    expect(ret[0].gross_amount).toBe(1500 + 2 * 2500);
    expect(ret[0].capital_portion).toBe(900 + 2 * 1800);
    const st = (await db.daily_statements.get(todayDateKey()))!;
    expect(st.total_sales).toBe(sale - (1500 + 5000));
    // The product report no longer counts the returned units.
    const lines = buildSaleLines(await db.ledger_entries.toArray(), await db.orders.toArray(), await db.inventory.toArray());
    expect(lines.find((l) => l.name === "Jollof rice")!.qty).toBe(3);
    expect(lines.find((l) => l.name === "Chicken")).toBeUndefined();
  });

  it("returns the rest later; the money ends at exactly zero and the order becomes REFUNDED", async () => {
    const s = await sold();
    await processReturn(s.id, { lines: [{ index: 0, quantity: 3 }] });
    await processReturn(s.id, { lines: [{ index: 1, quantity: 1 }] });
    expect((await db.orders.get(s.id))!.status).toBe("CONFIRMED_SALE");
    expect(await processReturn(s.id)).toMatchObject({ ok: true, outcome: "refunded" }); // everything left
    const st = (await db.daily_statements.get(todayDateKey()))!;
    expect(st).toMatchObject({ total_sales: 0, net_profit: 0, protected_capital: 0 });
    expect(await stock(s.jollof.sku_id)).toBe(10);
    expect(await stock(s.chicken.sku_id)).toBe(5);
    expect((await db.orders.get(s.id))!.status).toBe("REFUNDED");
  });

  it("will not give back more than was sold, or the same units twice", async () => {
    const s = await sold();
    const before = await snapshot();
    expect(await processReturn(s.id, { lines: [{ index: 0, quantity: 5 }] })).toMatchObject({ ok: false, reason: "bad_quantity" });
    expect(await processReturn(s.id, { lines: [{ index: 9, quantity: 1 }] })).toMatchObject({ ok: false, reason: "bad_quantity" });
    expect(await processReturn(s.id, { lines: [{ index: 0, quantity: 0 }] })).toMatchObject({ ok: false, reason: "bad_quantity" });
    expect(await snapshot()).toEqual(before);
    await processReturn(s.id, { lines: [{ index: 0, quantity: 4 }] });
    expect(await processReturn(s.id, { lines: [{ index: 0, quantity: 1 }] })).toMatchObject({ ok: false, reason: "bad_quantity" });
  });

  it("menu lines never change stock on a return, and a pending order cannot be returned", async () => {
    const s = await sold();
    await processReturn(s.id, { lines: [{ index: 2, quantity: 1 }] });
    expect(await stock(s.cake.sku_id)).toBeNull();
    const pending = await createPendingOrder({ customer_name: "Ada", items: [{ product_id: s.jollof.sku_id, quantity: 1 }] });
    expect(await processReturn(pending.order_id)).toMatchObject({ outcome: "noop", reason: "not_committed" });
  });
});

describe("old single-item orders", () => {
  it("still read, display, confirm and return exactly as before", async () => {
    const [oil] = await createProduct({ name: "Palm oil", price: 700, cost: 500, qty: 10 });
    // An order as older versions stored it: one line, no line id, no type, no flags.
    const legacy: Order = {
      order_id: "Ada_2026-11-01_1",
      customer_name: "Ada",
      items: [{ product_id: oil.sku_id, product_name: "Palm oil", quantity: 2, unit_cost_price: 500, unit_selling_price: 700 }],
      delivery_address: "",
      status: "PENDING_INQUIRY",
      ledger_committed: false,
      capture_method: "manual",
      date_key: todayDateKey(),
      seq: 1,
    };
    await db.orders.add(legacy);
    expect(orderAmount(legacy)).toBe(1400);
    expect(summariseLines(legacy.items)).toBe("Palm oil x2");
    expect(basketFromOrder(legacy)[0].line_id).toBe(`${oil.sku_id}|palm oil`); // a steady identity for an older line
    expect(await commitConfirmedOrder(legacy.order_id)).toMatchObject({ ok: true, outcome: "committed" });
    expect(await stock(oil.sku_id)).toBe(8);
    expect(await processReturn(legacy.order_id)).toMatchObject({ ok: true, outcome: "refunded" });
    expect(await stock(oil.sku_id)).toBe(10);
    expect((await db.daily_statements.get(todayDateKey()))!.total_sales).toBe(0);
  });

  it("an older line can be part returned too", async () => {
    const [oil] = await createProduct({ name: "Palm oil", price: 700, cost: 500, qty: 10 });
    await db.orders.add({
      order_id: "Ada_2026-11-01_2",
      customer_name: "Ada",
      items: [{ product_id: oil.sku_id, product_name: "Palm oil", quantity: 4, unit_cost_price: 500, unit_selling_price: 700 }],
      delivery_address: "",
      status: "PENDING_INQUIRY",
      ledger_committed: false,
      capture_method: "manual",
      date_key: todayDateKey(),
      seq: 2,
    } as Order);
    await commitConfirmedOrder("Ada_2026-11-01_2");
    expect(await processReturn("Ada_2026-11-01_2", { lines: [{ index: 0, quantity: 1 }] })).toMatchObject({ outcome: "part_returned" });
    expect(await stock(oil.sku_id)).toBe(7);
    expect((await db.daily_statements.get(todayDateKey()))!.total_sales).toBe(3 * 700);
  });
});

describe("reading a message with several items", () => {
  const skus = async () => (await db.inventory.toArray()) as Sku[];

  it("one message gives one order with a line for each thing asked for, and nothing is dropped", async () => {
    const { jollof, chicken, zobo } = await shop();
    const parsed = coerceParseResult(
      { kind: "order", customer_name: "Chioma", delivery_address: "", items: [{ product_name: "jollof", quantity: 2 }, { product_name: "chicken", quantity: 1 }, { product_name: "zobo", quantity: 3 }, { product_name: "plantain", quantity: 1 }] },
      "clipboard",
    );
    expect(parsed.items).toHaveLength(4);
    const lines = matchParsedLines(parsed.items, await skus());
    expect(lines).toHaveLength(4);
    expect(lines.slice(0, 3)).toEqual([
      { product_id: jollof.sku_id, quantity: 2 },
      { product_id: chicken.sku_id, quantity: 1 },
      { product_id: zobo.sku_id, quantity: 3 },
    ]);
    expect(lines[3]).toEqual({ product_name: "plantain", quantity: 1, unmatched: true });
  });

  it("an unmatched line stays visible as 'Not matched'; the order sells on the priced lines and the unmatched line adds ₦0", async () => {
    const { jollof } = await shop();
    const draft = await createPendingDraft({ raw_text: "Chioma wants 2 jollof and 1 plantain", capture_method: "clipboard" });
    await applyParseToPendingOrder(draft.order_id, {
      kind: "order",
      capture_method: "clipboard",
      customer_name: "Chioma",
      delivery_address: "",
      items: [
        { product_id: "", product_name: "jollof", quantity: 2, unit_cost_price: 0, unit_selling_price: 0 },
        { product_id: "", product_name: "plantain", quantity: 1, unit_cost_price: 0, unit_selling_price: 0 },
      ],
      intent_classification: "INQUIRY",
      payment_signal_detected: false,
      status: "PENDING_INQUIRY",
      ledger_committed: false,
    });
    const o = (await db.orders.get(draft.order_id))!;
    expect(o.items).toHaveLength(2);
    expect(o.items[0].product_id).toBe(jollof.sku_id);
    expect(o.items[1]).toMatchObject({ product_name: "plantain", product_id: "", unmatched: true });
    expect(await commitConfirmedOrder(o.order_id)).toMatchObject({ ok: true, outcome: "committed" }); // the jollof line has a price; the other adds ₦0
    expect(await stock(jollof.sku_id)).toBe(8);
  });

  it("a message where nothing matches still makes an order with every line shown as 'Not matched'", async () => {
    await shop();
    const lines = matchParsedLines([{ product_id: "", product_name: "plantain", quantity: 2 }, { product_id: "", product_name: "suya", quantity: 1 }], await skus());
    expect(lines.every((l) => l.unmatched)).toBe(true);
    const o = await createPendingOrder({ customer_name: "Ada", items: lines });
    expect(o.items.map((l) => [l.product_name, l.unmatched])).toEqual([["plantain", true], ["suya", true]]);
  });

  it("with no connection, the message is kept as a draft to be read later", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    vi.doMock("@/lib/auth/client", () => ({ authFetch: async () => new Response("{}", { status: 503 }), currentAccount: () => null }));
    const { captureChatText } = await import("@/lib/ai/captureText");
    const out = await captureChatText({ raw_text: "Chioma wants 2 jollof", capture_method: "clipboard" });
    expect(out).toMatchObject({ ok: true, kind: "order" });
    expect(await db.orders.count()).toBe(1);
    expect((await db.orders.toArray())[0].raw_text).toContain("2 jollof");
  });

  it("the instruction asks for one row per item and one customer, so several customers are never merged", () => {
    expect(PARSE_SYSTEM_INSTRUCTION).toMatch(/ONE row for EVERY different thing/);
    expect(PARSE_SYSTEM_INSTRUCTION).toMatch(/several different customers, describe only the first customer/);
  });
});

describe("totals everywhere match the sum of the lines", () => {
  it("statement, product report, receipt text and payment message all agree", async () => {
    const { jollof, chicken, zobo } = await shop();
    const o = await createPendingOrder({ customer_name: "Chioma", items: [{ product_id: jollof.sku_id, quantity: 2 }, { product_id: chicken.sku_id, quantity: 1 }, { product_id: zobo.sku_id, quantity: 3 }] });
    const total = 2 * 1500 + 2500 + 3 * 500; // 7000
    expect(orderAmount(o)).toBe(total);
    expect(paymentDetailsMessage({ customer: "Chioma", total, shopName: "Goody", lines: o.items, settings: { accounts: [{ id: "a", bank: "GTBank", number: "0123456789", name: "Goody", main: true }], showOnLink: true, useInMessages: true } })).toContain("You ordered Jollof rice x2, Chicken x1, Zobo x3. Your total is ₦7,000.");
    await commitConfirmedOrder(o.order_id);
    const done = (await db.orders.get(o.order_id))!;
    expect((await db.daily_statements.get(todayDateKey()))!.total_sales).toBe(total);
    const lines = buildSaleLines(await db.ledger_entries.toArray(), [done], await db.inventory.toArray());
    expect(lines.reduce((n, l) => n + l.revenue, 0)).toBe(total);
    const sum = summarise(lines, "month", todayDateKey());
    expect(sum.revenue).toBe(total);
    expect(sum.units).toBe(6);
    expect(lines.map((l) => [l.name, l.qty])).toEqual([["Jollof rice", 2], ["Chicken", 1], ["Zobo", 3]]);
    expect(receiptShareText("Chioma", done.items, total)).toContain("Jollof rice x2, Chicken x1, Zobo x3. Total ₦7,000.");
  });

  it("long item lists are shortened in messages", () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ product_name: `Item ${i + 1}`, quantity: 1 }));
    expect(paymentDetailsMessage({ customer: "A", total: 1, settings: { accounts: [{ id: "a", bank: "B", number: "1", name: "n", main: true }], showOnLink: true, useInMessages: true }, lines: many })).toContain("Item 6 x1 +3 more");
    expect(receiptShareText("A", many, null)).toContain("+3 more");
  });

  it("the stock page's sold figures come from lines, and returned units are not counted", async () => {
    const { jollof, chicken } = await shop();
    const o = await createPendingOrder({ customer_name: "A", items: [{ product_id: jollof.sku_id, quantity: 14 }, { product_id: chicken.sku_id, quantity: 1 }] });
    await db.inventory.update(jollof.sku_id, { stock_qty: 20 });
    await commitConfirmedOrder(o.order_id);
    const { sevenDayVelocityFromOrders } = await import("@/lib/db/transactions");
    expect(sevenDayVelocityFromOrders(jollof.sku_id, await db.orders.toArray())).toBe(2); // 14 / 7
    await processReturn(o.order_id, { lines: [{ index: 0, quantity: 7 }] });
    expect(sevenDayVelocityFromOrders(jollof.sku_id, await db.orders.toArray())).toBe(1); // 7 / 7
  });
});

describe("finding orders and customers by product", () => {
  it("searching for a product finds the customer who ordered it on any line", async () => {
    const { jollof, chicken, zobo } = await shop();
    await createPendingOrder({ customer_name: "Chioma", items: [{ product_id: jollof.sku_id, quantity: 1 }, { product_id: chicken.sku_id, quantity: 1 }, { product_id: zobo.sku_id, quantity: 1 }] });
    await createPendingOrder({ customer_name: "Bola", items: [{ product_id: jollof.sku_id, quantity: 1 }] });
    expect((await searchCustomers("zobo")).map((r) => r.customer.name)).toEqual(["Chioma"]);
    expect((await searchCustomers("jollof")).map((r) => r.customer.name).sort()).toEqual(["Bola", "Chioma"]);
    expect((await searchCustomers("chioma")).map((r) => r.customer.name)).toEqual(["Chioma"]);
  });
});

describe("a shop link order with several lines", () => {
  it("is imported as one pending order with every line, and importing it again changes nothing", async () => {
    const { jollof, chicken, zobo } = await shop();
    const input = {
      link_id: "11111111-1111-4111-8111-111111111111",
      code: "A7K2",
      buyer_name: "Chioma",
      buyer_phone: "08030001111",
      note: "",
      lines: [
        { product_id: jollof.sku_id, name: "Jollof rice", type: null, quantity: 2, unit_price: 1500 },
        { product_id: chicken.sku_id, name: "Chicken", type: null, quantity: 1, unit_price: 2500 },
        { product_id: zobo.sku_id, name: "Zobo", type: null, quantity: 3, unit_price: 500 },
      ],
    };
    const first = await createLinkOrder(input);
    expect(first.created).toBe(true);
    const o = (await db.orders.get(first.order_id))!;
    expect(o.status).toBe("PENDING_INQUIRY");
    expect(o.items).toHaveLength(3);
    expect(orderAmount(o)).toBe(7000);
    expect(await createLinkOrder(input)).toMatchObject({ created: false });
    expect(await db.orders.count()).toBe(1);
    expect(await stock(jollof.sku_id)).toBe(10); // nothing moved until Mark as sold
  });
});
