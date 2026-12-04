import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AboutShop } from "@/components/shop/AboutShop";
import { BEFORE_YOU_PAY_WARNING, CONFIRM_REMINDER, PayFlowView, type PayFlowViewProps } from "@/components/shop/PayFlow";
import { hasTappedWhatsApp, markTappedWhatsApp } from "@/lib/shop/contact";
import type { PublicShop } from "@/lib/shop/types";

(globalThis as { React?: unknown }).React = React;

const ACCOUNTS = [{ bank: "GTBank", number: "0123456789", name: "Goody Chops" }];
const view = (over: Partial<PayFlowViewProps> = {}) =>
  renderToStaticMarkup(
    createElement(PayFlowView, {
      shopName: "Goody chops",
      phoneText: "0803 123 4567",
      area: "Wuse 2, Abuja",
      whatsapp: "2348031234567",
      messageText: "Hello, this is Ada. Order A7K2. Total ₦45,000.",
      hasPay: true,
      accounts: null,
      total: 45000,
      hasUnpriced: false,
      code: "A7K2",
      tapped: false,
      onTapWhatsApp: () => {},
      onReveal: () => {},
      ...over,
    }),
  );

describe("the two-step 'Before you pay' flow", () => {
  it("step 1 shows the shop, the WhatsApp button and the warning, and no account", () => {
    const h = view();
    expect(h).toContain("Before you pay");
    expect(h).toContain("Goody chops");
    expect(h).toContain("0803 123 4567");
    expect(h).toContain("Wuse 2, Abuja");
    expect(h).toContain("Message the shop on WhatsApp");
    expect(h).toContain(BEFORE_YOU_PAY_WARNING);
    expect(h).toContain("OnRecord does not keep a record of payments between you and the shop, and cannot get your money back.");
    expect(h).toContain("These details were given by the shop. OnRecord has not checked them.");
    const href = /href="([^"]+)"/.exec(h)![1].replace(/&amp;/g, "&");
    expect(decodeURIComponent(href.split("text=")[1])).toContain("A7K2");
    expect(decodeURIComponent(href.split("text=")[1])).toContain("₦45,000");
  });
  it("never exposes the bank details, or the step 2 button, before the WhatsApp button has been tapped", () => {
    const h = view({ tapped: false, accounts: ACCOUNTS }); // even if the accounts were somehow already loaded
    for (const secret of ["0123456789", "GTBank", "Pay to", "show payment details", "Copy account number"]) expect(h).not.toContain(secret);
  });
  it("after the tap, step 2 shows but the account stays hidden until the buyer asks", () => {
    const h = view({ tapped: true });
    expect(h).toContain("I have contacted the shop, show payment details");
    expect(h).not.toContain("0123456789");
    expect(h).not.toContain("GTBank");
  });
  it("revealed: the Pay to card, the reminder above the number, the copy buttons, the reference line and 'I have paid'", () => {
    const h = view({ tapped: true, accounts: ACCOUNTS });
    expect(h).toContain("Pay to");
    expect(h).toContain("0123456789");
    expect(h).toContain(CONFIRM_REMINDER);
    expect(h.indexOf(CONFIRM_REMINDER)).toBeLessThan(h.indexOf("0123456789"));
    expect(h).toContain("Copy account number");
    expect(h).toContain("Copy amount");
    expect(h).toContain("Use order code");
    expect(h).toContain("I have paid");
  });
  it("works when the shop has no bank details: it says the shop will send them, with the WhatsApp button, and never shows an account", () => {
    const h = view({ hasPay: false, tapped: true });
    expect(h).toContain("Goody chops will send you payment details on WhatsApp.");
    expect(h).toContain("Send on WhatsApp");
    expect(h).not.toContain("show payment details");
    expect(h).not.toContain("Pay to");
    expect(h).toContain(BEFORE_YOU_PAY_WARNING);
  });
  it("while the details load or fail, no account shows and the buyer can try again", () => {
    expect(view({ tapped: true, loading: true })).toContain("Loading…");
    const h = view({ tapped: true, failed: true });
    expect(h).toContain("We could not load the payment details");
    expect(h).toContain("show payment details");
    expect(h).not.toContain("0123456789");
  });
  it("never calls the shop verified, trusted or safe", () => {
    for (const h of [view(), view({ tapped: true }), view({ tapped: true, accounts: ACCOUNTS }), view({ hasPay: false })]) {
      expect(h).not.toMatch(/verified|trusted|\bsafe\b|\bsafely\b/i);
    }
  });
});

describe("remembering that the WhatsApp button was tapped", () => {
  it("is off at first, on after a tap, and still on after a reload on the same device", () => {
    const disk = new Map<string, string>();
    const storage = { getItem: (k: string) => disk.get(k) ?? null, setItem: (k: string, v: string) => void disk.set(k, v) };
    expect(hasTappedWhatsApp(storage, "slugA")).toBe(false);
    markTappedWhatsApp(storage, "slugA");
    // A reload keeps the same storage but starts the page again.
    expect(hasTappedWhatsApp(storage, "slugA")).toBe(true);
    expect(hasTappedWhatsApp(storage, "slugB")).toBe(false); // another shop starts again
  });
  it("copes with storage that is blocked", () => {
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(hasTappedWhatsApp(blocked, "s")).toBe(false);
    expect(() => markTappedWhatsApp(blocked, "s")).not.toThrow();
    expect(hasTappedWhatsApp(null, "s")).toBe(false);
  });
});

describe("About this shop", () => {
  const shop = (about: PublicShop["about"]): PublicShop => ({ business_name: "Goody chops", whatsapp_number: "2348031234567", items: [], has_pay: false, about });
  const html = (s: PublicShop) => renderToStaticMarkup(createElement(AboutShop, { shop: s }));
  it("shows the name, area, a WhatsApp button, the link and the plain note", () => {
    const h = html(shop({ area: "Wuse 2, Abuja", landmark: "Beside the market", link: "https://instagram.com/goody", email_confirmed: false }));
    expect(h).toContain("About this shop");
    expect(h).toContain("Goody chops");
    expect(h).toContain("Wuse 2, Abuja, Beside the market");
    expect(h).toContain("Message on WhatsApp");
    expect(h).toContain("instagram.com");
    expect(h).toContain('rel="nofollow noopener noreferrer"');
    expect(h).toContain("These details were given by the shop. OnRecord has not checked them.");
    expect(h).not.toContain("Email confirmed");
  });
  it("shows 'Email confirmed' with a tick only when that is true, and never an email address", () => {
    const h = html(shop({ area: "Wuse 2, Abuja", landmark: "", link: "", email_confirmed: true }));
    expect(h).toContain("Email confirmed");
    expect(h).not.toMatch(/@|verified|trusted|\bsafe\b/i);
  });
  it("shows nothing when the shop has not switched on display", () => {
    expect(html(shop(null))).toBe("");
  });
});
