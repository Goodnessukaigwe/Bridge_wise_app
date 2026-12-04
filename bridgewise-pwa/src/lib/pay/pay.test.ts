import "fake-indexeddb/auto";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PayCard } from "@/components/shop/PayCard";
import { markPaidFromAlert } from "@/lib/alert/apply";
import { matchAlert } from "@/lib/alert/match";
import { readAlert } from "@/lib/alert/read";
import { loadBusiness, saveBusiness, savePay } from "@/lib/business";
import { db } from "@/lib/db/dexie";
import { createProduct } from "@/lib/db/products";
import { commitConfirmedOrder, createPendingOrder } from "@/lib/db/transactions";
import { MAX_ACCOUNTS, movesMoney, normalisePay, numberHint, paymentDetailsMessage, publicAccounts, type PaySettings } from "@/lib/pay/accounts";
import { searchBanks } from "@/lib/pay/banks";
import { currentShopData } from "@/lib/shop/client";
import { amountToCopy, buildPaidMessage } from "@/lib/shop/message";

// The test runner compiles JSX the classic way, so the component finds React here.
(globalThis as { React?: unknown }).React = React;

const sent: { url: string; body: string }[] = [];
let aiOk = true;
vi.mock("@/lib/auth/client", () => ({
  currentAccount: () => ({ userId: "u1", email: "v@example.com" }),
  authFetch: async (url: string, init?: RequestInit) => {
    sent.push({ url, body: String(init?.body) });
    if (!aiOk) throw new TypeError("network");
    return new Response(JSON.stringify({ fields: { direction: "credit", amount: 30000, sender: "Chioma Okafor", reference: "A7K2", bank: "GTBank", at: null } }), { status: 200 });
  },
}));

const store = new Map<string, string>();
beforeEach(async () => {
  await db.delete();
  await db.open();
  store.clear();
  sent.length = 0;
  aiOk = true;
  vi.stubGlobal("window", {
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) },
    dispatchEvent: () => true,
  });
  vi.stubGlobal("Event", class { constructor(public type: string) {} });
  vi.stubGlobal("navigator", { onLine: true });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await db.delete();
});

const SHOP = { area: "Wuse 2, Abuja", landmark: "", link: "", showOnLink: true };
const GT = { id: "a1", bank: "GTBank", number: "0123456789", name: "Goody Chops", main: true };
const OP = { id: "a2", bank: "OPay", number: "8031234567", name: "Goody Chops", main: false };
const settings = (over: Partial<PaySettings> = {}): PaySettings => ({ accounts: [GT], showOnLink: true, useInMessages: true, ...over });

describe("saving payment details", () => {
  it("allows up to three accounts, one of them main, and drops empty ones", () => {
    const n = normalisePay({ accounts: [{ id: "x", bank: "", number: "", name: "" }, GT, OP, { ...GT, id: "a3" }, { ...GT, id: "a4" }] });
    expect(n.accounts).toHaveLength(MAX_ACCOUNTS);
    expect(n.accounts.filter((a) => a.main)).toHaveLength(1);
    expect(normalisePay({ accounts: [{ ...GT, main: false }] }).accounts[0].main).toBe(true);
    expect(normalisePay(undefined)).toMatchObject({ accounts: [], showOnLink: true, useInMessages: true });
  });
  it("every field is optional and a wrong length only gives a gentle hint", () => {
    expect(normalisePay({ accounts: [{ id: "a", bank: "", number: "", name: "Goody Chops" }] }).accounts).toHaveLength(1);
    expect(numberHint("")).toBeNull();
    expect(numberHint("0123456789")).toBeNull();
    expect(numberHint("01234")).toMatch(/10 digits/);
    expect(numberHint("abc")).toMatch(/digits/);
  });
  it("the bank list can be searched, including common short names", () => {
    expect(searchBanks("gt").map((b) => b.name)).toContain("GTBank");
    expect(searchBanks("opay")[0].name).toBe("OPay");
    expect(searchBanks("moni").map((b) => b.name)).toContain("Moniepoint");
    expect(searchBanks("").length).toBeGreaterThan(25);
  });
  it("needs the password only when money would move: a number, bank or name edited, or an account removed", () => {
    const before = settings({ accounts: [GT, OP] });
    expect(movesMoney(before, { ...before, showOnLink: false, useInMessages: false })).toBe(false);
    expect(movesMoney(before, normalisePay({ ...before, accounts: [{ ...GT, number: "0123456780" }, OP] }))).toBe(true);
    expect(movesMoney(before, normalisePay({ ...before, accounts: [{ ...GT, name: "Someone Else" }, OP] }))).toBe(true);
    expect(movesMoney(before, normalisePay({ ...before, accounts: [GT] }))).toBe(true);
    expect(movesMoney(before, normalisePay({ ...before, accounts: [GT, OP, { id: "a3", bank: "Kuda", number: "1", name: "x" }] }))).toBe(false); // adding is not changing
  });
  it("is saved with the business details and does not disturb them", () => {
    saveBusiness({ name: "Goody chops", phone: "08031234567" });
    expect(savePay(settings({ changedAt: 1_700_000_000_000 }))).toBe(true);
    const b = loadBusiness()!;
    expect(b).toMatchObject({ name: "Goody chops", phone: "08031234567" });
    expect(b.pay?.accounts[0].number).toBe("0123456789");
    expect(b.pay?.changedAt).toBe(1_700_000_000_000);
    // Saving the business form again keeps the accounts.
    saveBusiness({ name: "Goody chops 2", phone: "08031234567", pay: b.pay });
    expect(loadBusiness()!.pay?.accounts).toHaveLength(1);
  });
});

