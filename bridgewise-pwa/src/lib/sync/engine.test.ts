import "fake-indexeddb/auto";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as pullRoute } from "@/app/api/sync/pull/route";
import { POST as pushRoute } from "@/app/api/sync/push/route";
import { BridgeWiseDB } from "@/lib/db/dexie";
import { setDeviceIdForTests } from "@/lib/device";
import { memoryStore } from "@/lib/server/storeMemory";
import { setStoreForTests } from "@/lib/server/store";
import { signAccess } from "@/lib/server/tokens";
import { SYNC_STORES } from "@/lib/sync/model";
import { queueEverything, syncOnce, type CursorStore, type SyncContext, type SyncTransport } from "@/lib/sync/engine";
import type { LedgerEntry, Order, Sku } from "@/types/bridgewise";

beforeAll(() => {
  process.env.AUTH_JWT_SECRET = "test-secret-for-sync-tests-0123456789abcdef";
});

let mem: ReturnType<typeof memoryStore>;
beforeEach(() => {
  mem = memoryStore();
  setStoreForTests(mem.store);
});
afterEach(() => setStoreForTests(null));

/** Talks to the real route handlers, like the app does over HTTP. */
function routeTransport(token: string): SyncTransport {
  return {
    async push(deviceId, changes) {
      const res = await pushRoute(
        new Request("http://x/api/sync/push", {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ deviceId, changes }),
        }),
      );
      if (!res.ok) throw new Error(`push ${res.status}`);
      return (await res.json()).results;
    },
    async pull(store, cursor) {
      const q = new URLSearchParams({ store, ...(cursor ? { cursor } : {}) });
      const res = await pullRoute(new Request(`http://x/api/sync/pull?${q}`, { headers: { authorization: `Bearer ${token}` } }));
      if (!res.ok) throw new Error(`pull ${res.status}`);
      return res.json();
    },
  };
}

function memCursors(): CursorStore {
  const m = new Map<string, string>();
  return { get: (k) => m.get(k) ?? null, set: (k, v) => void m.set(k, v), remove: (k) => void m.delete(k) };
}

type Phone = { name: string; dev: string; db: BridgeWiseDB; ctx: SyncContext };
let phoneCount = 0;

async function phone(userId: string, email: string): Promise<Phone> {
  const n = ++phoneCount;
  const dev = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const db = new BridgeWiseDB(`Phone${n}`);
  await db.open();
  const token = await signAccess(userId, email);
  return { name: `P${n}`, dev, db, ctx: { db, t: routeTransport(token), userId, cursors: memCursors() } };
}

/** Run `fn` as this phone (its device id stamps the writes). */
async function on<T>(p: Phone, fn: () => Promise<T>): Promise<T> {
  setDeviceIdForTests(p.dev);
  return fn();
}
const sync = (p: Phone, extra: Partial<SyncContext> = {}) => on(p, () => syncOnce({ ...p.ctx, ...extra }));

const sku = (id: string, qty: number): Sku => ({
  sku_id: id,
  display_name: id,
  stock_qty: qty,
  low_stock_threshold: 4,
  unit_cost_price: 1000,
  unit_selling_price: 2000,
  status_color: "GREEN",
});

const order = (id: string, status: Order["status"] = "PENDING_INQUIRY", seq = 1): Order => ({
  order_id: id,
  customer_name: "Ada",
  items: [],
  delivery_address: "",
  status,
  ledger_committed: status === "CONFIRMED_SALE" || status === "REFUNDED",
  capture_method: "manual",
  date_key: "2026-11-28",
  seq,
});

const sale = (txn: string, ref: string, amount: number): LedgerEntry => ({
  txn_id: txn,
  date_key: "2026-11-28",
  ref_order_id: ref,
  entry_type: "SALE",
  gross_amount: amount,
  capital_portion: amount / 2,
  net_profit_portion: amount / 2,
});

const U1 = { id: "11111111-1111-4111-8111-111111111111", email: "ada@shop.test" };
const U2 = { id: "22222222-2222-4222-8222-222222222222", email: "bola@shop.test" };

