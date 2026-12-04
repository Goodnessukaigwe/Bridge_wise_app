import { SHOP } from "@/lib/shop/config";
import { clientIp, fail, serverReady } from "@/lib/server/http";
import { hashIp, publicShop } from "@/lib/server/shopService";
import { getStore } from "@/lib/server/store";

export const runtime = "nodejs";

const NOT_AVAILABLE = () =>
  Response.json({ error: "not_available", message: "This link is not available" }, { status: 404, headers: { "Cache-Control": "no-store" } });

/** The public shop list. An unknown, paused or replaced link all get the same answer. */
export async function GET(request: Request, ctx: { params: Promise<{ slug: string }> }) {
  if (!serverReady()) return fail("unavailable", 503);
  const { slug } = await ctx.params;
  try {
    const store = await getStore();
    if (!(await store.hitRateLimit(`shop:read:${hashIp(clientIp(request))}`, SHOP.ipReads.limit, SHOP.ipReads.windowSeconds))) {
      return fail("throttled", 429);
    }
    const shop = await publicShop(store, slug);
    if (!shop) return NOT_AVAILABLE();
    return Response.json({ ok: true, ...shop }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return fail("unavailable", 503);
  }
}
