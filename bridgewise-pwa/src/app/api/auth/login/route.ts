import { logIn } from "@/lib/server/authService";
import { runAuth } from "@/lib/server/authRoute";
import { clientIp, deviceIdFrom, fail, normalizeEmail, readJson } from "@/lib/server/http";

export const runtime = "nodejs";

/** POST { email, password, deviceId }. Unknown email and wrong password give the same answer. */
export async function POST(request: Request) {
  const body = await readJson(request);
  const email = normalizeEmail(body?.email);
  if (!email) return fail("invalid_login", 401);
  return runAuth((store) => logIn(store, { email, password: body!.password, ip: clientIp(request), deviceId: deviceIdFrom(body!.deviceId) }));
}
