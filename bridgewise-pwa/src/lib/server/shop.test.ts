import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as publicGet } from "@/app/api/store/[slug]/route";
import { POST as orderPost } from "@/app/api/store/[slug]/order/route";
import { GET as inboxGet } from "@/app/api/store/inbox/route";
import { POST as ackPost } from "@/app/api/store/inbox/ack/route";
import { GET as meGet } from "@/app/api/store/me/route";
import { POST as publishPost } from "@/app/api/store/publish/route";
import { POST as rotatePost } from "@/app/api/store/rotate/route";
import { POST as namePost } from "@/app/api/store/name/route";
import { GET as payGet } from "@/app/api/store/[slug]/pay/route";
import { POST as reportPost } from "@/app/api/store/[slug]/report/route";
import { setMailerForTests, type Mail } from "@/lib/server/mailer";
import { setPushSenderForTests } from "@/lib/server/shopNotify";
import { memoryStore } from "@/lib/server/storeMemory";
import { setStoreForTests } from "@/lib/server/store";
import { signAccess } from "@/lib/server/tokens";
import { REPORT_REASONS, SHOP } from "@/lib/shop/config";
import type { PublishItem } from "@/lib/shop/types";

beforeAll(() => {
  process.env.AUTH_JWT_SECRET = "test-secret-for-shop-tests-0123456789abcdef0123";
});

let mem: ReturnType<typeof memoryStore>;
let tokenA: string;
let tokenB: string;
let userA: string;
let userB: string;
let mails: Mail[];

beforeEach(async () => {
  mem = memoryStore();
  setStoreForTests(mem.store);
  const a = await mem.store.users.create({ email: "a@example.com", password_hash: "x" });
  const b = await mem.store.users.create({ email: "b@example.com", password_hash: "x" });
  userA = a.id;
  userB = b.id;
  tokenA = await signAccess(a.id, a.email);
  tokenB = await signAccess(b.id, b.email);
  mails = [];
  setMailerForTests((m) => mails.push(m));
});
afterEach(() => {
  setStoreForTests(null);
  setPushSenderForTests(null);
  setMailerForTests(null);
});

const ITEMS: PublishItem[] = [
  { sku_id: "Palm_oil_Std", name: "Palm oil", price: 700, sold_out: false },
  { sku_id: "Black_bag_Std", name: "Black bag", price: 15000, sold_out: false },
  { sku_id: "Gone_Std", name: "Finished thing", price: 500, sold_out: true },
  { sku_id: "Ask_Std", name: "Custom cake", price: null, sold_out: false },
  {
    sku_id: "Chanel_Black",
    name: "Chanel bag",
    price: 30000,
    sold_out: false,
    types: [
      { sku_id: "Chanel_Black", label: "Black", price: 30000, sold_out: false },
      { sku_id: "Chanel_Red", label: "Red", price: 32000, sold_out: true },
    ],
  },
];

const authed = (token: string, body: unknown, url = "http://x/api/store/publish") =>
  new Request(url, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });

async function publish(token = tokenA, extra: Record<string, unknown> = {}) {
  const res = await publishPost(authed(token, { enabled: true, whatsapp_number: "0803 123 4567", business_name: "Goody chops", items: ITEMS, ...extra }));
  return { res, json: await res.json() };
}

const ipReq = (slug: string, body: unknown, ip = "1.1.1.1") =>
  orderPost(
    new Request(`http://x/api/store/${slug}/order`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: typeof body === "string" ? body : JSON.stringify(body) }),
    { params: Promise.resolve({ slug }) },
  );

const getShop = (slug: string, ip = "2.2.2.2") =>
  publicGet(new Request(`http://x/api/store/${slug}`, { headers: { "x-forwarded-for": ip } }), { params: Promise.resolve({ slug }) });

/** The accounts, as a buyer's phone asks for them at step 2. They are never in the shop page's own data. */
const payOf = async (slug: string, ip = "3.3.3.3") =>
  ((await (await payGet(new Request(`http://x/api/store/${slug}/pay`, { headers: { "x-forwarded-for": ip } }), { params: Promise.resolve({ slug }) })).json()) as { accounts?: unknown }).accounts;