describe("two phones, one account", () => {
  it("offline edits on both phones end up on both", async () => {
    const a = await phone(U1.id, U1.email);
    const b = await phone(U1.id, U1.email);
    await on(a, () => a.db.inventory.add(sku("Shoes_42", 10)));
    await sync(a);
    await sync(b);
    expect((await b.db.inventory.get("Shoes_42"))!.stock_qty).toBe(10);

    // Both offline: A adds a customer, B adds a product.
    await on(a, () => a.db.customers.add({ customer_id: "CUST_Ada", name: "Ada", saved_addresses: [], preferences: [] }));
    await on(b, () => b.db.inventory.add(sku("Bag_Std", 3)));
    await sync(a);
    await sync(b);
    await sync(a);
    for (const p of [a, b]) {
      expect(await p.db.customers.get("CUST_Ada")).toBeDefined();
      expect(await p.db.inventory.get("Bag_Std")).toBeDefined();
      expect(await p.db.sync_outbox.count()).toBe(0);
    }
  });

  it("a deletion on one phone removes it on the other and it does not come back", async () => {
    const a = await phone(U1.id, U1.email);
    const b = await phone(U1.id, U1.email);
    await on(a, () => a.db.orders.add(order("Ada_2026-11-28_Ord001")));
    await sync(a);
    await sync(b);
    expect(await b.db.orders.get("Ada_2026-11-28_Ord001")).toBeDefined();

    // A deletes it; B, still offline, edits the same pending order.
    await on(a, () => a.db.orders.delete("Ada_2026-11-28_Ord001"));
    await on(b, () => b.db.orders.update("Ada_2026-11-28_Ord001", { delivery_address: "Yaba" }));
    await sync(a);
    await sync(b);
    await sync(a);
    expect(await a.db.orders.get("Ada_2026-11-28_Ord001")).toBeUndefined();
    expect(await b.db.orders.get("Ada_2026-11-28_Ord001")).toBeUndefined();
  });

  it("two phones creating the same order number: the later one is renumbered, with its ledger entry", async () => {
    const a = await phone(U1.id, U1.email);
    const b = await phone(U1.id, U1.email);
    await on(a, async () => {
      await a.db.orders.add(order("Ada_2026-11-28_Ord001", "CONFIRMED_SALE"));
      await a.db.ledger_entries.add(sale("TXN_2026-11-28_SALE_001", "Ada_2026-11-28_Ord001", 5000));
    });
    await on(b, async () => {
      await b.db.orders.add({ ...order("Ada_2026-11-28_Ord001", "CONFIRMED_SALE"), delivery_address: "B's order" });
      await b.db.ledger_entries.add(sale("TXN_2026-11-28_SALE_001", "Ada_2026-11-28_Ord001", 7000));
    });
    await sync(a);
    const s = await sync(b);
    expect(s.renumbered).toBe(2);
    await sync(a);

    for (const p of [a, b]) {
      const orders = await p.db.orders.toArray();
      expect(orders.map((o) => o.order_id).sort()).toEqual(["Ada_2026-11-28_Ord001", "Ada_2026-11-28_Ord002"]);
      const bOrder = orders.find((o) => o.delivery_address === "B's order")!;
      expect(bOrder.order_id).toBe("Ada_2026-11-28_Ord002");
      const ledger = await p.db.ledger_entries.toArray();
      expect(ledger).toHaveLength(2);
      expect(ledger.find((e) => e.gross_amount === 7000)!.ref_order_id).toBe("Ada_2026-11-28_Ord002");
      expect(ledger.find((e) => e.gross_amount === 5000)!.ref_order_id).toBe("Ada_2026-11-28_Ord001");
      // Daily statement rebuilt from both phones' sales.
      expect((await p.db.daily_statements.get("2026-11-28"))?.total_sales).toBe(12000);
    }
  });

  it("a confirmed sale beats a pending edit with a higher version, and a return beats the sale", async () => {
    const a = await phone(U1.id, U1.email);
    const b = await phone(U1.id, U1.email);
    await on(a, () => a.db.orders.add(order("Ada_2026-11-28_Ord001")));
    await sync(a);
    await sync(b);

    await on(a, () => a.db.orders.update("Ada_2026-11-28_Ord001", { status: "CONFIRMED_SALE", ledger_committed: true }));
    for (let i = 0; i < 4; i++) {
      await on(b, () => b.db.orders.update("Ada_2026-11-28_Ord001", { delivery_address: `edit ${i}` }));
    }
    expect((await b.db.orders.get("Ada_2026-11-28_Ord001"))!._sync!.v).toBeGreaterThan(
      (await a.db.orders.get("Ada_2026-11-28_Ord001"))!._sync!.v,
    );
    await sync(a);
    await sync(b);
    for (const p of [a, b]) expect((await p.db.orders.get("Ada_2026-11-28_Ord001"))!.status).toBe("CONFIRMED_SALE");

    await on(b, () => b.db.orders.update("Ada_2026-11-28_Ord001", { status: "REFUNDED" }));
    await on(a, () => a.db.orders.update("Ada_2026-11-28_Ord001", { status: "CANCELLED" }));
    await sync(b);
    await sync(a);
    for (const p of [a, b]) expect((await p.db.orders.get("Ada_2026-11-28_Ord001"))!.status).toBe("REFUNDED");
  });

  it("a push that fails is retried later without duplicates", async () => {
    const a = await phone(U1.id, U1.email);
    await on(a, async () => {
      await a.db.inventory.add(sku("Shoes_42", 10));
      await a.db.ledger_entries.add(sale("TXN_2026-11-28_SALE_001", "X", 1000));
    });
    mem.failNextPuts(1);
    await expect(sync(a)).rejects.toThrow();
    expect(await a.db.sync_outbox.count()).toBe(2);
    expect((await a.db.sync_outbox.toArray()).every((e) => e.attempts === 1 && e.next_at > Date.now())).toBe(true);

    await sync(a, { force: true });
    await sync(a, { force: true });
    expect(await a.db.sync_outbox.count()).toBe(0);
    const rows = [...mem.sync.keys()].filter((k) => k.startsWith(U1.id));
    expect(rows.sort()).toEqual([`${U1.id}|inventory|Shoes_42`, `${U1.id}|ledger_entries|TXN_2026-11-28_SALE_001`]);
  });

  it("stock changed on two phones before syncing is flagged, not hidden", async () => {
    const a = await phone(U1.id, U1.email);
    const b = await phone(U1.id, U1.email);
    await on(a, () => a.db.inventory.add(sku("Shoes_42", 2)));
    await sync(a);
    await sync(b);
    await on(a, () => a.db.inventory.update("Shoes_42", { stock_qty: 0 }));
    await on(b, () => b.db.inventory.update("Shoes_42", { stock_qty: -1 }));
    await sync(a);
    const s = await sync(b);
    expect(s.stockChecks).toBeGreaterThan(0);
    expect(await b.db.stock_checks.get("Shoes_42")).toBeDefined();
  });

  it("signing in on a phone with its own records merges by union and deletes nothing", async () => {
    const a = await phone(U1.id, U1.email);
    await on(a, () => a.db.inventory.add(sku("Shoes_42", 10)));
    await sync(a);
    await on(a, () => a.db.inventory.delete("Shoes_42"));
    await sync(a);

    const b = await phone(U1.id, U1.email);
    // B has records from before accounts existed (no sync data), including the same product.
    await b.db.transaction("rw", b.db.inventory, async () => {
      await b.db.inventory.bulkPut([sku("Shoes_42", 4), sku("Old_Item", 1)]);
    });
    await b.db.sync_outbox.clear();
    await on(b, () => queueEverything(b.db, { name: "Ada's Shop", phone: "" }));
    await sync(b, { initial: true });
    expect(await b.db.inventory.get("Old_Item")).toBeDefined();
    expect(await b.db.inventory.get("Shoes_42")).toBeDefined();
    expect(mem.sync.get(`${U1.id}|business|business`)?.data?.name).toBe("Ada's Shop");
  });
});

