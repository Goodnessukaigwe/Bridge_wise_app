import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { looksLikeBankAlert, readAlertOffline } from "@/lib/alert/fallback";
import { maskAlert } from "@/lib/alert/mask";
import { coerceAlert } from "@/lib/alert/coerce";
import { matchAlert, nameSimilarity } from "@/lib/alert/match";
import { fingerprintFromText, findUsed, rememberUsed, usedWarning } from "@/lib/alert/used";
import { paidNoteText } from "@/lib/alert/apply";
import type { Order } from "@/types/bridgewise";

// Made-up alerts in the styles several banks and wallets use. Every number here is invented.
const ALERTS = {
  gtb: "GTBank Alert: Acct:012****789 Amt:NGN30,000.00 CR Desc:TRF FROM CHIOMA OKAFOR Date:04-Dec-2026 14:14 Avail Bal:NGN145,200.50",
  access: "Credit Alert! Acct:0123456789 Amt: NGN 20,000.00 Desc: NIP/ADA OBI/A7K2 Bal: NGN 55,000.00 Date:04/12/2026 02:14 PM",
  zenith: "Zenith Bank Credit Alert: Account 2012345678 credited with NGN12,500.00 on 04/12/2026 at 10:05. Narration: Transfer from AMANDA E. Available Balance: NGN 90,000.00",
  opay: "You have received ₦5,000.00 from Ngozi Eze. Your OPay balance is ₦12,300.00",
  kuda: "Kuda: You received ₦7,000 from Tunde Bakare. Ref: shoes",
  uba: "UBA Debit Alert: Acct 2034567890 debited NGN 4,500.00 for POS purchase Fuel Station on 04-12-2026 18:30. Bal: NGN 1,500.00",
  moniepoint: "Debit Alert ₦3,200.00 sent to JOHN DOE. Narration: transport. Balance ₦8,000.00",
  noSender: "Credit Alert: NGN30,000.00 Acct:012****789 Ref:A7K2 Bal:NGN145,200.00",
  noise: "Hello, are you free tomorrow? Call me on 08031234567",
};

describe("masking before anything leaves the phone", () => {
  const balances = ["145,200.50", "55,000.00", "90,000.00", "12,300.00", "1,500.00", "8,000.00", "145,200.00"];
  it("removes every balance", () => {
    for (const a of Object.values(ALERTS)) {
      const m = maskAlert(a);
      for (const b of balances) expect(m).not.toContain(b);
      expect(m).not.toMatch(/bal(?:ance)?\b/i);
    }
  });
  it("hides account, card and phone numbers but keeps the amount and names", () => {
    const m = maskAlert(ALERTS.access);
    expect(m).not.toContain("0123456789");
    expect(m).toContain("20,000.00");
    expect(m).toContain("A7K2");
    expect(maskAlert(ALERTS.gtb)).not.toContain("012****789");
    expect(maskAlert(ALERTS.gtb)).toContain("CHIOMA OKAFOR");
    expect(maskAlert(ALERTS.noise)).not.toContain("08031234567");
    expect(maskAlert("Card 5399 8300 1234 5678 charged ₦2,000")).not.toMatch(/5399|5678/);
    expect(maskAlert("Card 5399 8300 1234 5678 charged ₦2,000")).toContain("₦2,000");
  });
});