describe("what goes on the shop link", () => {
  it("publishes accounts only while 'Show on my shop link' is on, main first, three fields only", () => {
    expect(publicAccounts(settings({ accounts: [OP, { ...GT, main: true }].map((a, i) => ({ ...a, main: i === 1 })) }))).toEqual([
      { bank: "GTBank", number: "0123456789", name: "Goody Chops" },
      { bank: "OPay", number: "8031234567", name: "Goody Chops" },
    ]);
    expect(publicAccounts(settings({ showOnLink: false }))).toEqual([]);
    expect(publicAccounts(undefined)).toEqual([]);
  });
  it("changing the details changes what is republished, so the link updates when the vendor is online", async () => {
    saveBusiness({ name: "Goody chops", phone: "08031234567", shop: SHOP });
    savePay(settings());
    const on = await currentShopData();
    expect(on.pay_accounts).toHaveLength(1);
    savePay(settings({ showOnLink: false }));
    const off = await currentShopData();
    expect(off.pay_accounts).toEqual([]);
    expect(off.fp).not.toBe(on.fp);
    savePay(settings({ accounts: [{ ...GT, number: "0123456780" }] }));
    expect((await currentShopData()).fp).not.toBe(on.fp);
  });
  it("no cost or stock figure is ever in what is published", async () => {
    await createProduct({ name: "Palm oil", price: 700, cost: 500, qty: 28 });
    saveBusiness({ name: "Goody chops", phone: "08031234567", shop: SHOP });
    savePay(settings());
    const d = await currentShopData();
    expect(JSON.stringify(d)).not.toMatch(/cost|stock_qty|"qty"|\b500\b|\b28\b/);
  });
});