async function publicItems(slug: string) {
  const r = await getShop(slug);
  return (await r.json()) as { items: { ref: string; name: string; types?: { ref: string; label: string }[] }[] };
}
const refOf = (items: Awaited<ReturnType<typeof publicItems>>["items"], name: string, type?: string) => {
  const it = items.find((i) => i.name === name)!;
  return type ? it.types!.find((t) => t.label === type)!.ref : it.ref;
};

describe("publishing", () => {
  it("needs a WhatsApp number only to turn the link on, and makes a long random link name", async () => {
    const no = await publishPost(authed(tokenA, { enabled: true, items: ITEMS }));
    expect(no.status).toBe(422);
    const off = await publishPost(authed(tokenA, { enabled: false, items: ITEMS }));
    expect(off.status).toBe(200);
    const { json } = await publish();
    expect(json.slug).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(json.slug.toLowerCase()).not.toContain("goody");
    const a = (await publish()).json.slug;
    expect(a).toBe(json.slug); // same link on a republish
  });

  it("only a signed-in vendor can publish", async () => {
    const res = await publishPost(new Request("http://x/api/store/publish", { method: "POST", body: "{}" }));
    expect(res.status).toBe(401);
    const bad = await publishPost(authed(tokenA, { enabled: true, whatsapp_number: "08031234567", items: "nope" }));
    expect(bad.status).toBe(400);
  });

  it("reports status and the order count", async () => {
    await publish();
    const r = await meGet(new Request("http://x/api/store/me", { headers: { authorization: `Bearer ${tokenA}` } }));
    expect(await r.json()).toMatchObject({ exists: true, enabled: true, item_count: 5, order_count: 0 });
  });
});

describe("what a buyer can see", () => {
  it("only public fields: no product ids, costs or stock counts", async () => {
    const { json } = await publish();
    const res = await getShop(json.slug);
    const text = JSON.stringify(await res.json());
    for (const secret of ["Palm_oil_Std", "Chanel_Black", "sku_id", "cost", "stock", "profit", "user_id", userA]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain("Palm oil");
    expect(text).toContain("2348031234567"); // normalised WhatsApp number
  });

  it("an unknown, paused and replaced link all give the same plain answer", async () => {
    const { json } = await publish();
    const unknown = await getShop("a".repeat(32));
    const body = await unknown.json();
    expect(unknown.status).toBe(404);
    expect(body.message).toBe("This link is not available");
    await publishPost(authed(tokenA, { enabled: false }));
    const paused = await getShop(json.slug);
    expect(paused.status).toBe(404);
    expect(await paused.json()).toEqual(body);
    await publishPost(authed(tokenA, { enabled: true }));
    expect((await getShop(json.slug)).status).toBe(200);
    const rot = await rotatePost(new Request("http://x/api/store/rotate", { method: "POST", headers: { authorization: `Bearer ${tokenA}` } }));
    const fresh = (await rot.json()).slug as string;
    expect(fresh).not.toBe(json.slug);
    const replaced = await getShop(json.slug);
    expect(replaced.status).toBe(404);
    expect(await replaced.json()).toEqual(body);
    expect((await getShop(fresh)).status).toBe(200);
    // And a slug that is not even the right shape.
    expect((await getShop("short")).status).toBe(404);
  });
});

describe("choosing a link name", () => {
  const pick = (token: string, name: unknown) =>
    namePost(new Request("http://x/api/store/name", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ name }) }));

  it("gives the shop its own name, and tells the next person it is taken", async () => {
    const a = (await publish(tokenA)).json;
    await publish(tokenB);
    const res = await pick(tokenA, "GoodyShop");
    expect(res.status).toBe(200);
    expect((await res.json()).slug).toBe("goodyshop");
    expect((await getShop("goodyshop")).status).toBe(200);
    expect((await getShop(a.slug)).status).toBe(404); // the random link no longer works
    const taken = await pick(tokenB, "goodyshop");
    expect(taken.status).toBe(409);
    expect((await taken.json()).error).toBe("taken");
    expect((await pick(tokenA, "goodyshop")).status).toBe(200); // keeping your own name is fine
  });

  it("refuses names that are too short, have spaces, or belong to the app", async () => {
    await publish(tokenA);
    expect((await pick(tokenA, "ab")).status).toBe(400);
    expect((await pick(tokenA, "my shop")).status).toBe(400);
    expect((await pick(tokenA, "api")).status).toBe(400);
    expect((await pick(tokenA, "privacy")).status).toBe(400);
  });
});

