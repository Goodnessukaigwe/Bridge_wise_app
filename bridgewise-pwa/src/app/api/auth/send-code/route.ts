import { createThrottle } from "@/lib/agent/throttle";
import { authConfigured, hashCode, newCode, normalizeEmail } from "@/lib/server/authToken";
import { emailConfigured, sendCodeEmail } from "@/lib/server/resend";
import { dbConfigured, getAdmin } from "@/lib/server/supabaseAdmin";

export const runtime = "nodejs";

const CODE_TTL_MS = 10 * 60_000;
const RESEND_GAP_MS = 45_000;
// Best-effort per instance; the 45s gap below is enforced in the database.
const perIp = createThrottle(10, 10 * 60_000);
const perEmail = createThrottle(4, 10 * 60_000);

const fail = (error: string, status: number) => Response.json({ error }, { status });

/** POST { email } → emails a 6-digit code via Resend. */
export async function POST(request: Request) {
  if (!authConfigured() || !dbConfigured() || !emailConfigured()) return fail("unavailable", 503);

  const body = (await request.json().catch(() => null)) as { email?: unknown } | null;
  const email = normalizeEmail(body?.email);
  if (!email) return fail("bad_email", 400);

  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (!perIp(ip) || !perEmail(email)) return fail("throttled", 429);

  const db = getAdmin();
  const { data: pending, error: readErr } = await db
    .from("auth_codes")
    .select("sent_at")
    .eq("email", email)
    .maybeSingle();
  if (readErr) {
    console.error("auth_code_read_failed", readErr.code);
    return fail("unavailable", 503);
  }
  if (pending && Date.now() - Date.parse(pending.sent_at) < RESEND_GAP_MS) return fail("throttled", 429);

  const code = newCode();
  const now = Date.now();
  const { error: writeErr } = await db.from("auth_codes").upsert({
    email,
    code_hash: hashCode(email, code),
    expires_at: new Date(now + CODE_TTL_MS).toISOString(),
    attempts: 0,
    sent_at: new Date(now).toISOString(),
  });
  if (writeErr) {
    console.error("auth_code_write_failed", writeErr.code);
    return fail("unavailable", 503);
  }

  const sent = await sendCodeEmail(email, code).catch(() => ({ ok: false as const, status: 0 }));
  if (!sent.ok) {
    // Status only; never the address or the code.
    console.error("resend_failed", sent.status);
    return fail("email_failed", 502);
  }
  return Response.json({ ok: true });
}
