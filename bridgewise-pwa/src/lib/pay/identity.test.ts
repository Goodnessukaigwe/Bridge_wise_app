import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadBusiness, saveBusiness, savePay } from "@/lib/business";
import { db } from "@/lib/db/dexie";
import { identityMissing, mayShowBank, nigerianMobile, normaliseIdentity, normaliseLink, phoneProblem, publishedShopInfo, tidyPhone } from "@/lib/pay/identity";
import { currentShopData } from "@/lib/shop/client";
import type { PaySettings } from "@/lib/pay/accounts";

vi.mock("@/lib/auth/client", () => ({ currentAccount: () => ({ userId: "u1", email: "v@example.com" }), authFetch: async () => new Response("{}") }));

const store = new Map<string, string>();
beforeEach(async () => {
  await db.delete();
  await db.open();
  store.clear();
  vi.stubGlobal("window", { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) }, dispatchEvent: () => true });
  vi.stubGlobal("Event", class { constructor(public type: string) {} });
  vi.stubGlobal("navigator", { onLine: true });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await db.delete();
});

const PAY: PaySettings = { accounts: [{ id: "a1", bank: "GTBank", number: "0123456789", name: "Goody Chops", main: true }], showOnLink: true, useInMessages: true };

describe("the phone number", () => {
  it("accepts Nigerian mobile numbers with or without +234 and gives one format", () => {
    for (const v of ["08031234567", "0803 123 4567", "+234 803 123 4567", "2348031234567", "8031234567", "+2340803 123 4567", "0803-123-4567"]) {
      expect(nigerianMobile(v)).toBe("2348031234567");
    }
    expect(tidyPhone("+2348031234567")).toBe("0803 123 4567");
  });
  it("only checks the format, and says so by never claiming it is confirmed", () => {
    for (const v of ["12345", "0803123", "+44 7700 900123", "0603 123 4567", "abc"]) expect(nigerianMobile(v)).toBeNull();
    expect(phoneProblem("0803 123 4567")).toBeNull();
    expect(phoneProblem("")).toBeNull();
    expect(phoneProblem("12345")).toMatch(/Nigerian mobile number/);
    expect(phoneProblem("12345")).not.toMatch(/verif|confirm|safe/i);
  });
});

describe("the link", () => {
  it("turns what people type into a plain web address and refuses anything else", () => {
    expect(normaliseLink("instagram.com/goodychops")).toBe("https://instagram.com/goodychops");
    expect(normaliseLink("@goodychops")).toBe("https://instagram.com/goodychops");
    expect(normaliseLink("https://www.goody.ng/shop")).toBe("https://www.goody.ng/shop");
    expect(normaliseLink("")).toBeNull();
    for (const bad of ["javascript:alert(1)", "data:text/html,hi", "mailto:a@b.com", "not a link", "ftp://x.com", "localhost"]) expect(normaliseLink(bad)).toBeNull();
  });
});

describe("a bank account needs the shop details first", () => {
  it("is blocked until shop name, phone number and area and city are all filled in", () => {
    expect(identityMissing(null)).toEqual(["name", "phone", "area"]);
    expect(identityMissing({ name: "Goody chops", phone: "08031234567" })).toEqual(["area"]);
    expect(identityMissing({ name: "Goody chops", phone: "12345", shop: { area: "Wuse 2, Abuja" } })).toEqual(["phone"]);
    expect(identityMissing({ name: "  ", phone: "08031234567", shop: { area: "Wuse 2, Abuja" } })).toEqual(["name"]);
    // Once filled in, the block is gone.
    expect(identityMissing({ name: "Goody chops", phone: "08031234567", shop: { area: "Wuse 2, Abuja" } })).toEqual([]);
  });
  it("nothing reaches the shop link until it is complete, and the link updates once it is", async () => {
    saveBusiness({ name: "Goody chops", phone: "08031234567" });
    savePay(PAY);
    expect((await currentShopData()).pay_accounts).toEqual([]);
    saveBusiness({ ...loadBusiness()!, shop: normaliseIdentity({ area: "Wuse 2, Abuja", showOnLink: true }) });
    const d = await currentShopData();
    expect(d.pay_accounts).toHaveLength(1);
    expect(d.shop_info).toMatchObject({ show: true, area: "Wuse 2, Abuja" });
  });
  it("bank details cannot be shown while the display switch is off, and nothing about the location is published", async () => {
    saveBusiness({ name: "Goody chops", phone: "08031234567", shop: normaliseIdentity({ area: "Wuse 2, Abuja", landmark: "Near the market", link: "instagram.com/x", showOnLink: false }) });
    savePay(PAY);
    const b = loadBusiness()!;
    expect(mayShowBank(b)).toBe(false);
    const d = await currentShopData();
    expect(d.pay_accounts).toEqual([]);
    expect(d.shop_info).toEqual({ show: false, area: "", landmark: "", link: "" });
    expect(publishedShopInfo(b).area).toBe("");
  });
  it("the details are saved with the business details and change what is republished", async () => {
    saveBusiness({ name: "Goody chops", phone: "08031234567", shop: normaliseIdentity({ area: "Wuse 2, Abuja" }) });
    savePay(PAY);
    const first = await currentShopData();
    saveBusiness({ ...loadBusiness()!, shop: normaliseIdentity({ area: "Garki, Abuja" }) });
    expect((await currentShopData()).fp).not.toBe(first.fp);
    expect(loadBusiness()!.shop?.area).toBe("Garki, Abuja");
    expect(loadBusiness()!.pay?.accounts).toHaveLength(1); // the accounts were not disturbed
  });
});