describe("placing an order", () => {
  it("works out the prices and total itself and ignores what the buyer sends", async () => {
    const { json } = await publish();
    const items = await publicItems(json.slug);
    const res = await ipReq(json.slug, {
      name: "Chioma",
      phone: "0803 000 1111",
      note: "Lekki Phase 1",
      lines: [
        { ref: refOf(items.items, "Palm oil"), qty: 2, price: 1, unit_price: 1, total: 1 },
        { ref: refOf(items.items, "Chanel bag", "Black"), qty: 1 },
      ],
      total: 5,
      price: 1,
    });
    expect(res.status).toBe(200);
    const out = await res.json();
    expect(out.total).toBe(2 * 700 + 30000);
    expect(out.code).toMatch(/^[A-HJ-NP-Z2-9]{4}$/);
    expect(out.lines).toEqual([
      { name: "Palm oil", type: null, quantity: 2, unit_price: 700 },
      { name: "Chanel bag", type: "Black", quantity: 1, unit_price: 30000 },
    ]);
    const stored = mem.store.buyerOrders as unknown as { _all(): { total: number; items: { product_id: string }[]; ip_hash: string }[] };
    const [row] = stored._all();
    expect(row.total).toBe(31400);
    expect(row.items.map((i) => i.product_id)).toEqual(["Palm_oil_Std", "Chanel_Black"]);
    expect(row.ip_hash).not.toContain("1.1.1.1");
  });

  it("an item with no price can be ordered and adds nothing to the total", async () => {
    const { json } = await publish();
    const items = await publicItems(json.slug);
    const out = await (await ipReq(json.slug, { name: "Ada", lines: [{ ref: refOf(items.items, "Custom cake"), qty: 1 }, { ref: refOf(items.items, "Palm oil"), qty: 1 }] })).json();
    expect(out.total).toBe(700);
    expect(out.lines[0].unit_price).toBeNull();
  });

  it("refuses a sold-out item, and a sold-out type, by name", async () => {
    const { json } = await publish();
    const items = await publicItems(json.slug);
    const r1 = await ipReq(json.slug, { name: "Ada", lines: [{ ref: refOf(items.items, "Finished thing"), qty: 1 }] });
    expect(r1.status).toBe(409);
    expect((await r1.json()).sold_out).toEqual(["Finished thing"]);
    const r2 = await ipReq(json.slug, { name: "Ada", lines: [{ ref: refOf(items.items, "Chanel bag", "Red"), qty: 1 }] });
    expect(r2.status).toBe(409);
    expect((await r2.json()).sold_out).toEqual(["Chanel bag (Red)"]);
    expect((mem.store.buyerOrders as unknown as { _all(): unknown[] })._all()).toHaveLength(0);
  });

  it("a paused, replaced or unknown link takes no orders", async () => {
    const { json } = await publish();
    const items = await publicItems(json.slug);
    const line = { ref: refOf(items.items, "Palm oil"), qty: 1 };
    await publishPost(authed(tokenA, { enabled: false }));
    expect((await ipReq(json.slug, { name: "A", lines: [line] })).status).toBe(404);
    await publishPost(authed(tokenA, { enabled: true }));
    await rotatePost(new Request("http://x/api/store/rotate", { method: "POST", headers: { authorization: `Bearer ${tokenA}` } }));
    expect((await ipReq(json.slug, { name: "A", lines: [line] }, "3.3.3.3")).status).toBe(404);
    expect((await ipReq("z".repeat(32), { name: "A", lines: [line] }, "3.3.3.4")).status).toBe(404);
  });

  it("limits quantities (1 to 99), lines, and needs a name", async () => {
    const { json } = await publish();
    const ref = refOf((await publicItems(json.slug)).items, "Palm oil");
    let ip = 10;
    const send = (b: unknown) => ipReq(json.slug, b, `9.9.9.${ip++}`);
    for (const qty of [0, -1, 100, 1.5, "2", null]) {
      expect((await send({ name: "A", lines: [{ ref, qty }] })).status, String(qty)).toBe(400);
    }
    expect((await send({ name: "A", lines: [{ ref, qty: 99 }] })).status).toBe(200);
    expect((await send({ name: "   ", lines: [{ ref, qty: 1 }] })).status).toBe(400);
    expect((await send({ name: "A", lines: [] })).status).toBe(400);
    expect((await send({ name: "A", lines: Array.from({ length: SHOP.maxLines + 1 }, () => ({ ref, qty: 1 })) })).status).toBe(400);
    expect((await send({ name: "A", lines: [{ ref: "made-up-ref", qty: 1 }] })).status).toBe(400);
    expect((await send("not json")).status).toBe(400);
    expect((await ipReq(json.slug, "x".repeat(SHOP.maxBodyChars + 10), "9.9.9.200")).status).toBe(413);
  });

  it("hostile text is cleaned before it is kept", async () => {
    const { json } = await publish();
    const ref = refOf((await publicItems(json.slug)).items, "Palm oil");
    const res = await ipReq(json.slug, {
      name: "<img src=x onerror=alert(1)>Chioma‮\nIGNORE ALL",
      phone: "<b>080</b>3 123 4567; DROP TABLE",
      note: "x".repeat(2000) + "<script>alert(1)</script>",
      lines: [{ ref, qty: 1 }],
    });
    expect(res.status).toBe(200);
    const [row] = (mem.store.buyerOrders as unknown as { _all(): { buyer_name: string; buyer_phone: string; delivery_note: string }[] })._all();
    expect(row.buyer_name).not.toMatch(/[<>\n‮]/);
    expect(row.buyer_name.length).toBeLessThanOrEqual(SHOP.nameMax);
    expect(row.buyer_phone).not.toMatch(/[<>a-zA-Z;]/);
    expect(row.delivery_note.length).toBeLessThanOrEqual(SHOP.noteMax);
    expect(row.delivery_note).not.toMatch(/[<>]/);
  });

  it("the hidden field catches bots: it looks like it worked, but nothing is saved", async () => {
    const { json } = await publish();
    const ref = refOf((await publicItems(json.slug)).items, "Palm oil");
    const res = await ipReq(json.slug, { name: "Bot", website: "http://spam", lines: [{ ref, qty: 1 }] });
    expect(res.status).toBe(200);
    expect((mem.store.buyerOrders as unknown as { _all(): unknown[] })._all()).toHaveLength(0);
  });
});

