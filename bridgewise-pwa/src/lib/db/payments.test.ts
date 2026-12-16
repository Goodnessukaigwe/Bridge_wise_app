import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BridgeWiseDB, db, todayDateKey } from "@/lib/db/dexie";
import { addPayment, nextPaymentId, undoPayment } from "@/lib/db/payments";
import { cancelOrArchiveOrder, commitConfirmedOrder, createPendingOrder, deleteOrders, expireStalePendingOrders, processReturn, suggestedReturnRefund } from "@/lib/db/transactions";
import { createProduct } from "@/lib/db/products";
import { allocateReceived, orderPayState, payState } from "@/lib/payments/model";
import { buildMigrationRows } from "@/lib/payments/migrate";
import { incomingWins } from "@/lib/sync/merge";
import type { DailyStatement, LedgerEntry, Order } from "@/types/bridgewise";

const TODAY = todayDateKey();

beforeEach(async () => {
  await db.delete();
  await db.open();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete();
});

/** A ₦10,000 order that cost ₦7,000: capital ₦7,000, profit ₦3,000. */
async function tenThousand(opts: { sold?: boolean } = {}) {
  const [p] = await createProduct({ name: "Bag", price: 10000, cost: 7000, qty: 5 });
  const o = await createPendingOrder({ customer_name: "Ada", items: [{ product_id: p.sku_id, quantity: 1 }] });
  if (opts.sold) await commitConfirmedOrder(o.order_id);
  return o;
}

async function state(orderId: string) {
  const order = (await db.orders.get(orderId))!;
  const ledger = await db.ledger_entries.where("ref_order_id").equals(orderId).toArray();
  const payments = await db.payments.where("order_id").equals(orderId).toArray();
  return orderPayState(order, ledger, payments);
}

const statement = async (day = TODAY) => (await db.daily_statements.get(day)) as DailyStatement;

describe("what the status is worked out from", () => {
  it("is unpaid at zero, part paid in between and paid at the full amount", () => {
    expect(payState(10000, 0)).toMatchObject({ status: "unpaid", balance: 10000 });
    expect(payState(10000, 4000)).toMatchObject({ status: "part_paid", balance: 6000 });
    expect(payState(10000, 10000)).toMatchObject({ status: "paid", balance: 0 });
    expect(payState(10000, 12000)).toMatchObject({ status: "paid", balance: 0 });
  });

  it("is read from the payments, and an undone payment does not count", async () => {
    const o = await tenThousand();
    expect(await state(o.order_id)).toMatchObject({ status: "unpaid", paid: 0, balance: 10000 });
    const a = await addPayment({ order_id: o.order_id, amount: 4000, method: "cash" });
    expect(a).toMatchObject({ ok: true, outcome: "saved" });
    expect(await state(o.order_id)).toMatchObject({ status: "part_paid", paid: 4000, balance: 6000 });
    await addPayment({ order_id: o.order_id, amount: 6000, method: "transfer" });
    expect(await state(o.order_id)).toMatchObject({ status: "paid", paid: 10000, balance: 0 });
    // The four order states do not change: this order is still just waiting.
    expect((await db.orders.get(o.order_id))!.status).toBe("PENDING_INQUIRY");
  });
});

