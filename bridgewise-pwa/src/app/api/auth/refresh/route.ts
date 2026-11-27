import { refreshSession } from "@/lib/server/authService";
import { runAuth } from "@/lib/server/authRoute";
import { deviceIdFrom, fail, readCookie, readJson, refreshCookie } from "@/lib/server/http";
import { REFRESH_COOKIE } from "@/lib/server/tokens";

export const runtime = "nodejs";

/** POST { deviceId } with the refresh cookie → new access token and a rotated cookie. */
export async function POST(request: Request) {
  const body = await readJson(request);
  const res = await runAuth((store) =>
    refreshSession(store, { cookie: readCookie(request, REFRESH_COOKIE), deviceId: deviceIdFrom(body?.deviceId) }),
  );
  if (res.status === 401) {
    const out = fail("session_ended", 401);
    out.headers.set("Set-Cookie", refreshCookie(null));
    return out;
  }
  return res;
}
