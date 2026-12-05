import { describe, expect, it } from "vitest";
import { buildReceiptPdf } from "@/lib/receipt/pdf";
import type { Order } from "@/types/bridgewise";

const order = (n: number, nameLen = 10): Order =>
  ({
    order_id: "Chioma_2026-12-05_1",
    customer_name: "Chioma",
    items: Array.from({ length: n }, (_, i) => ({
      product_id: `p${i}`,
      product_name: `${"Very long product name ".repeat(Math.ceil(nameLen / 23))}${i + 1}`.slice(0, nameLen + 3),
      quantity: i + 1,
      unit_cost_price: 100,
      unit_selling_price: 1500,
    })),
    delivery_address: "",
    status: "CONFIRMED_SALE",
    ledger_committed: true,
    capture_method: "manual",
    date_key: "2026-12-05",
    seq: 1,
  }) as Order;

const business = { name: "Goody chops", phone: "08031234567" };
const pages = async (n: number, len?: number) => {
  const { file } = await buildReceiptPdf({ order: order(n, len), business });
  const text = Buffer.from(await file.arrayBuffer()).toString("latin1");
  return (text.match(/\/Type\s*\/Page[^s]/g) ?? []).length;
};

describe("the PDF receipt with many lines", () => {
  it("a few lines fit on one page", async () => {
    expect(await pages(3)).toBe(1);
  });
  it("many lines and long names carry on to a second page", async () => {
    expect(await pages(40, 70)).toBeGreaterThanOrEqual(2);
  });
  it("does not break when the font cannot load: the naira sign becomes NGN", async () => {
    const { usedNairaSign } = await buildReceiptPdf({ order: order(2), business });
    expect(usedNairaSign).toBe(false);
  });
});