describe("what is allowed", () => {
  it("refuses more than the balance, a part naira, nothing, and says what is owed", async () => {
    const o = await tenThousand();
    await addPayment({ order_id: o.order_id, amount: 4000, method: "cash" });
    expect(await addPayment({ order_id: o.order_id, amount: 6001, method: "cash" })).toEqual({ ok: false, reason: "over_balance", balance: 6000 });
    expect(await addPayment({ order_id: o.order_id, amount: 0, method: "cash" })).toMatchObject({ ok: false, reason: "too_small" });
    expect(await addPayment({ order_id: o.order_id, amount: -5, method: "cash" })).toMatchObject({ ok: false, reason: "too_small" });
    expect(await addPayment({ order_id: o.order_id, amount: 10.5, method: "cash" })).toMatchObject({ ok: false, reason: "not_whole" });
    // Nothing was clamped or saved.
    expect(await db.payments.count()).toBe(1);
    expect(await state(o.order_id)).toMatchObject({ paid: 4000, balance: 6000 });
  });

  it("refuses an order with no amount yet, a missing order and a cancelled one", async () => {
    const empty = await createPendingOrder({ customer_name: "Zed" });
    expect(await addPayment({ order_id: empty.order_id, amount: 100, method: "cash" })).toMatchObject({ ok: false, reason: "no_total" });
    expect(await addPayment({ order_id: "nope", amount: 100, method: "cash" })).toMatchObject({ ok: false, reason: "missing_order" });
    const o = await tenThousand();
    await cancelOrArchiveOrder(o.order_id);
    expect(await addPayment({ order_id: o.order_id, amount: 100, method: "cash" })).toMatchObject({ ok: false, reason: "not_open" });
  });

  it("saves the same payment id once", async () => {
    const o = await tenThousand();
    const id = await nextPaymentId();
    const a = await addPayment({ order_id: o.order_id, amount: 3000, method: "cash", id });
    const b = await addPayment({ order_id: o.order_id, amount: 3000, method: "cash", id });
    expect(a).toMatchObject({ ok: true, outcome: "saved", id });
    expect(b).toMatchObject({ ok: true, outcome: "noop", id });
    expect(await db.payments.count()).toBe(1);
    expect(id).toMatch(/^PAY_\d{4}-\d{2}-\d{2}_\d{3}$/);
  });

  it("gives each payment on a day the next number, and one ledger row each", async () => {
    const o = await tenThousand();
    await addPayment({ order_id: o.order_id, amount: 1000, method: "cash" });
    await addPayment({ order_id: o.order_id, amount: 2000, method: "other", note: "Bag of rice" });
    const ids = (await db.payments.toArray()).map((p) => p.id).sort();
    expect(ids).toEqual([`PAY_${TODAY}_001`, `PAY_${TODAY}_002`]);
    const rows = await db.ledger_entries.where("entry_type").equals("PAYMENT").toArray();
    expect(rows.map((r) => r.txn_id).sort()).toEqual([`TXN_${TODAY}_PAYMENT_001`, `TXN_${TODAY}_PAYMENT_002`]);
    expect(rows.map((r) => r.gross_amount).sort()).toEqual([1000, 2000]);
  });
});

describe("deposits on an order that is not sold yet", () => {
  it("change nothing in stock or the Pocket Statement until Confirm Sale, then count as received", async () => {
    const o = await tenThousand();
    await addPayment({ order_id: o.order_id, amount: 4000, method: "cash" });
    expect((await db.inventory.toArray())[0].stock_qty).toBe(5);
    expect(await statement()).toMatchObject({ total_sales: 0, protected_capital: 0, net_profit: 0 });
    // Confirm Sale is unchanged: it does not need full payment.
    expect(await commitConfirmedOrder(o.order_id)).toMatchObject({ ok: true, outcome: "committed" });
    expect((await db.inventory.toArray())[0].stock_qty).toBe(4);
    expect(await statement()).toMatchObject({ total_sales: 10000, protected_capital: 4000, net_profit: 0 });
    expect(await state(o.order_id)).toMatchObject({ status: "part_paid", paid: 4000 });
  });

  it("a sold order that has not been paid counts nothing as kept or profit", async () => {
    const o = await tenThousand({ sold: true });
    expect(await statement()).toMatchObject({ total_sales: 10000, protected_capital: 0, net_profit: 0 });
    expect(await state(o.order_id)).toMatchObject({ status: "unpaid", balance: 10000 });
  });
});