describe("a phone that lost its records", () => {
  it("reads everything again even though its caught-up markers survived", async () => {
    const a = await phone(U1.id, U1.email);
    await on(a, () => a.db.inventory.add(sku("Shoes_42", 10)));
    await on(a, () => a.db.orders.add(order("Ada_2026-11-28_Ord001")));
    await sync(a);
    await sync(a);
    // The markers say "caught up" well past every record on the server.
    const later = JSON.stringify({ at: new Date(Date.now() + 3_600_000).toISOString(), id: "" });
    for (const st of SYNC_STORES) a.ctx.cursors.set(`onrecord_sync_${U1.id}_${st}`, later);

    // The browser cleared IndexedDB but kept localStorage.
    await on(a, async () => {
      await a.db.inventory.clear();
      await a.db.orders.clear();
      await a.db.sync_outbox.clear();
    });
    await sync(a);
    expect(await a.db.orders.count()).toBe(1);
    expect(await a.db.inventory.count()).toBe(1);
  });
});

describe("a phone with only some of its records", () => {
  it("a reconcile sync fetches the missing ones and leaves the rest alone", async () => {
    const a = await phone(U1.id, U1.email);
    await on(a, async () => {
      await a.db.inventory.add(sku("Shoes_42", 10));
      await a.db.inventory.add(sku("Bag_1", 5));
      await a.db.orders.add(order("Ada_2026-11-28_Ord001"));
    });
    await sync(a);
    await sync(a);
    const later = JSON.stringify({ at: new Date(Date.now() + 3_600_000).toISOString(), id: "" });
    for (const st of SYNC_STORES) a.ctx.cursors.set(`onrecord_sync_${U1.id}_${st}`, later);

    // The browser cleared most of the records; the phone then saved one new order.
    await on(a, async () => {
      await a.db.inventory.clear();
      await a.db.orders.clear();
      await a.db.sync_outbox.clear();
      await a.db.orders.add(order("Ada_2026-12-26_Ord001"));
    });
    await sync(a);
    await sync(a);
    expect(await a.db.inventory.count()).toBe(0); // stuck: this is the bug without reconcile

    const out = await sync(a, { reconcile: true });
    expect(await a.db.inventory.count()).toBe(2);
    expect(await a.db.orders.get("Ada_2026-11-28_Ord001")).toBeTruthy();
    expect(out.pulled).toBe(3);
    expect((await sync(a, { reconcile: true })).pulled).toBe(0);
  });
});