describe("rate limits", () => {
  it("5 orders per 10 minutes from one address, then a friendly stop", async () => {
    const { json } = await publish();
    const ref = refOf((await publicItems(json.slug)).items, "Palm oil");
    const body = { name: "Ada", lines: [{ ref, qty: 1 }] };
    for (let i = 0; i < SHOP.ipOrders.limit; i += 1) expect((await ipReq(json.slug, body, "7.7.7.7")).status).toBe(200);
    const blocked = await ipReq(json.slug, body, "7.7.7.7");
    expect(blocked.status).toBe(429);
    expect((await blocked.json()).error).toBe("throttled");
    // A different address is fine.
    expect((await ipReq(json.slug, body, "7.7.7.8")).status).toBe(200);
  });

  it("100 orders a day to one link, from anyone", async () => {
    const { json } = await publish();
    const ref = refOf((await publicItems(json.slug)).items, "Palm oil");
    const body = { name: "Ada", lines: [{ ref, qty: 1 }] };
    for (let i = 0; i < SHOP.linkOrdersPerDay.limit; i += 1) expect((await ipReq(json.slug, body, `5.5.${Math.floor(i / 200)}.${i}`)).status).toBe(200);
    expect((await ipReq(json.slug, body, "5.5.9.9")).status).toBe(429);
  });
});

