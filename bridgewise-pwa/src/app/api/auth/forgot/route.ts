import { forgotPassword } from "@/lib/server/authService";
import { runAuth } from "@/lib/server/authRoute";
import { clientIp, fail, normalizeEmail, readJson } from "@/lib/server/http";

export const runtime = "nodejs";

/** POST { email } → emails a reset code if the account exists. Same answer either way. */
export async function POST(request: Request) {
  const body = await readJson(request);
  const email = normalizeEmail(body?.email);
  if (!email) return fail("bad_email", 400);
  return runAuth((store) => forgotPassword(store, { email, ip: clientIp(request) }));
}