describe("capital first, then profit", () => {
  it("the worked example: total 10,000, capital 7,000, profit 3,000", () => {
    expect(allocateReceived(4000, 7000, 3000)).toEqual({ capital: 4000, profit: 0 });
    expect(allocateReceived(8000, 7000, 3000)).toEqual({ capital: 7000, profit: 1000 });
    expect(allocateReceived(10000, 7000, 3000)).toEqual({ capital: 7000, profit: 3000 });
    expect(allocateReceived(0, 7000, 3000)).toEqual({ capital: 0, profit: 0 });
  });

  it("the Pocket Statement follows the money received, payment by payment", async () => {
    const o = await tenThousand({ sold: true });
    await addPayment({ order_id: o.order_id, amount: 4000, method: "cash" });
    expect(await statement()).toMatchObject({ total_sales: 10000, protected_capital: 4000, net_profit: 0 });
    await addPayment({ order_id: o.order_id, amount: 4000, method: "transfer" });
    expect(await statement()).toMatchObject({ total_sales: 10000, protected_capital: 7000, net_profit: 1000 });
    await addPayment({ order_id: o.order_id, amount: 2000, method: "cash" });
    expect(await statement()).toMatchObject({ total_sales: 10000, protected_capital: 7000, net_profit: 3000 });
  });

  it("expenses come off the profit received as before", async () => {
    const { commitExpense } = await import("@/lib/db/transactions");
    const o = await tenThousand({ sold: true });
    await addPayment({ order_id: o.order_id, amount: 8000, method: "cash" });
    await commitExpense({ amount: 300, category: "Fuel" });
    expect(await statement()).toMatchObject({ protected_capital: 7000, total_expenses: 300, net_profit: 700 });
  });
});

describe("undo", () => {
  it("keeps the payment, marks it undone, writes a reversing row and puts the numbers back", async () => {
    const o = await tenThousand({ sold: true });
    await addPayment({ order_id: o.order_id, amount: 8000, method: "cash" });
    const [p] = await db.payments.toArray();
    expect(await undoPayment(p.id, "Wrong customer")).toEqual({ ok: true, outcome: "undone" });
    const after = (await db.payments.get(p.id))!;
    expect(after.voided_at).toEqual(expect.any(Number));
    expect(after.void_reason).toBe("Wrong customer");
    expect(after.amount).toBe(8000); // never edited
    expect(await state(o.order_id)).toMatchObject({ status: "unpaid", paid: 0 });
    expect(await statement()).toMatchObject({ total_sales: 10000, protected_capital: 0, net_profit: 0 });
    const rows = await db.ledger_entries.where("entry_type").equals("PAYMENT").toArray();
    expect(rows.map((r) => r.gross_amount).sort((a, b) => a - b)).toEqual([-8000, 8000]);
    // Again does nothing more.
    expect(await undoPayment(p.id)).toEqual({ ok: true, outcome: "noop" });
    expect(await db.ledger_entries.where("entry_type").equals("PAYMENT").count()).toBe(2);
  });

  it("an undone payment can be paid again", async () => {
    const o = await tenThousand();
    await addPayment({ order_id: o.order_id, amount: 10000, method: "cash" });
    const [p] = await db.payments.toArray();
    await undoPayment(p.id);
    expect(await addPayment({ order_id: o.order_id, amount: 10000, method: "cash" })).toMatchObject({ ok: true, outcome: "saved" });
    expect(await state(o.order_id)).toMatchObject({ status: "paid" });
  });

  it("a refund cannot be undone, and a payment cannot once the money has gone back", async () => {
    const o = await tenThousand({ sold: true });
    await addPayment({ order_id: o.order_id, amount: 6000, method: "cash" });
    await processReturn(o.order_id, { refund: 6000 });
    const rows = await db.payments.toArray();
    const refund = rows.find((p) => p.amount < 0)!;
    expect(await undoPayment(refund.id)).toEqual({ ok: false, reason: "is_refund" });
    const paid = rows.find((p) => p.amount > 0)!;
    expect(await undoPayment(paid.id)).toMatchObject({ ok: false });
  });
});

