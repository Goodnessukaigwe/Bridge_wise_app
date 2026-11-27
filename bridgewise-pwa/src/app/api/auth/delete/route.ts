import { deleteAccount } from "@/lib/server/authService";
import { runAuth } from "@/lib/server/authRoute";
import { fail, readJson, refreshCookie, verifyAuth } from "@/lib/server/http";

export const runtime = "nodejs";

/** POST { password } with a Bearer token → removes the account, its cloud records and all its sign-ins. */
export async function POST(request: Request) {
  const claims = await verifyAuth(request);
  if (!claims) return fail("auth_required", 401);
  const body = await readJson(request);
  const res = await runAuth((store) => deleteAccount(store, { userId: claims.userId, password: body?.password }));
  if (res.ok) res.headers.set("Set-Cookie", refreshCookie(null));
  return res;
}