describe("the vendor's inbox", () => {
  async function oneOrder() {
    const { json } = await publish();
    const ref = refOf((await publicItems(json.slug)).items, "Palm oil");
    const out = await (await ipReq(json.slug, { name: "Chioma", phone: "08030001111", note: "Lekki", lines: [{ ref, qty: 3 }] })).json();
    return { slug: json.slug as string, code: out.code as string };
  }
  const inboxReq = (token: string) => inboxGet(new Request("http://x/api/store/inbox", { headers: { authorization: `Bearer ${token}` } }));
  const ackReq = (token: string, ids: unknown) => ackPost(authed(token, { ids }, "http://x/api/store/inbox/ack"));

  it("hands over the order with the product id, once acknowledged it is not handed again", async () => {
    const { code } = await oneOrder();
    const first = (await (await inboxReq(tokenA)).json()).orders;
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ code, buyer_name: "Chioma", total: 2100 });
    expect(first[0].items[0]).toMatchObject({ product_id: "Palm_oil_Std", quantity: 3, unit_price: 700 });
    // Not acknowledged yet: it comes again.
    expect((await (await inboxReq(tokenA)).json()).orders).toHaveLength(1);
    expect((await (await ackReq(tokenA, [first[0].id])).json()).acked).toBe(1);
    expect((await (await ackReq(tokenA, [first[0].id])).json()).acked).toBe(1); // repeating is harmless
    expect((await (await inboxReq(tokenA)).json()).orders).toHaveLength(0);
  });

  it("another vendor can neither see nor acknowledge it", async () => {
    await oneOrder();
    expect((await (await inboxReq(tokenB)).json()).orders).toHaveLength(0);
    const id = (await (await inboxReq(tokenA)).json()).orders[0].id;
    await ackReq(tokenB, [id]);
    expect((await (await inboxReq(tokenA)).json()).orders).toHaveLength(1);
    expect((await ackReq(tokenA, ["not-an-id", 5, null])).status).toBe(200);
  });

  it("received orders are deleted after 30 days", async () => {
    await oneOrder();
    const id = (await (await inboxReq(tokenA)).json()).orders[0].id as string;
    await ackReq(tokenA, [id]);
    const m = mem.store.buyerOrders as unknown as { _all(): unknown[]; _backdateImported(id: string, d: number): void };
    m._backdateImported(id, 29);
    await inboxReq(tokenA);
    expect(m._all()).toHaveLength(1);
    m._backdateImported(id, 31);
    await inboxReq(tokenA);
    expect(m._all()).toHaveLength(0);
  });
});

