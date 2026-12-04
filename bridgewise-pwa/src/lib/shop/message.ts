import { SHOP } from "@/lib/shop/config";

/** Pure helpers shared by the buyer page, the vendor's app and the tests. Kept tiny: the buyer page loads this. */

export function formatNaira(n: number): string {
  return `₦${Math.round(n).toLocaleString("en-NG")}`;
}

export type MessageLine = { name: string; type?: string | null; quantity: number; unit_price?: number | null };

function lineText(l: MessageLine): string {
  return `${l.quantity} x ${l.name}${l.type ? ` (${l.type})` : ""}`;
}

/**
 * The WhatsApp message the buyer sends. Short and friendly, under about 1,000
 * characters: a long order lists the first items and counts the rest.
 */
export function buildWhatsAppMessage(input: {
  name: string;
  code?: string | null;
  lines: MessageLine[];
  total: number;
  /** Some items had no price, so the shop confirms the total. */
  hasUnpriced?: boolean;
}): string {
  const name = input.name.replace(/[<>]/g, "").replace(/\s+/g, " ").trim().slice(0, SHOP.nameMax) || "a customer";
  const head = `Hello, this is ${name}. I just ordered from your shop link.${input.code ? ` Order ${input.code}.` : ""}`;
  const tail = input.total > 0 ? ` Total ${formatNaira(input.total)}${input.hasUnpriced ? " plus the items with no price" : ""}.` : input.hasUnpriced ? " Please tell me the price." : "";
  const all = input.lines.map(lineText);
  let items = all.join(", ");
  const build = (list: string) => `${head} ${list}.${tail}`;
  if (build(items).length > SHOP.messageMax) {
    const shown: string[] = [];
    for (let i = 0; i < all.length; i += 1) {
      const rest = all.length - (i + 1);
      const next = [...shown, all[i]].join(", ") + (rest > 0 ? ` and ${rest} more item${rest === 1 ? "" : "s"}` : "");
      if (build(next).length > SHOP.messageMax) break;
      shown.push(all[i]);
    }
    const rest = all.length - shown.length;
    items = shown.join(", ") + (rest > 0 ? `${shown.length ? ", and " : ""}${rest} more item${rest === 1 ? "" : "s"}` : "");
  }
  const out = build(items);
  return out.length > SHOP.messageMax ? out.slice(0, SHOP.messageMax - 1) + "…" : out;
}

/** The wa.me link. The number is digits only; the text is encoded. */
export function whatsAppLink(number: string, text: string): string {
  const digits = number.replace(/\D/g, "");
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

export type CartItem = {
  ref: string;
  price: number | null;
};

/** The total shown while picking. The server works out the real one. */
export function cartTotal(prices: Map<string, number | null>, cart: Map<string, number>): { total: number; count: number; hasUnpriced: boolean } {
  let total = 0;
  let count = 0;
  let hasUnpriced = false;
  for (const [ref, qty] of cart) {
    if (qty <= 0) continue;
    count += qty;
    const p = prices.get(ref);
    if (p == null) hasUnpriced = true;
    else total += p * qty;
  }
  return { total, count, hasUnpriced };
}

/** What the buyer sends after paying: 'Hello, I have paid ₦45,000 for order A7K2.' */
export function buildPaidMessage(input: { code?: string | null; total: number }): string {
  const amount = input.total > 0 ? ` ${formatNaira(input.total)}` : "";
  return `Hello, I have paid${amount}${input.code ? ` for order ${input.code}` : " for my order"}.`;
}

/** The plain amount for the 'Copy amount' button: digits only, so a banking app accepts it. */
export function amountToCopy(total: number): string {
  return String(Math.round(total));
}
