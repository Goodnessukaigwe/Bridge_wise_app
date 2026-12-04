import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/dexie";
import { createProduct } from "@/lib/db/products";
import { commitConfirmedOrder, createLinkOrder, createPendingOrder } from "@/lib/db/transactions";
import { SHOP } from "@/lib/shop/config";
import { buildWhatsAppMessage, cartTotal, whatsAppLink } from "@/lib/shop/message";
import { buildPublishItems } from "@/lib/shop/publish";
import type { InboxOrder } from "@/lib/shop/types";

// The importer talks to the server through authFetch. Here the server is a small fake.
let inbox: InboxOrder[] = [];
let acked: string[] = [];
let ackFails = false;
let offline = false;

vi.mock("@/lib/auth/client", () => ({
  currentAccount: () => ({ userId: "u1", email: "v@example.com" }),
  authFetch: async (url: string, init?: RequestInit) => {
    if (offline) throw new TypeError("network");
    if (url === "/api/store/inbox") return new Response(JSON.stringify({ ok: true, orders: inbox }), { status: 200 });
    if (url === "/api/store/inbox/ack") {
      if (ackFails) return new Response("{}", { status: 503 });
      const ids = (JSON.parse(String(init?.body)) as { ids: string[] }).ids;
      acked.push(...ids);
      inbox = inbox.filter((o) => !ids.includes(o.id));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  },
}));

beforeEach(async () => {
  await db.delete();
  await db.open();
  inbox = [];
  acked = [];
  ackFails = false;
  offline = false;
  const store = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
    dispatchEvent: () => true,
  });
  vi.stubGlobal("CustomEvent", class { constructor(public type: string, public init?: unknown) {} });
  vi.stubGlobal("Event", class { constructor(public type: string) {} });
  vi.stubGlobal("navigator", { onLine: true });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await db.delete();
});

const buyerOrder = (id: string, over: Partial<InboxOrder> = {}): InboxOrder => ({
  id,
  code: "A7K2",
  buyer_name: "Chioma",
  buyer_phone: "2348030001111",
  delivery_note: "Lekki Phase 1",
  items: [],
  total: 0,
  created_at: new Date().toISOString(),
  ...over,
});