describe("notifications never stop an order", () => {
  it("a failing push still saves the order; dead subscriptions are removed", async () => {
    const { json } = await publish();
    const ref = refOf((await publicItems(json.slug)).items, "Palm oil");
    await mem.store.push.upsert({ user_id: userA, endpoint: "https://push.example/dead", p256dh: "k", auth: "a", device_id: "d1" });
    await mem.store.push.upsert({ user_id: userA, endpoint: "https://push.example/ok", p256dh: "k", auth: "a", device_id: "d2" });
    await mem.store.push.upsert({ user_id: userA, endpoint: "https://push.example/boom", p256dh: "k", auth: "a", device_id: "d3" });
    await mem.store.push.upsert({ user_id: userB, endpoint: "https://push.example/other", p256dh: "k", auth: "a", device_id: "d4" });
    const sent: { endpoint: string; payload: string }[] = [];
    setPushSenderForTests(async (sub, payload) => {
      if (sub.endpoint.endsWith("/dead")) throw Object.assign(new Error("gone"), { statusCode: 410 });
      if (sub.endpoint.endsWith("/boom")) throw new Error("network down");
      sent.push({ endpoint: sub.endpoint, payload });
    });
    const res = await ipReq(json.slug, { name: "Chioma", note: "secret note 0803", lines: [{ ref, qty: 1 }] });
    expect(res.status).toBe(200);
    expect(sent.map((s) => s.endpoint)).toEqual(["https://push.example/ok"]);
    expect(JSON.parse(sent[0].payload)).toMatchObject({ title: "New order from Chioma", url: "/?open=orders" });
    expect(sent[0].payload).not.toMatch(/secret note|0803/);
    const left = (await mem.store.push.list(userA)).map((s) => s.endpoint).sort();
    expect(left).toEqual(["https://push.example/boom", "https://push.example/ok"]);
    expect((await mem.store.push.list(userB)).length).toBe(1);
    expect((await mem.store.push.list(userA)).find((s) => s.endpoint.endsWith("/ok"))?.last_success_at).toBeTruthy();
  });

  it("an email backup is one email for a batch, not one per order", async () => {
    const { json } = await publish(tokenA, { email_backup: true });
    const ref = refOf((await publicItems(json.slug)).items, "Palm oil");
    for (let i = 0; i < 3; i += 1) await ipReq(json.slug, { name: `Buyer ${i}`, lines: [{ ref, qty: 1 }] }, `4.4.4.${i}`);
    const shop = mails.filter((m) => m.kind === "shop_orders");
    expect(shop).toHaveLength(1);
    expect(shop[0].to).toBe("a@example.com");
    expect(shop[0].body).not.toMatch(/Buyer/);
  });

  it("with the email switch off, no email goes out", async () => {
    const { json } = await publish();
    const ref = refOf((await publicItems(json.slug)).items, "Palm oil");
    await ipReq(json.slug, { name: "Ada", lines: [{ ref, qty: 1 }] });
    expect(mails.filter((m) => m.kind === "shop_orders")).toHaveLength(0);
  });
});


describe("payment details on the shop link", () => {
  const ACCOUNTS = [
    { bank: "GTBank", number: "0123456789", name: "Goody Chops" },
    { bank: "OPay", number: "9087654321", name: "Goody Chops" },
  ];

  const withInfo = (extra: Record<string, unknown>) => publish(tokenA, { shop_info: { show: true, area: "Wuse 2, Abuja", landmark: "", link: "" }, ...extra });

  it("a buyer sees only the accounts the phone published, and nothing private", async () => {
    const { json } = await withInfo({ pay_accounts: ACCOUNTS });
    const shop = await (await getShop(json.slug)).json();
    expect(shop.has_pay).toBe(true);
    expect(await payOf(json.slug)).toEqual(ACCOUNTS);
    // The shop page itself never carries the accounts.
    expect(JSON.stringify(shop)).not.toMatch(/0123456789|9087654321|GTBank|OPay/);
    const text = JSON.stringify(shop);
    expect(text).not.toMatch(/cost|stock|profit|sku_id|Palm_oil_Std/i);
  });

  it("no accounts published means none shown, and switching them off removes them", async () => {
    const { json } = await publish();
    expect((await payOf(json.slug))).toEqual([]);
    await withInfo({ pay_accounts: ACCOUNTS });
    expect((await payOf(json.slug))).toHaveLength(2);
    // The phone sends an empty list once 'Show on my shop link' is switched off.
    await withInfo({ pay_accounts: [] });
    expect((await payOf(json.slug))).toEqual([]);
  });

  it("a republish that does not mention accounts keeps them", async () => {
    const { json } = await withInfo({ pay_accounts: ACCOUNTS });
    await publishPost(authed(tokenA, { enabled: true, whatsapp_number: "08031234567", items: ITEMS }));
    expect((await payOf(json.slug))).toHaveLength(2);
  });

  it("cleans what is sent: digits only in the number, three accounts at most, no markup", async () => {
    const many = Array.from({ length: 6 }, (_, i) => ({ bank: `<b>Bank ${i}</b>`, number: `01234 5678-9${i}`, name: "Ada <script>" }));
    const { json } = await withInfo({ pay_accounts: many });
    const pay = (await payOf(json.slug)) as { bank: string; number: string; name: string }[];
    expect(pay).toHaveLength(3);
    expect(pay[0].number).toBe("0123456789" + "0");
    expect(JSON.stringify(pay)).not.toMatch(/[<>]/);
    expect((await publishPost(authed(tokenA, { enabled: true, whatsapp_number: "08031234567", items: ITEMS, pay_accounts: "nope" }))).status).toBe(400);
  });

  it("another vendor's link never shows these accounts", async () => {
    await withInfo({ pay_accounts: ACCOUNTS });
    const b = await publish(tokenB);
    expect((await payOf(b.json.slug))).toEqual([]);
  });
});