describe("cancelling and returning when money was paid", () => {
  it("cancel gives a deposit back as a negative payment, by default all of it", async () => {
    const o = await tenThousand();
    await addPayment({ order_id: o.order_id, amount: 4000, method: "cash" });
    expect(await cancelOrArchiveOrder(o.order_id)).toMatchObject({ ok: true, outcome: "cancelled" });
    const pays = await db.payments.toArray();
    expect(pays.map((p) => p.amount).sort((a, b) => a - b)).toEqual([-4000, 4000]);
    expect(pays.reduce((n, p) => n + p.amount, 0)).toBe(0);
    expect(await statement()).toMatchObject({ total_sales: 0, protected_capital: 0, net_profit: 0 });
  });

  it("cancel can give back less, or nothing, and refuses more than was paid", async () => {
    const a = await tenThousand();
    await addPayment({ order_id: a.order_id, amount: 4000, method: "cash" });
    expect(await cancelOrArchiveOrder(a.order_id, { refund: 5000 })).toMatchObject({ ok: false, reason: "bad_refund" });
    expect(await cancelOrArchiveOrder(a.order_id, { refund: 1500 })).toMatchObject({ ok: true, outcome: "cancelled" });
    expect((await db.payments.toArray()).map((p) => p.amount).sort((x, y) => x - y)).toEqual([-1500, 4000]);
    const [p2] = await createProduct({ name: "Hat", price: 2000, cost: 500, qty: 5 });
    const b = await createPendingOrder({ customer_name: "Bisi", items: [{ product_id: p2.sku_id, quantity: 1 }] });
    await addPayment({ order_id: b.order_id, amount: 500, method: "cash" });
    expect(await cancelOrArchiveOrder(b.order_id, { refund: 0 })).toMatchObject({ ok: true, outcome: "cancelled" });
    expect((await db.payments.where("order_id").equals(b.order_id).toArray()).map((p) => p.amount)).toEqual([500]);
  });

  it("an order that holds a deposit is not expired or deleted behind the vendor's back", async () => {
    const o = await tenThousand();
    await addPayment({ order_id: o.order_id, amount: 1000, method: "cash" });
    expect(await expireStalePendingOrders(Date.now() + 100 * 3600 * 1000)).toBe(0);
    expect((await db.orders.get(o.order_id))!.status).toBe("PENDING_INQUIRY");
    expect(await deleteOrders([o.order_id])).toEqual({ ok: false, reason: "protected_rows" });
  });

  it("a return gives money back as a refund and takes only the received money off the pocket", async () => {
    const o = await tenThousand({ sold: true });
    await addPayment({ order_id: o.order_id, amount: 8000, method: "cash" });
    expect(await statement()).toMatchObject({ total_sales: 10000, protected_capital: 7000, net_profit: 1000 });
    expect(await suggestedReturnRefund(o.order_id)).toEqual({ paid: 8000, refund: 8000 });
    expect(await processReturn(o.order_id)).toMatchObject({ ok: true, outcome: "refunded" });
    expect((await db.payments.toArray()).map((p) => p.amount).sort((a, b) => a - b)).toEqual([-8000, 8000]);
    expect(await statement()).toMatchObject({ total_sales: 0, protected_capital: 0, net_profit: 0 });
    expect(await state(o.order_id)).toMatchObject({ paid: 0 });
  });

  it("returning an order nothing was paid on writes no refund and leaves the pocket at zero", async () => {
    const o = await tenThousand({ sold: true });
    expect(await processReturn(o.order_id)).toMatchObject({ ok: true, outcome: "refunded" });
    expect(await db.payments.count()).toBe(0);
    expect(await statement()).toMatchObject({ total_sales: 0, protected_capital: 0, net_profit: 0 });
  });

  it("a return can keep some of the money, and refuses a refund above what was paid", async () => {
    const o = await tenThousand({ sold: true });
    await addPayment({ order_id: o.order_id, amount: 8000, method: "cash" });
    expect(await processReturn(o.order_id, { refund: 9000 })).toMatchObject({ ok: false, reason: "bad_refund" });
    expect((await db.orders.get(o.order_id))!.status).toBe("CONFIRMED_SALE"); // nothing happened
    expect(await processReturn(o.order_id, { refund: 0 })).toMatchObject({ ok: true, outcome: "refunded" });
    expect((await db.payments.toArray()).map((p) => p.amount)).toEqual([8000]);
  });

  it("a part return suggests refunding only what is now too much", async () => {
    const [p] = await createProduct({ name: "Cup", price: 1000, cost: 600, qty: 10 });
    const o = await createPendingOrder({ customer_name: "Chi", items: [{ product_id: p.sku_id, quantity: 4 }] });
    await commitConfirmedOrder(o.order_id);
    await addPayment({ order_id: o.order_id, amount: 3000, method: "cash" });
    // 4 cups, ₦4,000. Paid ₦3,000. One cup back leaves ₦3,000 owed: nothing to give back.
    expect(await suggestedReturnRefund(o.order_id, [{ index: 0, quantity: 1 }])).toEqual({ paid: 3000, refund: 0 });
    // Three cups back leaves ₦1,000: ₦2,000 too much.
    expect(await suggestedReturnRefund(o.order_id, [{ index: 0, quantity: 3 }])).toEqual({ paid: 3000, refund: 2000 });
    expect(await processReturn(o.order_id, { lines: [{ index: 0, quantity: 3 }] })).toMatchObject({ ok: true, outcome: "part_returned" });
    expect(await state(o.order_id)).toMatchObject({ total: 1000, paid: 1000, status: "paid" });
  });
});

