import { fail, ok, serverReady, verifyAuth } from "@/lib/server/http";
import { getStore } from "@/lib/server/store";
import { decodeCursor, pullChanges } from "@/lib/server/syncService";
import { isSyncStore, PULL_PAGE } from "@/lib/sync/model";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET ?store=orders&cursor=…&limit=500 with a Bearer token → this user's rows changed after the cursor. */
export async function GET(request: Request) {
  if (!serverReady()) return fail("unavailable", 503);
  const claims = await verifyAuth(request);
  if (!claims) return fail("auth_required", 401);
  const url = new URL(request.url);
  const s = url.searchParams.get("store");
  const cursor = decodeCursor(url.searchParams.get("cursor"));
  const limit = Number(url.searchParams.get("limit") ?? PULL_PAGE) || PULL_PAGE;
  if (!isSyncStore(s) || cursor === "bad") return fail("bad_request", 400);
  try {
    const store = await getStore();
    if (!(await store.hitRateLimit(`sync:${claims.userId}`, 600, 3600))) return fail("throttled", 429);
    return ok(await pullChanges(store, claims.userId, s, cursor, limit));
  } catch (e) {
    console.error("sync_pull_failed", e instanceof Error ? e.message.slice(0, 60) : "unknown");
    return fail("server_failed", 502);
  }
}