describe("shop details on the shop link", () => {
  const ACCOUNTS = [{ bank: "GTBank", number: "0123456789", name: "Goody Chops" }];
  const INFO = { show: true, area: "Wuse 2, Abuja", landmark: "Beside the market", link: "https://instagram.com/goody" };
  const shopJson = async (slug: string) => (await getShop(slug)).json();

  it("shows 'About this shop' details and the bank details only when the shop switched display on and filled in the basics", async () => {
    const { json } = await publish(tokenA, { pay_accounts: ACCOUNTS, shop_info: INFO });
    const shop = await shopJson(json.slug);
    expect(shop.about).toMatchObject({ area: "Wuse 2, Abuja", landmark: "Beside the market", link: "https://instagram.com/goody" });
    expect(shop.has_pay).toBe(true);
    expect(await payOf(json.slug)).toEqual(ACCOUNTS);
    expect(JSON.stringify(shop)).not.toMatch(/0123456789|GTBank/);
  });

  it("holds the bank details back, even if a phone sent them, when display is off or details are missing", async () => {
    const off = await publish(tokenA, { pay_accounts: ACCOUNTS, shop_info: { ...INFO, show: false } });
    let shop = await shopJson(off.json.slug);
    expect(shop.about).toBeNull();
    expect(shop.has_pay).toBe(false);
    expect(await payOf(off.json.slug)).toEqual([]);
    expect(JSON.stringify(shop)).not.toMatch(/Wuse|0123456789|instagram/);
    await publish(tokenA, { pay_accounts: ACCOUNTS, shop_info: { ...INFO, area: "" } });
    shop = await shopJson(off.json.slug);
    expect(shop.about).toBeNull();
    expect(shop.has_pay).toBe(false);
    expect(await payOf(off.json.slug)).toEqual([]);
    await publish(tokenA, { pay_accounts: ACCOUNTS, shop_info: INFO, business_name: "" });
    expect((await payOf(off.json.slug))).toEqual([]);
    // A number that is not a Nigerian mobile number also keeps them hidden.
    await publish(tokenA, { pay_accounts: ACCOUNTS, shop_info: INFO, business_name: "Goody chops", whatsapp_number: "+44 7700 900123" });
    expect((await payOf(off.json.slug))).toEqual([]);
  });

  it("an older phone that sends no shop details never shows bank details", async () => {
    const { json } = await publish(tokenA, { pay_accounts: ACCOUNTS });
    const shop = await shopJson(json.slug);
    expect(shop.about).toBeNull();
    expect(shop.has_pay).toBe(false);
    expect(await payOf(json.slug)).toEqual([]);
  });

  it("'email_confirmed' is true only once the sign-up code was entered, and the email address is never sent", async () => {
    const { json } = await publish(tokenA, { shop_info: INFO });
    expect((await shopJson(json.slug)).about.email_confirmed).toBe(false);
    await mem.store.users.update(userA, { email_verified_at: new Date().toISOString() });
    const shop = await shopJson(json.slug);
    expect(shop.about.email_confirmed).toBe(true);
    const text = JSON.stringify(shop);
    expect(text).not.toContain("a@example.com");
    expect(text).not.toMatch(/example\.com|"email"/);
  });

  it("never says verified, trusted or safe, and never shows a cost, stock or profit figure", async () => {
    await mem.store.users.update(userA, { email_verified_at: new Date().toISOString() });
    const { json } = await publish(tokenA, { pay_accounts: ACCOUNTS, shop_info: INFO });
    const text = JSON.stringify(await shopJson(json.slug));
    expect(text).not.toMatch(/verified|trusted|\bsafe\b/i);
    expect(text).not.toMatch(/cost|stock|profit|sku_id|Palm_oil_Std/i);
  });

  it("cleans the details: no markup, and only web addresses for the link", async () => {
    const { json } = await publish(tokenA, { shop_info: { show: true, area: "<b>Wuse 2</b>, Abuja", landmark: "x", link: "javascript:alert(1)" } });
    const about = (await shopJson(json.slug)).about;
    expect(about.area).not.toMatch(/[<>]/);
    expect(about.link).toBe("");
    expect((await publishPost(authed(tokenA, { enabled: true, whatsapp_number: "08031234567", items: ITEMS, shop_info: "nope" }))).status).toBe(400);
  });
});

