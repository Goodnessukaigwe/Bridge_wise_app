import { groupPhotos } from "@/lib/photos/model";
import { groupProducts, isCounted, isMoney } from "@/lib/stock/model";
import type { PublishItem } from "@/lib/shop/types";
import type { Sku } from "@/types/bridgewise";

/**
 * What the phone publishes: only the public part of each product. Cost, stock
 * counts and profit are never in here. A product with a counted stock of 0 is
 * 'sold out'; menu items and products whose stock is not counted never are.
 */
function soldOut(s: Sku): boolean {
  return isCounted(s) && s.stock_qty <= 0;
}

export function buildPublishItems(skus: Sku[]): PublishItem[] {
  const out: PublishItem[] = [];
  for (const g of groupProducts(skus)) {
    const listed = g.items.filter((s) => !s.hide_on_link);
    if (listed.length === 0) continue;
    const price = (s: Sku) => (isMoney(s.unit_selling_price) ? s.unit_selling_price : null);
    const urls = groupPhotos(g.items).flatMap((p) => (p.url ? [p.url] : []));
    const photos = urls.length > 0 ? { photos: urls } : {};
    if (g.hasTypes) {
      out.push({
        sku_id: listed[0].sku_id,
        name: g.name,
        price: null,
        ...photos,
        sold_out: listed.every(soldOut),
        types: listed.map((s) => ({ sku_id: s.sku_id, label: s.type_label?.trim() || "Standard", price: price(s), sold_out: soldOut(s) })),
      });
    } else {
      const s = listed[0];
      out.push({ sku_id: s.sku_id, name: g.name, price: price(s), sold_out: soldOut(s), ...photos });
    }
  }
  return out;
}

/** Small stable hash: same list, same fingerprint. Used to know when something changed. */
export function fingerprint(items: PublishItem[], extra: string): string {
  const s = JSON.stringify(items) + "|" + extra;
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}