describe("the buyer's Pay to card", () => {
  const card = (props: Partial<Parameters<typeof PayCard>[0]> = {}) =>
    renderToStaticMarkup(createElement(PayCard, { accounts: [{ bank: "GTBank", number: "0123456789", name: "Goody Chops" }], total: 45000, hasUnpriced: false, code: "A7K2", whatsapp: "2348031234567", shopName: "Goody chops", ...props }));
  it("shows the bank, a large account number, the name, the amount, the reference line and the copy buttons", () => {
    const h = card();
    expect(h).toContain("Pay to");
    expect(h).toContain("GTBank");
    expect(h).toContain("0123456789");
    expect(h).toContain("Goody Chops");
    expect(h).toContain("₦45,000");
    expect(h).toContain("Copy account number");
    expect(h).toContain("Copy amount");
    expect(h).toContain("A7K2");
    expect(h).toContain("as the reference if your bank lets you");
    expect(h).toContain("Send your transfer receipt in the chat too.");
    expect(h).not.toContain("Other ways to pay");
  });
  it("'I have paid' opens WhatsApp to the shop with the ready message", () => {
    const h = card();
    const href = /href="([^"]+)"/.exec(h)![1].replace(/&amp;/g, "&");
    expect(href.startsWith("https://wa.me/2348031234567?text=")).toBe(true);
    expect(decodeURIComponent(href.split("text=")[1])).toBe("Hello, I have paid ₦45,000 for order A7K2.");
    expect(buildPaidMessage({ code: "A7K2", total: 45000 })).toBe("Hello, I have paid ₦45,000 for order A7K2.");
    expect(amountToCopy(45000)).toBe("45000");
  });
  it("with several accounts, the main one is first and the rest are under 'Other ways to pay'", () => {
    const h = card({ accounts: [{ bank: "GTBank", number: "0123456789", name: "Goody Chops" }, { bank: "OPay", number: "8031234567", name: "Goody Chops" }] });
    expect(h.indexOf("0123456789")).toBeLessThan(h.indexOf("Other ways to pay"));
    expect(h.indexOf("Other ways to pay")).toBeLessThan(h.indexOf("8031234567"));
  });
  it("with no details saved, says the shop will send them on WhatsApp and shows no account", () => {
    const h = card({ accounts: [] });
    expect(h).toContain("Goody chops will send you payment details on WhatsApp.");
    expect(h).not.toContain("Copy account number");
    expect(h).not.toContain("I have paid");
  });
  it("does not invent an amount when some items have no price", () => {
    const h = card({ hasUnpriced: true });
    expect(h).toContain("The shop will confirm the amount");
    expect(h).not.toContain("Copy amount");
  });
});

describe("'Send payment details' to a customer", () => {
  it("is the ready message, with the total and the main account", () => {
    expect(paymentDetailsMessage({ customer: "Chioma", total: 30000, settings: settings(), shopName: "Goody Chops" })).toBe(
      "Hello Chioma, thank you for your order from Goody Chops. Your total is ₦30,000. Please pay to GTBank, 0123456789, Goody Chops. Please confirm with me on this chat before you pay. Send the alert here after paying.",
    );
    expect(paymentDetailsMessage({ customer: "Chioma", total: 30000, settings: settings() })).toContain("thank you for your order. Your total");
  });
  it("mentions other accounts, copes with no total or name, and stays off when switched off or empty", () => {
    const m = paymentDetailsMessage({ customer: null, total: null, settings: settings({ accounts: [GT, OP] }) })!;
    expect(m).toContain("Hello, thank you for your order.");
    expect(m).toContain("Please confirm with me on this chat before you pay.");
    expect(m).not.toContain("Your total");
    expect(m).toContain("You can also pay to OPay, 8031234567, Goody Chops.");
    expect(paymentDetailsMessage({ customer: "A", total: 1, settings: settings({ useInMessages: false }) })).toBeNull();
    expect(paymentDetailsMessage({ customer: "A", total: 1, settings: settings({ accounts: [] }) })).toBeNull();
    expect(paymentDetailsMessage({ customer: "A", total: 1, settings: undefined })).toBeNull();
  });
});

describe("reading an alert: what leaves the phone", () => {
  const ALERT = "GTBank Alert: Acct:0123456789 Amt:NGN30,000.00 CR Desc:TRF FROM CHIOMA OKAFOR Date:04-Dec-2026 14:14 Avail Bal:NGN145,200.50";
  beforeEach(() => vi.stubGlobal("window", { localStorage: { getItem: (k: string) => (k === "onrecord_ai_consent_v1" ? "1" : (store.get(k) ?? null)), setItem: () => {}, removeItem: () => {} }, dispatchEvent: () => true }));

  it("the balance and the account number never reach the server", async () => {
    const r = await readAlert(ALERT);
    expect(r.source).toBe("ai");
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe("/api/alert");
    expect(sent[0].body).not.toMatch(/145,200|145200|Bal/i);
    expect(sent[0].body).not.toContain("0123456789");
    expect(sent[0].body).toContain("30,000.00");
    expect(r.fields).toMatchObject({ direction: "credit", amount: 30000 });
  });
  it("falls back to the basic reader with no connection", async () => {
    aiOk = false;
    const r = await readAlert(ALERT);
    expect(r.source).toBe("offline");
    expect(r.fields).toMatchObject({ direction: "credit", amount: 30000 });
    vi.stubGlobal("navigator", { onLine: false });
    sent.length = 0;
    expect((await readAlert(ALERT)).source).toBe("offline");
    expect(sent).toHaveLength(0);
  });
  it("sends nothing when the vendor has not agreed to AI reading", async () => {
    vi.stubGlobal("window", { localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} }, dispatchEvent: () => true });
    const r = await readAlert(ALERT);
    expect(r.source).toBe("offline");
    expect(sent).toHaveLength(0);
  });
});