describe("the offline reader", () => {
  const now = new Date("2026-12-04T15:00:00");
  it("reads credits with the amount, sender and time", () => {
    const g = readAlertOffline(ALERTS.gtb, now);
    expect(g).toMatchObject({ direction: "credit", amount: 30000, bank: "GTBank" });
    expect(g.sender.toUpperCase()).toContain("CHIOMA OKAFOR");
    expect(g.at).toBe("2026-12-04T14:14");
    expect(readAlertOffline(ALERTS.access, now)).toMatchObject({ direction: "credit", amount: 20000, at: "2026-12-04T14:14" });
    expect(readAlertOffline(ALERTS.access, now).reference).toContain("A7K2");
    expect(readAlertOffline(ALERTS.zenith, now)).toMatchObject({ direction: "credit", amount: 12500 });
    expect(readAlertOffline(ALERTS.zenith, now).sender.toUpperCase()).toContain("AMANDA");
    expect(readAlertOffline(ALERTS.opay, now)).toMatchObject({ direction: "credit", amount: 5000, bank: "OPay" });
    expect(readAlertOffline(ALERTS.opay, now).sender).toBe("Ngozi Eze");
    expect(readAlertOffline(ALERTS.kuda, now)).toMatchObject({ direction: "credit", amount: 7000 });
    expect(readAlertOffline(ALERTS.kuda, now).sender).toBe("Tunde Bakare");
  });
  it("never takes the balance as the amount", () => {
    expect(readAlertOffline(ALERTS.opay, now).amount).toBe(5000);
    expect(readAlertOffline("Your balance is ₦9,000.00. Credit of ₦1,000.00 from Ada", now).amount).toBe(1000);
  });
  it("reads debits", () => {
    expect(readAlertOffline(ALERTS.uba, now)).toMatchObject({ direction: "debit", amount: 4500 });
    expect(readAlertOffline(ALERTS.moniepoint, now)).toMatchObject({ direction: "debit", amount: 3200 });
  });
  it("works with no sender name", () => {
    const r = readAlertOffline(ALERTS.noSender, now);
    expect(r).toMatchObject({ direction: "credit", amount: 30000, sender: "" });
    expect(r.reference).toContain("A7K2");
  });
  it("returns nothing useful for text that is not an alert", () => {
    expect(readAlertOffline(ALERTS.noise, now).amount).toBeNull();
    expect(looksLikeBankAlert(ALERTS.noise)).toBe(false);
    expect(looksLikeBankAlert(ALERTS.gtb)).toBe(true);
    expect(looksLikeBankAlert(ALERTS.opay)).toBe(true);
    expect(looksLikeBankAlert("send ₦2,000 for the shoes please")).toBe(false);
  });
  it("coerces whatever the AI returns into safe fields", () => {
    expect(coerceAlert({ direction: "credit", amount: "30000", sender: "<b>Ada</b>" })).toMatchObject({ direction: "credit", amount: null });
    expect(coerceAlert({ sender: "<b>Ada</b>" }).sender).not.toMatch(/[<>]/);
    expect(coerceAlert(null)).toMatchObject({ direction: "unknown", amount: null });
    expect(coerceAlert({ direction: "credit", amount: 30000.5, at: "2026-12-04T14:14" })).toMatchObject({ amount: 30000.5, at: "2026-12-04T14:14" });
    expect(coerceAlert({ direction: "maybe", amount: -4 })).toMatchObject({ direction: "unknown", amount: null });
  });
});

function order(p: Partial<Order> & { order_id: string; customer_name: string }, total: number | null): Order {
  return {
    date_key: "2026-12-04",
    seq: 1,
    status: "PENDING_INQUIRY",
    ledger_committed: false,
    items: [],
    total_amount: total ?? undefined,
    created_at: Date.parse("2026-12-04T09:00:00"),
    delivery_address: "",
    raw_text: "",
    capture_method: "manual",
    ...p,
  } as unknown as Order;
}
const NOW = Date.parse("2026-12-04T15:00:00");
const credit = (o: object) => ({ direction: "credit" as const, amount: null, sender: "", reference: "", bank: "", at: null, ...o });

