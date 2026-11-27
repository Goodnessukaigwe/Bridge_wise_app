import { resendCode } from "@/lib/server/authService";
import { runAuth } from "@/lib/server/authRoute";
import { clientIp, fail, normalizeEmail, readJson } from "@/lib/server/http";

export const runtime = "nodejs";

/** POST { email, purpose: "verify" | "reset" } → a new code, at most once a minute. */
export async function POST(request: Request) {
  const body = await readJson(request);
  const email = normalizeEmail(body?.email);
  const purpose = body?.purpose === "reset" ? "reset" : body?.purpose === "verify" ? "verify" : null;
  if (!email || !purpose) return fail("bad_email", 400);
  return runAuth((store) => resendCode(store, { email, purpose, ip: clientIp(request) }));
}
