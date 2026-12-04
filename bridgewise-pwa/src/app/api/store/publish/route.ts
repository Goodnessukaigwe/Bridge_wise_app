import { SHOP } from "@/lib/shop/config";
import { fail, ok, readJson, serverReady, verifyAuth } from "@/lib/server/http";
import { publishShop } from "@/lib/server/shopService";
import { getStore } from "@/lib/server/store";

export const runtime = "nodejs";

/** POST the public shop list and settings. The user comes from the login token only. */
export async function POST(request: Request) {
  const who = await verifyAuth(request);
  if (!who) return fail("auth_required", 401);
  if (!serverReady()) return fail("unavailable", 503);
  const body = await readJson(request, SHOP.maxPublishChars);
  if (!body) return fail("bad_request", 400);
  try {
    const store = await getStore();
    if (!(await store.hitRateLimit(`shop:publish:${who.userId}`, 60, 3600))) return fail("throttled", 429);
    const r = await publishShop(store, who.userId, body);
    if (!r.ok) return fail(r.error, r.error === "whatsapp_needed" ? 422 : 400);
    return ok({ ok: true, slug: r.slug, enabled: r.enabled, updated_at: r.updated_at });
  } catch (e) {
    console.error("shop_publish_failed", e instanceof Error ? e.message.slice(0, 40) : "unknown");
    return fail("unavailable", 503);
  }
}