describe("marking paid from an alert", () => {
  it("a match changes nothing: only the vendor's tap does, through Confirm Sale", async () => {
    const [oil] = await createProduct({ name: "Palm oil", price: 700, cost: 500, qty: 10 });
    const o = await createPendingOrder({ customer_name: "Chioma Okafor", items: [{ product_id: oil.sku_id, quantity: 2 }] });
    const fields = { direction: "credit" as const, amount: 1400, sender: "OKAFOR CHIOMA", reference: "", bank: "", at: "2026-12-04T14:14" };
    const orders = await db.orders.toArray();
    const m = matchAlert(fields, orders);
    expect(m.candidates[0].order.order_id).toBe(o.order_id);
    // Matching, even a 'Very likely' one, is only a suggestion.
    expect((await db.orders.get(o.order_id))!.status).toBe("PENDING_INQUIRY");
    expect((await db.inventory.get(oil.sku_id))!.stock_qty).toBe(10);
    expect(await db.ledger_entries.count()).toBe(0);

    const r = await markPaidFromAlert(o.order_id, fields, "fp1", "Chioma Okafor");
    expect(r).toMatchObject({ ok: true, outcome: "committed" });
    expect((await db.orders.get(o.order_id))!.paid_note).toBe("Paid by transfer, ₦1,400, 4 December at 2:14 pm");
    expect((await db.inventory.get(oil.sku_id))!.stock_qty).toBe(8);
    expect(await db.ledger_entries.count()).toBe(1);
    expect(JSON.stringify(await db.orders.get(o.order_id))).not.toMatch(/OKAFOR CHIOMA|Avail|Bal/);
  });
  it("is safe to tap twice: nothing is taken from stock or money a second time", async () => {
    const [oil] = await createProduct({ name: "Palm oil", price: 700, qty: 10 });
    const o = await createPendingOrder({ customer_name: "Ada", items: [{ product_id: oil.sku_id, quantity: 1 }] });
    const f = { direction: "credit" as const, amount: 700, sender: "Ada", reference: "", bank: "", at: null };
    await markPaidFromAlert(o.order_id, f, "fp", "Ada");
    const again = await markPaidFromAlert(o.order_id, f, "fp", "Ada");
    expect(again).toMatchObject({ ok: true, outcome: "noop" });
    expect((await db.inventory.get(oil.sku_id))!.stock_qty).toBe(9);
    expect(await db.ledger_entries.count()).toBe(1);
  });
  it("out-of-stock rules still block it, and nothing changes", async () => {
    const [oil] = await createProduct({ name: "Palm oil", price: 700, qty: 1 });
    const o = await createPendingOrder({ customer_name: "Ada", items: [{ product_id: oil.sku_id, quantity: 3 }] });
    const r = await markPaidFromAlert(o.order_id, { direction: "credit", amount: 2100, sender: "Ada", reference: "", bank: "", at: null }, "fp", "Ada");
    expect(r).toMatchObject({ ok: false, outcome: "aborted", reason: "out_of_stock" });
    expect((await db.orders.get(o.order_id))!.status).toBe("PENDING_INQUIRY");
    expect((await db.orders.get(o.order_id))!.paid_note).toBeUndefined();
    expect((await db.inventory.get(oil.sku_id))!.stock_qty).toBe(1);
    expect(await db.ledger_entries.count()).toBe(0);
    // And it is the same function a normal Confirm Sale uses.
    expect(await commitConfirmedOrder(o.order_id)).toMatchObject({ ok: false, reason: "out_of_stock" });
  });
});
