import { fail, ok, readJson, serverReady, verifyAuth } from "@/lib/server/http";
import { getStore } from "@/lib/server/store";

export const runtime = "nodejs";

const MAX_PER_USER = 10;

/** Saves a phone's push address for this vendor. The user comes from the login token only. */
export async function POST(request: Request) {
  const who = await verifyAuth(request);
  if (!who) return fail("auth_required", 401);
  if (!serverReady()) return fail("unavailable", 503);
  const body = await readJson<{ endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown }; deviceId?: unknown }>(request, 4_000);
  const endpoint = typeof body?.endpoint === "string" ? body.endpoint : "";
  const p256dh = typeof body?.keys?.p256dh === "string" ? body.keys.p256dh : "";
  const auth = typeof body?.keys?.auth === "string" ? body.keys.auth : "";
  if (!/^https:\/\/[^\s]{8,990}$/.test(endpoint) || p256dh.length < 20 || p256dh.length > 200 || auth.length < 8 || auth.length > 100) {
    return fail("bad_request", 400);
  }
  const device = typeof body?.deviceId === "string" && /^[A-Za-z0-9-]{8,64}$/.test(body.deviceId) ? body.deviceId : null;
  try {
    const store = await getStore();
    if (!(await store.hitRateLimit(`push:sub:${who.userId}`, 30, 3600))) return fail("throttled", 429);
    const mine = await store.push.list(who.userId);
    if (!mine.some((s) => s.endpoint === endpoint) && mine.length >= MAX_PER_USER) {
      // Keep the newest ones: drop the oldest.
      const oldest = [...mine].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))[0];
      await store.push.remove(oldest.endpoint, who.userId);
    }
    await store.push.upsert({ user_id: who.userId, endpoint, p256dh, auth, device_id: device });
    return ok();
  } catch (e) {
    console.error("push_subscribe_failed", e instanceof Error ? e.message.slice(0, 40) : "unknown");
    return fail("unavailable", 503);
  }
}
