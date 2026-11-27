import { createThrottle } from "@/lib/agent/throttle";
import { authConfigured, codeMatches, normalizeEmail, signSession } from "@/lib/server/authToken";
import { dbConfigured, getAdmin } from "@/lib/server/supabaseAdmin";

export const runtime = "nodejs";

/** Wrong guesses allowed per code before it is thrown away. */
const MAX_ATTEMPTS = 5;
const perIp = createThrottle(30, 10 * 60_000);

const fail = (error: string, status: number) => Response.json({ error }, { status });

/** POST { email, code } → { token, email, accountId, exp } */
export async function POST(request: Request) {
  if (!authConfigured() || !dbConfigured()) return fail("unavailable", 503);

  const body = (await request.json().catch(() => null)) as { email?: unknown; code?: unknown } | null;
  const email = normalizeEmail(body?.email);
  const code = typeof body?.code === "string" ? body.code.replace(/\D/g, "") : "";
  if (!email || code.length !== 6) return fail("invalid_code", 400);

  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (!perIp(ip)) return fail("throttled", 429);

  const db = getAdmin();
  const { data: row, error } = await db
    .from("auth_codes")
    .select("code_hash, expires_at, attempts")
    .eq("email", email)
    .maybeSingle();
  if (error) {
    console.error("auth_code_read_failed", error.code);
    return fail("unavailable", 503);
  }
  if (!row || Date.parse(row.expires_at) < Date.now()) return fail("invalid_code", 400);
  if (row.attempts >= MAX_ATTEMPTS) {
    await db.from("auth_codes").delete().eq("email", email);
    return fail("too_many_attempts", 400);
  }
  if (!codeMatches(email, code, row.code_hash)) {
    await db.from("auth_codes").update({ attempts: row.attempts + 1 }).eq("email", email).eq("code_hash", row.code_hash);
    return fail("invalid_code", 400);
  }

  // Use the code exactly once: only the request that deletes it signs in.
  const { data: used } = await db
    .from("auth_codes")
    .delete()
    .eq("email", email)
    .eq("code_hash", row.code_hash)
    .select("email");
  if (!used?.length) return fail("invalid_code", 400);

  const { data: account, error: accErr } = await db
    .from("sync_accounts")
    .upsert({ email }, { onConflict: "email" })
    .select("id")
    .single();
  if (accErr || !account) {
    console.error("account_upsert_failed", accErr?.code);
    return fail("unavailable", 503);
  }

  const { token, exp } = signSession({ sub: account.id, email });
  return Response.json({ token, email, accountId: account.id, exp });
}