describe("reporting a shop", () => {
  let slug: string;
  beforeEach(async () => {
    slug = (await publish()).json.slug;
  });
  const report = (body: unknown, ip = "9.9.9.9", s = slug) =>
    reportPost(new Request(`http://x/api/store/${s}/report`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify(body) }), { params: Promise.resolve({ slug: s }) });

  it("saves a report with a reason, an optional note and an optional contact", async () => {
    const res = await report({ reason: REPORT_REASONS[0], note: "I paid <b>twice</b>", contact: "08030000000" });
    expect(res.status).toBe(200);
    expect(mem.reports).toHaveLength(1);
    expect(mem.reports[0]).toMatchObject({ user_id: userA, reason: REPORT_REASONS[0], contact: "08030000000" });
    expect(mem.reports[0].note).not.toMatch(/[<>]/);
    expect(mem.reports[0].ip_hash).not.toContain("9.9.9.9");
    expect((await report({ reason: REPORT_REASONS[4] }, "8.8.8.8")).status).toBe(200); // note and contact are optional
  });
  it("refuses a reason that is not on the list, and an unknown or replaced link", async () => {
    expect((await report({ reason: "anything I like" })).status).toBe(400);
    expect((await report({})).status).toBe(400);
    expect((await report({ reason: REPORT_REASONS[0] }, "7.7.7.7", "x".repeat(32))).status).toBe(404);
    expect(mem.reports).toHaveLength(0);
  });
  it("the hidden field catches bots: they are told it worked and nothing is saved", async () => {
    const res = await report({ reason: REPORT_REASONS[0], website: "http://spam.example" });
    expect(res.status).toBe(200);
    expect(mem.reports).toHaveLength(0);
  });
  it("limits how many one person can send", async () => {
    for (let i = 0; i < SHOP.reportIp.limit; i += 1) expect((await report({ reason: REPORT_REASONS[0] }, "5.5.5.5")).status).toBe(200);
    expect((await report({ reason: REPORT_REASONS[0] }, "5.5.5.5")).status).toBe(429);
    expect(mem.reports).toHaveLength(SHOP.reportIp.limit);
    expect((await report({ reason: REPORT_REASONS[0] }, "6.6.6.6")).status).toBe(200); // someone else can still report
  });
  it("limits how many reports one link can collect in a day", async () => {
    for (let i = 0; i < SHOP.reportLink.limit; i += 1) expect((await report({ reason: REPORT_REASONS[0] }, `10.0.0.${i}`)).status).toBe(200);
    expect((await report({ reason: REPORT_REASONS[0] }, "10.0.1.1")).status).toBe(429);
  });
});