describe("one change is one transaction", () => {
  it("saves nothing at all when the ledger write fails", async () => {
    const o = await tenThousand({ sold: true });
    const before = { pay: await db.payments.count(), ledger: await db.ledger_entries.count(), st: await statement() };
    vi.spyOn(db.ledger_entries, "add").mockRejectedValue(new Error("disk full"));
    await expect(addPayment({ order_id: o.order_id, amount: 4000, method: "cash" })).rejects.toThrow();
    vi.restoreAllMocks();
    expect(await db.payments.count()).toBe(before.pay);
    expect(await db.ledger_entries.count()).toBe(before.ledger);
    expect(await statement()).toEqual(before.st);
    expect(await state(o.order_id)).toMatchObject({ paid: 0 });
  });

  it("undo rolls back too when the ledger write fails", async () => {
    const o = await tenThousand({ sold: true });
    await addPayment({ order_id: o.order_id, amount: 4000, method: "cash" });
    const [p] = await db.payments.toArray();
    vi.spyOn(db.ledger_entries, "add").mockRejectedValue(new Error("disk full"));
    await expect(undoPayment(p.id)).rejects.toThrow();
    vi.restoreAllMocks();
    expect((await db.payments.get(p.id))!.voided_at).toBeNull();
    expect(await state(o.order_id)).toMatchObject({ paid: 4000 });
  });
});

// ── Old history ──────────────────────────────────────────────────────────────

const day = (n: number) => `2026-11-${String(n).padStart(2, "0")}`;
const order = (id: string, status: Order["status"], d: string): Order => ({
  order_id: id,
  customer_name: "Old",
  items: [],
  delivery_address: "",
  status,
  ledger_committed: status === "CONFIRMED_SALE" || status === "REFUNDED",
  capture_method: "manual",
  date_key: d,
  seq: 1,
});
const sale = (n: number, d: string, ref: string, gross: number, capital: number): LedgerEntry => ({
  txn_id: `TXN_${d}_SALE_${String(n).padStart(3, "0")}`,
  date_key: d,
  ref_order_id: ref,
  entry_type: "SALE",
  gross_amount: gross,
  capital_portion: capital,
  net_profit_portion: gross - capital,
  created_at: 1,
});
const ret = (n: number, d: string, ref: string, gross: number, capital: number): LedgerEntry => ({
  ...sale(n, d, ref, gross, capital),
  txn_id: `TXN_${d}_RETURN_${String(n).padStart(3, "0")}`,
  entry_type: "RETURN",
});
const expense = (n: number, d: string, amount: number): LedgerEntry => ({
  txn_id: `TXN_${d}_EXPENSE_${String(n).padStart(3, "0")}`,
  date_key: d,
  entry_type: "EXPENSE",
  gross_amount: amount,
  capital_portion: 0,
  net_profit_portion: 0,
  created_at: 1,
});

