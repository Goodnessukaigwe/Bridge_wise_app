import { fail, ok, readCookie, refreshCookie, serverReady } from "@/lib/server/http";
import { getStore } from "@/lib/server/store";
import { REFRESH_COOKIE, revokeRefreshCookie } from "@/lib/server/tokens";

export const runtime = "nodejs";

/** POST → revokes this phone's refresh token family and clears the cookie. */
export async function POST(request: Request) {
  if (!serverReady()) return fail("unavailable", 503);
  try {
    await revokeRefreshCookie(await getStore(), readCookie(request, REFRESH_COOKIE));
  } catch (e) {
    console.error("logout_failed", e instanceof Error ? e.message.slice(0, 60) : "unknown");
  }
  return ok({ ok: true }, { "Set-Cookie": refreshCookie(null) });
}
