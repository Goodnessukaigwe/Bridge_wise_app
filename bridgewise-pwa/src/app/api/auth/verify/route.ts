import { verifyEmail } from "@/lib/server/authService";
import { runAuth } from "@/lib/server/authRoute";
import { clientIp, deviceIdFrom, fail, normalizeEmail, readJson } from "@/lib/server/http";

export const runtime = "nodejs";

/** POST { email, code, deviceId } → marks the email verified and logs in. */
export async function POST(request: Request) {
  const body = await readJson(request);
  const email = normalizeEmail(body?.email);
  const code = typeof body?.code === "string" ? body.code.replace(/\D/g, "") : "";
  if (!email || code.length !== 6) return fail("code_wrong", 400);
  return runAuth((store) => verifyEmail(store, { email, code, ip: clientIp(request), deviceId: deviceIdFrom(body!.deviceId) }));
}
