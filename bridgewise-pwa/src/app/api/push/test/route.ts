import { fail, ok, serverReady, verifyAuth } from "@/lib/server/http";
import { pushConfigured, sendPushToUser } from "@/lib/server/shopNotify";
import { getStore } from "@/lib/server/store";

export const runtime = "nodejs";

/** Sends a test notification to all of this vendor's phones. */
export async function POST(request: Request) {
  const who = await verifyAuth(request);
  if (!who) return fail("auth_required", 401);
  if (!serverReady()) return fail("unavailable", 503);
  if (!pushConfigured()) return fail("push_not_set_up", 503);
  try {
    const store = await getStore();
    if (!(await store.hitRateLimit(`push:test:${who.userId}`, 10, 3600))) return fail("throttled", 429);
    const r = await sendPushToUser(store, who.userId, { title: "OnRecord test", body: "This is how a new order will look.", url: "/?open=orders" });
    return ok({ ok: true, sent: r.sent, subscriptions: r.subscriptions });
  } catch (e) {
    console.error("push_test_failed", e instanceof Error ? e.message.slice(0, 40) : "unknown");
    return fail("unavailable", 503);
  }
}
