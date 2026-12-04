import { confirmPassword } from "@/lib/server/authService";
import { runAuth } from "@/lib/server/authRoute";
import { fail, readJson, verifyAuth } from "@/lib/server/http";

export const runtime = "nodejs";

/** POST { password } with a Bearer token → { ok: true } if it is this vendor's password. Changes nothing. */
export async function POST(request: Request) {
  const claims = await verifyAuth(request);
  if (!claims) return fail("auth_required", 401);
  const body = await readJson(request);
  return runAuth((store) => confirmPassword(store, { userId: claims.userId, password: body?.password }));
}
