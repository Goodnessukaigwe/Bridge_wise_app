import { SHOP } from "@/lib/shop/config";
import { clientIp, fail, serverReady } from "@/lib/server/http";
import { placeOrder } from "@/lib/server/shopService";
import { makeNotifier } from "@/lib/server/shopNotify";
import { getStore } from "@/lib/server/store";

export const runtime = "nodejs";
export const maxDuration = 30;

/**
 * A buyer sends an order. Public, so it is rate limited and size limited, and
 * it never logs what the buyer typed. Prices and totals are worked out here
 * from the published list; anything the buyer sends for them is ignored.
 */
export async function POST(request: Request, ctx: { params: Promise<{ slug: string }> }) {
  if (!serverReady()) return fail("unavailable", 503);
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > SHOP.maxBodyChars * 2) return fail("too_large", 413);
  const text = await request.text().catch(() => "");
  if (!text || text.length > SHOP.maxBodyChars) return fail("too_large", 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return fail("bad_request", 400);
  }
  const { slug } = await ctx.params;
  try {
    const store = await getStore();
    const r = await placeOrder(store, slug, body, clientIp(request), makeNotifier(store));
    if (r.ok) {
      return Response.json(
        { ok: true, code: r.code, total: r.total, lines: r.lines, whatsapp_number: r.whatsapp_number },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    if (r.error === "not_available") return Response.json({ error: "not_available", message: "This link is not available" }, { status: 404 });
    if (r.error === "throttled") return fail("throttled", 429);
    if (r.error === "sold_out") return fail("sold_out", 409, { sold_out: r.sold_out ?? [] });
    return fail("bad_request", 400, r.field ? { field: r.field } : undefined);
  } catch (e) {
    // The kind of failure only, never what the buyer typed.
    console.error("shop_order_failed", e instanceof Error ? e.message.slice(0, 40) : "unknown");
    return fail("unavailable", 503);
  }
}
