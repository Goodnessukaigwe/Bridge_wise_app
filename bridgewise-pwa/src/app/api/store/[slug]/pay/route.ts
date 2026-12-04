import { SHOP } from "@/lib/shop/config";
import { clientIp, fail, serverReady } from "@/lib/server/http";
import { hashIp, publicPay } from "@/lib/server/shopService";
import { getStore } from "@/lib/server/store";

export const runtime = "nodejs";

/**
 * The shop's payment details. Asked for only after the buyer's 'Before you pay'
 * step, so the shop page itself never carries them. An unknown, paused or replaced
 * link gets the same answer as everywhere else.
 */
export async function GET(request: Request, ctx: { params: Promise<{ slug: string }> }) {
  if (!serverReady()) return fail("unavailable", 503);
  const { slug } = await ctx.params;
  try {
    const store = await getStore();
    if (!(await store.hitRateLimit(`shop:pay:${hashIp(clientIp(request))}`, SHOP.ipReads.limit, SHOP.ipReads.windowSeconds))) {
      return fail("throttled", 429);
    }
    const accounts = await publicPay(store, slug);
    if (accounts === null) return Response.json({ error: "not_available" }, { status: 404, headers: { "Cache-Control": "no-store" } });
    return Response.json({ ok: true, accounts }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return fail("unavailable", 503);
  }
}