describe("matching an alert to an unpaid order", () => {
  it("name similarity allows other orders, initials and part names", () => {
    expect(nameSimilarity("OKAFOR CHIOMA", "Chioma Okafor")).toBe(1);
    expect(nameSimilarity("Chioma O.", "Chioma Okafor")).toBeGreaterThanOrEqual(0.8);
    expect(nameSimilarity("Chioma", "Chioma Okafor")).toBeGreaterThanOrEqual(0.7);
    expect(nameSimilarity("Tunde Bakare", "Chioma Okafor")).toBe(0);
    expect(nameSimilarity("Chiomma Okafor", "Chioma Okafor")).toBeGreaterThan(0.8);
  });
  it("matches by the order code in the reference as the strongest sign", () => {
    const orders = [order({ order_id: "a", customer_name: "Ada", link_code: "A7K2" }, 20000), order({ order_id: "b", customer_name: "Bola", link_code: "Q9ZP" }, 20000)];
    const r = matchAlert(credit({ amount: 20000, reference: "NIP/ADA OBI/a7k2" }), orders, NOW);
    expect(r.candidates[0].order.order_id).toBe("a");
    expect(r.candidates[0].label).toBe("Very likely");
    expect(r.candidates[0].byCode).toBe(true);
  });
  it("two orders of the same amount are told apart by name, and equal ones are never 'Very likely'", () => {
    const a = order({ order_id: "a", customer_name: "Chioma Okafor" }, 30000);
    const b = order({ order_id: "b", customer_name: "Amanda Eze" }, 30000);
    const byName = matchAlert(credit({ amount: 30000, sender: "OKAFOR CHIOMA" }), [a, b], NOW);
    expect(byName.candidates[0].order.order_id).toBe("a");
    expect(byName.candidates[0].label).toBe("Very likely");
    expect(byName.candidates).toHaveLength(2);
    const noName = matchAlert(credit({ amount: 30000 }), [a, b], NOW);
    expect(noName.candidates).toHaveLength(2);
    expect(noName.candidates.every((c) => c.label === "Possible")).toBe(true);
  });
  it("a wrong amount is flagged, and only shown when the name or code points to the order", () => {
    const a = order({ order_id: "a", customer_name: "Chioma Okafor" }, 30000);
    const r = matchAlert(credit({ amount: 20000, sender: "Chioma Okafor" }), [a], NOW);
    expect(r.candidates[0]).toMatchObject({ amountDiffers: true, total: 30000 });
    expect(r.candidates[0].label).toBe("Possible");
    expect(matchAlert(credit({ amount: 20000, sender: "Someone Else" }), [a], NOW).candidates).toHaveLength(0);
  });
  it("no match when nothing fits, and nothing for a debit", () => {
    const a = order({ order_id: "a", customer_name: "Chioma Okafor" }, 30000);
    expect(matchAlert(credit({ amount: 45000, sender: "Tunde" }), [a], NOW).candidates).toHaveLength(0);
    expect(matchAlert({ ...credit({ amount: 30000, sender: "Chioma Okafor" }), direction: "debit" }, [a], NOW).candidates).toHaveLength(0);
  });
  it("ignores orders that are already paid, returned or cancelled", () => {
    const paid = order({ order_id: "p", customer_name: "Chioma Okafor", status: "CONFIRMED_SALE", ledger_committed: true }, 30000);
    expect(matchAlert(credit({ amount: 30000, sender: "Chioma Okafor" }), [paid], NOW).candidates).toHaveLength(0);
  });
  it("returns at most three, best first", () => {
    const list = ["a", "b", "c", "d"].map((id, i) => order({ order_id: id, customer_name: `Cust ${id}`, created_at: NOW - i * 3_600_000 }, 1000));
    const r = matchAlert(credit({ amount: 1000 }), list, NOW);
    expect(r.candidates).toHaveLength(3);
    expect(r.candidates[0].order.order_id).toBe("a");
  });
});

describe("alert reuse protection", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal("window", { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } });
  });
  it("the same alert gives the same fingerprint and is remembered without its text", () => {
    const fp = fingerprintFromText(ALERTS.gtb, 30000);
    expect(fingerprintFromText(ALERTS.gtb, 30000)).toBe(fp);
    expect(fingerprintFromText(ALERTS.access, 20000)).not.toBe(fp);
    expect(findUsed(fp)).toBeUndefined();
    rememberUsed({ fp, order_id: "a", customer: "Amanda", at: Date.parse("2026-12-03T10:00:00") });
    expect(findUsed(fp, Date.parse("2026-12-04T10:00:00"))?.customer).toBe("Amanda");
    expect(usedWarning(findUsed(fp, Date.parse("2026-12-04T10:00:00"))!)).toBe("You already used this alert for Amanda's order on 3 December.");
    expect(store.get("onrecord_alert_used")).not.toMatch(/CHIOMA|GTBank|Desc/);
  });
  it("forgets after 90 days", () => {
    rememberUsed({ fp: "x", order_id: "a", customer: "A", at: 1_000 });
    expect(findUsed("x", 1_000 + 91 * 86_400_000)).toBeUndefined();
    expect(findUsed("x", 1_000 + 89 * 86_400_000)).toBeDefined();
  });
});

describe("the note kept on the order", () => {
  it("is short and never holds the alert", () => {
    expect(paidNoteText(30000, "2026-12-04T14:14")).toBe("Paid by transfer, ₦30,000, 4 December at 2:14 pm");
    expect(paidNoteText(null, "2026-12-04T09:05")).toBe("Paid by transfer, 4 December at 9:05 am");
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
