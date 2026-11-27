import { deviceIdFrom, fail, ok, readJson, serverReady, verifyAuth } from "@/lib/server/http";
import { getStore } from "@/lib/server/store";
import { pushChanges, validateChanges } from "@/lib/server/syncService";
import { PUSH_BATCH, MAX_RECORD_BYTES } from "@/lib/sync/model";

export const runtime = "nodejs";

/** POST { deviceId, changes: PushChange[] } with a Bearer token → per-change results. Safe to retry. */
export async function POST(request: Request) {
  if (!serverReady()) return fail("unavailable", 503);
  const claims = await verifyAuth(request);
  if (!claims) return fail("auth_required", 401);
  const body = await readJson(request, PUSH_BATCH * MAX_RECORD_BYTES);
  const changes = validateChanges(body?.changes);
  if (!changes) return fail("bad_request", 400);
  try {
    const store = await getStore();
    if (!(await store.hitRateLimit(`sync:${claims.userId}`, 600, 3600))) return fail("throttled", 429);
    return ok({ results: await pushChanges(store, claims.userId, deviceIdFrom(body?.deviceId), changes) });
  } catch (e) {
    console.error("sync_push_failed", e instanceof Error ? e.message.slice(0, 60) : "unknown");
    return fail("server_failed", 502);
  }
}
