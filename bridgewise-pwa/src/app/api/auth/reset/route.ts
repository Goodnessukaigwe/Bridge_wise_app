import { resetPassword } from "@/lib/server/authService";
import { runAuth } from "@/lib/server/authRoute";
import { clientIp, deviceIdFrom, fail, normalizeEmail, readJson } from "@/lib/server/http";

export const runtime = "nodejs";

/** POST { email, code, password, deviceId } → new password, every other device signed out, logged in here. */
export async function POST(request: Request) {
  const body = await readJson(request);
  const email = normalizeEmail(body?.email);
  const code = typeof body?.code === "string" ? body.code.replace(/\D/g, "") : "";
  if (!email || code.length !== 6) return fail("code_wrong", 400);
  return runAuth((store) =>
    resetPassword(store, { email, code, password: body!.password, ip: clientIp(request), deviceId: deviceIdFrom(body!.deviceId) }),
  );
}
