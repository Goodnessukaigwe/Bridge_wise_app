import { signUp } from "@/lib/server/authService";
import { runAuth } from "@/lib/server/authRoute";
import { clientIp, fail, normalizeEmail, readJson } from "@/lib/server/http";

export const runtime = "nodejs";

/** POST { email, password, consent } → emails a 6-digit code. Same answer for new and existing emails. */
export async function POST(request: Request) {
  const body = await readJson(request);
  const email = normalizeEmail(body?.email);
  if (!email) return fail("bad_email", 400);
  return runAuth((store) => signUp(store, { email, password: body!.password, consent: body!.consent, ip: clientIp(request) }));
}