describe("importing buyer orders", () => {
  it("creates a pending 'From your link' order and never touches stock, money or the statement", async () => {
    const [oil] = await createProduct({ name: "Palm oil", price: 700, cost: 500, qty: 28 });
    const before = JSON.stringify([await db.inventory.toArray(), await db.ledger_entries.toArray(), await db.daily_statements.toArray()]);
    inbox = [buyerOrder("11111111-1111-4111-8111-111111111111", { items: [{ product_id: oil.sku_id, name: "Palm oil", type: null, quantity: 2, unit_price: 700 }], total: 1400 })];
    const { importBuyerOrders } = await import("@/lib/shop/import");
    expect(await importBuyerOrders()).toBe(1);
    const [o] = await db.orders.toArray();
    expect(o).toMatchObject({
      status: "PENDING_INQUIRY",
      ledger_committed: false,
      source: "shop_link",
      link_code: "A7K2",
      link_new: true,
      customer_name: "Chioma",
      customer_phone: "2348030001111",
      buyer_note: "Lekki Phase 1",
    });
    expect(o.order_id).toMatch(/^Chioma_\d{4}-\d{2}-\d{2}_Ord\d{3}$/); // the usual order id rule
    expect(o.items[0]).toMatchObject({ product_id: oil.sku_id, quantity: 2, unit_selling_price: 700, unit_cost_price: 500 });
    expect(JSON.stringify([await db.inventory.toArray(), await db.ledger_entries.toArray(), await db.daily_statements.toArray()])).toBe(before);
    expect(acked).toEqual(["11111111-1111-4111-8111-111111111111"]);
  });

  it("running twice, or a lost acknowledgement, makes no duplicate", async () => {
    const o = buyerOrder("22222222-2222-4222-8222-222222222222", { items: [{ product_id: "", name: "Thing", type: null, quantity: 1, unit_price: 500 }], total: 500 });
    inbox = [o];
    ackFails = true; // the server never hears that we got it
    const { importBuyerOrders } = await import("@/lib/shop/import");
    expect(await importBuyerOrders()).toBe(1);
    expect(await db.orders.count()).toBe(1);
    // It comes again, and is skipped.
    expect(await importBuyerOrders()).toBe(0);
    expect(await importBuyerOrders()).toBe(0);
    expect(await db.orders.count()).toBe(1);
    ackFails = false;
    await importBuyerOrders();
    expect(acked).toContain(o.id);
    expect(await db.orders.count()).toBe(1);
  });

  it("an offline vendor imports later, with their orders waiting", async () => {
    inbox = [
      buyerOrder("33333333-3333-4333-8333-333333333333", { buyer_name: "Ada" }),
      buyerOrder("44444444-4444-4444-8444-444444444444", { buyer_name: "Bisi" }),
    ];
    const { importBuyerOrders } = await import("@/lib/shop/import");
    offline = true;
    expect(await importBuyerOrders()).toBe(0);
    expect(await db.orders.count()).toBe(0);
    offline = false;
    expect(await importBuyerOrders()).toBe(2);
    expect((await db.orders.toArray()).map((o) => o.customer_name).sort()).toEqual(["Ada", "Bisi"]);
  });

  it("links types, and keeps the name and price as text when the product is gone", async () => {
    const recs = await createProduct({ name: "Chanel bag", price: 30000, types: [{ label: "Black", qty: 3 }] });
    const gone = await createProduct({ name: "Old thing", price: 900, qty: 1 });
    await db.inventory.delete(gone[0].sku_id);
    inbox = [
      buyerOrder("55555555-5555-4555-8555-555555555555", {
        items: [
          { product_id: recs[0].sku_id, name: "Chanel bag", type: "Black", quantity: 1, unit_price: 30000 },
          { product_id: gone[0].sku_id, name: "Old thing", type: null, quantity: 2, unit_price: 900 },
          { product_id: "", name: "Custom cake", type: null, quantity: 1, unit_price: null },
        ],
      }),
    ];
    const { importBuyerOrders } = await import("@/lib/shop/import");
    await importBuyerOrders();
    const [o] = await db.orders.toArray();
    expect(o.items[0]).toMatchObject({ product_id: recs[0].sku_id, product_name: "Chanel bag (Black)" });
    expect(o.items[1]).toMatchObject({ product_id: "", product_name: "Old thing", unit_selling_price: 900 });
    expect(o.items[2]).toMatchObject({ product_id: "", product_name: "Custom cake", unit_selling_price: null });
  });

  it("matches a returning buyer by phone, then name", async () => {
    inbox = [buyerOrder("66666666-6666-4666-8666-666666666666", { buyer_name: "Chioma N", buyer_phone: "2348030001111" })];
    const { importBuyerOrders } = await import("@/lib/shop/import");
    await importBuyerOrders();
    inbox = [buyerOrder("77777777-7777-4777-8777-777777777777", { buyer_name: "Chioma Nwosu", buyer_phone: "2348030001111" })];
    await importBuyerOrders();
    expect(await db.customers.count()).toBe(1);
    const orders = await db.orders.toArray();
    expect(new Set(orders.map((o) => o.customer_id)).size).toBe(1);
  });

  it("the vendor still decides: Confirm Sale works exactly as before on a link order", async () => {
    const [oil] = await createProduct({ name: "Palm oil", price: 700, cost: 500, qty: 10 });
    inbox = [buyerOrder("88888888-8888-4888-8888-888888888888", { items: [{ product_id: oil.sku_id, name: "Palm oil", type: null, quantity: 3, unit_price: 700 }] })];
    const { importBuyerOrders } = await import("@/lib/shop/import");
    await importBuyerOrders();
    const [o] = await db.orders.toArray();
    expect((await commitConfirmedOrder(o.order_id)).ok).toBe(true);
    expect((await db.inventory.get(oil.sku_id))!.stock_qty).toBe(7);
    expect(await commitConfirmedOrder(o.order_id)).toMatchObject({ outcome: "noop" });
    expect((await db.inventory.get(oil.sku_id))!.stock_qty).toBe(7);
  });

  it("createLinkOrder itself is idempotent on the server id", async () => {
    const input = { link_id: "x1", code: "ZZZ9", buyer_name: "Bola", buyer_phone: "", note: "", lines: [] };
    expect((await createLinkOrder(input)).created).toBe(true);
    expect((await createLinkOrder(input)).created).toBe(false);
    expect(await db.orders.count()).toBe(1);
    void createPendingOrder;
  });
});