/** The Pocket Statement exactly as it was worked out before payments existed. */
function oldStatement(entries: LedgerEntry[], dateKey: string): DailyStatement {
  let s = 0, e = 0, c = 0;
  for (const x of entries.filter((r) => r.date_key === dateKey)) {
    if (x.entry_type === "SALE") { s += x.gross_amount; c += x.capital_portion; }
    else if (x.entry_type === "RETURN") { s -= x.gross_amount; c -= x.capital_portion; }
    else e += x.gross_amount;
  }
  return { date_key: dateKey, total_sales: s, total_expenses: e, protected_capital: c, net_profit: s - c - e };
}

const LEGACY_ORDERS: Order[] = [
  order("A_2026-11-01_Ord001", "CONFIRMED_SALE", day(1)),
  order("B_2026-11-01_Ord002", "CONFIRMED_SALE", day(1)),
  order("C_2026-11-02_Ord001", "REFUNDED", day(2)),
  order("D_2026-11-03_Ord001", "CONFIRMED_SALE", day(3)),
  order("P_2026-11-04_Ord001", "PENDING_INQUIRY", day(4)),
];
const LEGACY_LEDGER: LedgerEntry[] = [
  sale(1, day(1), "A_2026-11-01_Ord001", 10000, 7000),
  sale(2, day(1), "B_2026-11-01_Ord002", 2500, 1800),
  expense(1, day(1), 400),
  sale(1, day(2), "C_2026-11-02_Ord001", 5000, 3000),
  ret(1, day(5), "C_2026-11-02_Ord001", 5000, 3000),
  sale(1, day(3), "D_2026-11-03_Ord001", 9000, 6000),
  ret(1, day(6), "D_2026-11-03_Ord001", 3000, 2000), // a part return, order still sold
];

async function legacyDb(name: string) {
  const raw = new Dexie(name);
  raw.version(6).stores({
    orders: "&order_id, status, date_key, ledger_committed",
    inventory: "&sku_id, status_color",
    ledger_entries: "&txn_id, date_key, entry_type, ref_order_id",
    daily_statements: "&date_key",
    customers: "&customer_id, name",
    sync_queue: "&id, kind, created_at",
    chat_messages: "&id, at",
    sync_outbox: "&key, seq",
    business_profile: "&id",
    stock_checks: "&sku_id",
    photo_blobs: "&id, state",
  });
  await raw.open();
  await raw.table("orders").bulkPut(LEGACY_ORDERS);
  await raw.table("ledger_entries").bulkPut(LEGACY_LEDGER);
  const days = [...new Set(LEGACY_LEDGER.map((e) => e.date_key))];
  await raw.table("daily_statements").bulkPut(days.map((d) => oldStatement(LEGACY_LEDGER, d)));
  raw.close();
}

