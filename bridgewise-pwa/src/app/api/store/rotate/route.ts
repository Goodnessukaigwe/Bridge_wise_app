import { fail, ok, serverReady, verifyAuth } from "@/lib/server/http";
import { rotateSlug } from "@/lib/server/shopService";
import { getStore } from "@/lib/server/store";

export const runtime = "nodejs";

/** A new link. The old one stops working at once. */
export async function POST(request: Request) {
  const who = await verifyAuth(request);
  if (!who) return fail("auth_required", 401);
  if (!serverReady()) return fail("unavailable", 503);
  try {
    const store = await getStore();
    if (!(await store.hitRateLimit(`shop:rotate:${who.userId}`, 10, 3600))) return fail("throttled", 429);
    const r = await rotateSlug(store, who.userId);
    return r ? ok({ ok: true, slug: r.slug }) : fail("no_link", 404);
  } catch (e) {
    console.error("shop_rotate_failed", e instanceof Error ? e.message.slice(0, 40) : "unknown");
    return fail("unavailable", 503);
  }
}