describe("what the phone publishes", () => {
  it("has only public fields: no cost, stock count or profit", async () => {
    await createProduct({ name: "Palm oil", price: 700, cost: 500, qty: 28 });
    await createProduct({ name: "Finished", price: 100, cost: 40, qty: 0 });
    await createProduct({ name: "Jollof", kind: "menu", price: 2500, cost: 1200 });
    await createProduct({ name: "Loose", price: 300 }); // stock not counted
    await createProduct({ name: "Nameless price", qty: 4 });
    await createProduct({ name: "Chanel bag", price: 30000, types: [{ label: "Black", qty: 3, cost: 18000 }, { label: "Red", qty: 0 }] });
    const items = buildPublishItems(await db.inventory.toArray());
    const text = JSON.stringify(items);
    expect(text).not.toMatch(/cost|stock_qty|profit|18000|"qty"|28/);
    const by = (n: string) => items.find((i) => i.name === n)!;
    expect(by("Palm oil")).toMatchObject({ price: 700, sold_out: false });
    expect(by("Finished").sold_out).toBe(true);
    expect(by("Jollof").sold_out).toBe(false); // menu: always available
    expect(by("Loose").sold_out).toBe(false); // not counted: always available
    expect(by("Nameless price").price).toBeNull(); // 'Ask for price'
    const chanel = by("Chanel bag");
    expect(chanel.types!.map((t) => [t.label, t.sold_out])).toEqual([["Black", false], ["Red", true]]);
    expect(chanel.sold_out).toBe(false);
  });

  it("leaves out products the vendor hid, and removed ones", async () => {
    const [a] = await createProduct({ name: "Shown", price: 1, qty: 1 });
    const [b] = await createProduct({ name: "Hidden", price: 1, qty: 1 });
    void a;
    const { setHiddenOnLink } = await import("@/lib/db/products");
    await setHiddenOnLink([b.sku_id], true);
    expect(buildPublishItems(await db.inventory.toArray()).map((i) => i.name)).toEqual(["Shown"]);
    await setHiddenOnLink([b.sku_id], false);
    expect(buildPublishItems(await db.inventory.toArray()).map((i) => i.name).sort()).toEqual(["Hidden", "Shown"]);
  });
});

describe("the WhatsApp message", () => {
  it("is short and friendly, with the code, the items and the total", () => {
    const m = buildWhatsAppMessage({
      name: "Chioma",
      code: "A7K2",
      lines: [{ name: "Black bag", quantity: 2 }, { name: "Palm oil", quantity: 1 }],
      total: 45000,
    });
    expect(m).toBe("Hello, this is Chioma. I just ordered from your shop link. Order A7K2. 2 x Black bag, 1 x Palm oil. Total ₦45,000.");
  });

  it("works without a code (when saving failed) and mentions items with no price", () => {
    const m = buildWhatsAppMessage({ name: "Ada", code: null, lines: [{ name: "Cake", quantity: 1 }], total: 0, hasUnpriced: true });
    expect(m).toContain("I just ordered from your shop link. 1 x Cake.");
    expect(m).toContain("Please tell me the price.");
    expect(m).not.toContain("Order ");
  });

  it("stays under the length cap for a long order, and says how many more", () => {
    const lines = Array.from({ length: 30 }, (_, i) => ({ name: `Very long product name number ${i + 1} with extra words`, type: "Colour", quantity: 12 }));
    const m = buildWhatsAppMessage({ name: "Ada", code: "ZZ99", lines, total: 123456 });
    expect(m.length).toBeLessThanOrEqual(SHOP.messageMax);
    expect(m).toMatch(/and \d+ more items/);
    expect(m).toContain("Total ₦123,456");
  });

  it("encodes everything the buyer typed in the link", () => {
    const text = buildWhatsAppMessage({ name: "A&B <b>script</b> #1 %20", code: "A7K2", lines: [{ name: "Tea & cake", quantity: 1 }], total: 100 });
    const url = whatsAppLink("+234 803 123 4567", text);
    expect(url.startsWith("https://wa.me/2348031234567?text=")).toBe(true);
    const query = url.split("?text=")[1];
    expect(query).not.toMatch(/[ <>&#]/);
    expect(decodeURIComponent(query)).toBe(text);
    expect(text).not.toMatch(/[<>]/);
  });

  it("the buyer's running total counts only priced items", () => {
    const prices = new Map<string, number | null>([["a", 700], ["b", null]]);
    expect(cartTotal(prices, new Map([["a", 3], ["b", 1]]))).toEqual({ total: 2100, count: 4, hasUnpriced: true });
    expect(cartTotal(prices, new Map())).toEqual({ total: 0, count: 0, hasUnpriced: false });
  });
});