describe("old history", () => {
  it("every old sale reads paid in full, old pending orders get no payment, and nothing is doubled", async () => {
    const name = `legacy-${Math.random()}`;
    await legacyDb(name);
    const up = new BridgeWiseDB(name);
    await up.open();
    const pays = await up.payments.toArray();
    // One payment per sale, one refund per return; the pending order has none.
    expect(pays.filter((p) => p.amount > 0)).toHaveLength(4);
    expect(pays.filter((p) => p.amount < 0)).toHaveLength(2);
    expect(pays.every((p) => p.source === "migration" && p.voided_at === null)).toBe(true);
    expect(pays.some((p) => p.order_id.startsWith("P_"))).toBe(false);
    const stateOf = async (id: string) => {
      const o = (await up.orders.get(id))!;
      const l = await up.ledger_entries.where("ref_order_id").equals(id).toArray();
      return orderPayState(o, l, pays.filter((p) => p.order_id === id));
    };
    expect(await stateOf("A_2026-11-01_Ord001")).toMatchObject({ status: "paid", paid: 10000, balance: 0 });
    expect(await stateOf("D_2026-11-03_Ord001")).toMatchObject({ status: "paid", total: 6000, paid: 6000 });
    // Same ids again are not added twice.
    const ledger = await up.ledger_entries.toArray();
    const again = buildMigrationRows(await up.orders.toArray(), ledger, new Set(pays.map((p) => p.id)), new Set(ledger.map((l) => l.txn_id)));
    expect(again).toEqual({ payments: [], ledger: [] });
    // Opening it a second time runs nothing and adds nothing.
    up.close();
    const reopened = new BridgeWiseDB(name);
    await reopened.open();
    expect(await reopened.payments.count()).toBe(pays.length);
    expect(await reopened.ledger_entries.count()).toBe(ledger.length);
    reopened.close();
    await Dexie.delete(name);
  });

  it("gives exactly the same statement numbers as before, for every day", async () => {
    const name = `legacy-${Math.random()}`;
    await legacyDb(name);
    const up = new BridgeWiseDB(name);
    await up.open();
    const { recalculateDailyPocketStatement } = await import("@/lib/db/ledgerCore");
    const days = [...new Set(LEGACY_LEDGER.map((e) => e.date_key))];
    expect(days.length).toBeGreaterThan(3);
    for (const d of days) {
      const expected = oldStatement(LEGACY_LEDGER, d);
      // As stored by the upgrade, and as worked out fresh from the ledger.
      expect(await up.daily_statements.get(d)).toEqual(expected);
      await recalculateDailyPocketStatement(d, up);
      expect(await up.daily_statements.get(d)).toEqual(expected);
    }
    // And the Money tab's totals agree.
    const { ledgerTotals } = await import("@/lib/report/compute");
    const all = await up.ledger_entries.toArray();
    const t = ledgerTotals(all, { from: "2026-11-01", to: "2026-11-30", days: 30 });
    const sum = days.map((d) => oldStatement(LEGACY_LEDGER, d)).reduce((a, s) => ({ sales: a.sales + s.total_sales, cap: a.cap + s.protected_capital, profit: a.profit + s.net_profit }), { sales: 0, cap: 0, profit: 0 });
    expect(t).toMatchObject({ sales: sum.sales, capital: sum.cap, profit: sum.profit });
    up.close();
    await Dexie.delete(name);
  });

  it("queues what it made, so a phone that signs in later backs it up", async () => {
    const name = `legacy-${Math.random()}`;
    await legacyDb(name);
    const up = new BridgeWiseDB(name);
    await up.open();
    const keys = (await up.sync_outbox.toArray()).map((e) => e.key);
    expect(keys.filter((k) => k.startsWith("payments:"))).toHaveLength(6);
    up.close();
    await Dexie.delete(name);
  });
});

describe("two phones", () => {
  const pay = (voided: boolean, version: number) => ({ data: { id: "PAY_x", voided_at: voided ? 5 : null } as Record<string, unknown>, version, deleted: false });
  it("an undone payment always wins, whichever copy is newer", () => {
    expect(incomingWins("payments", pay(false, 5), pay(true, 1), false)).toBe(true);
    expect(incomingWins("payments", pay(true, 1), pay(false, 5), true)).toBe(false);
    expect(incomingWins("payments", pay(false, 1), pay(false, 2), false)).toBe(true);
  });
  it("a payment is never deleted by the other phone", () => {
    expect(incomingWins("payments", pay(false, 1), { data: null, version: 9, deleted: true }, true)).toBe(false);
  });
});

