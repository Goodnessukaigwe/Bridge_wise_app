import { fail, ok, serverReady, verifyAuth } from "@/lib/server/http";
import { inbox } from "@/lib/server/shopService";
import { getStore } from "@/lib/server/store";

export const runtime = "nodejs";

/** New buyer orders for the vendor's app to collect. */
export async function GET(request: Request) {
  const who = await verifyAuth(request);
  if (!who) return fail("auth_required", 401);
  if (!serverReady()) return fail("unavailable", 503);
  try {
    const store = await getStore();
    if (!(await store.hitRateLimit(`shop:inbox:${who.userId}`, 600, 3600))) return fail("throttled", 429);
    return ok({ ok: true, orders: await inbox(store, who.userId) });
  } catch (e) {
    console.error("shop_inbox_failed", e instanceof Error ? e.message.slice(0, 40) : "unknown");
    return fail("unavailable", 503);
  }
}
