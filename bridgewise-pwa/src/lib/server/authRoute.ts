import type { AuthResult } from "@/lib/server/authService";
import { fail, ok, refreshCookie, serverReady } from "@/lib/server/http";
import { getStore, type ServerStore } from "@/lib/server/store";

/** Shared wrapper: readiness, store, error shape, cookie. Never logs request data. */
export async function runAuth(
  fn: (store: ServerStore) => Promise<AuthResult<object>>,
): Promise<Response> {
  if (!serverReady()) return fail("unavailable", 503);
  try {
    const store = await getStore();
    const r = await fn(store);
    if (!r.ok) return fail(r.error, r.status, r.retryAfter ? { retryAfter: r.retryAfter } : undefined);
    // The refresh token only ever travels as the cookie, never in the body.
    const { ok: _ok, cookie, session, ...rest } = r as { ok: true; cookie?: string; session?: object } & Record<string, unknown>;
    void _ok;
    return ok({ ok: true, ...session, ...rest }, cookie ? { "Set-Cookie": refreshCookie(cookie) } : undefined);
  } catch (e) {
    console.error("auth_route_failed", e instanceof Error ? e.message.slice(0, 60) : "unknown");
    return fail("unavailable", 503);
  }
}
