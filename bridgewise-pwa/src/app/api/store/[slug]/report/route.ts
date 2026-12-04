import { SHOP } from "@/lib/shop/config";
import { clientIp, fail, ok, readJson, serverReady } from "@/lib/server/http";
import { reportShop } from "@/lib/server/shopService";
import { getStore } from "@/lib/server/store";

export const runtime = "nodejs";

/** A buyer reports a shop. Public, rate limited, with a hidden field for bots. Nothing here is logged. */
export async function POST(request: Request, ctx: { params: Promise<{ slug: string }> }) {
  if (!serverReady()) return fail("unavailable", 503);
  const { slug } = await ctx.params;
  const body = await readJson(request, SHOP.maxReportChars);
  if (!body) return fail("bad_request", 400);
  try {
    const store = await getStore();
    const r = await reportShop(store, slug, body, clientIp(request));
    if (!r.ok) return fail(r.error, r.error === "not_available" ? 404 : r.error === "throttled" ? 429 : 400);
    return ok({ ok: true });
  } catch {
    return fail("unavailable", 503);
  }
}