describe("accounts are kept apart", () => {
  it("account B can neither read nor change account A's records", async () => {
    const a = await phone(U1.id, U1.email);
    const b = await phone(U2.id, U2.email);
    await on(a, () => a.db.inventory.add(sku("Shoes_42", 10)));
    await sync(a);

    await sync(b);
    expect(await b.db.inventory.count()).toBe(0);

    await on(b, () => b.db.inventory.add(sku("Shoes_42", 999)));
    await sync(b);
    expect(mem.sync.get(`${U1.id}|inventory|Shoes_42`)!.data!.stock_qty).toBe(10);
    expect(mem.sync.get(`${U2.id}|inventory|Shoes_42`)!.data!.stock_qty).toBe(999);

    // A body cannot choose the account: the route only trusts the token.
    const res = await pushRoute(
      new Request("http://x/api/sync/push", {
        method: "POST",
        headers: { authorization: `Bearer ${await signAccess(U2.id, U2.email)}` },
        body: JSON.stringify({ userId: U1.id, changes: [{ store: "inventory", id: "Shoes_42", data: { ...sku("Shoes_42", 0), _sync: { v: 99, origin: "x.y", dev: "x" } }, version: 99, origin: "x.y" }] }),
      }),
    );
    expect(res.status).toBe(200);
    expect(mem.sync.get(`${U1.id}|inventory|Shoes_42`)!.data!.stock_qty).toBe(10);
  });

  it("sync routes refuse a missing or bad token", async () => {
    const noToken = await pullRoute(new Request("http://x/api/sync/pull?store=orders"));
    expect(noToken.status).toBe(401);
    const forged = await pullRoute(
      new Request("http://x/api/sync/pull?store=orders", { headers: { authorization: "Bearer eyJhbGciOiJub25lIn0.e30." } }),
    );
    expect(forged.status).toBe(401);
    const badBody = await pushRoute(
      new Request("http://x/api/sync/push", {
        method: "POST",
        headers: { authorization: `Bearer ${await signAccess(U1.id, U1.email)}` },
        body: JSON.stringify({ changes: [{ store: "chat_messages", id: "1", data: null, version: 1, origin: "a.b" }] }),
      }),
    );
    expect(badBody.status).toBe(400);
  });
});
