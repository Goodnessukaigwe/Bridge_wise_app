import { fail, ok, readJson, serverReady, verifyAuth } from "@/lib/server/http";
import { setShopName } from "@/lib/server/shopService";
import { getStore } from "@/lib/server/store";

export const runtime = "nodejs";

/** Choose the shop's own link name. The old link stops working at once. */
export async function POST(request: Request) {
  const who = await verifyAuth(request);
  if (!who) return fail("auth_required", 401);
  if (!serverReady()) return fail("unavailable", 503);
  const body = await readJson<{ name?: unknown }>(request, 500);
  if (!body) return fail("bad_request", 400);
  try {
    const store = await getStore();
    if (!(await store.hitRateLimit(`shop:name:${who.userId}`, 30, 3600))) return fail("throttled", 429);
    const r = await setShopName(store, who.userId, body.name);
    if (r.ok) return ok({ ok: true, slug: r.slug });
    return fail(r.error, r.error === "taken" ? 409 : r.error === "no_link" ? 404 : 400);
  } catch (e) {
    console.error("shop_name_failed", e instanceof Error ? e.message.slice(0, 40) : "unknown");
    return fail("unavailable", 503);
  }
}
