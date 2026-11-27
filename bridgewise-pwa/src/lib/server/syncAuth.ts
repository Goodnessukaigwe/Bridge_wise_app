import { createThrottle } from "@/lib/agent/throttle";
import { authConfigured, sessionFromRequest, type SessionClaims } from "@/lib/server/authToken";
import { dbConfigured } from "@/lib/server/supabaseAdmin";

const perAccount = createThrottle(120, 5 * 60_000);

/** Shared gate for /api/sync/*: configured, signed in, not runaway. */
export function syncGate(request: Request): { ok: true; claims: SessionClaims } | { ok: false; res: Response } {
  const fail = (error: string, status: number) => ({ ok: false as const, res: Response.json({ error }, { status }) });
  if (!authConfigured() || !dbConfigured()) return fail("unavailable", 503);
  const claims = sessionFromRequest(request);
  if (!claims) return fail("signed_out", 401);
  if (!perAccount(claims.sub)) return fail("throttled", 429);
  return { ok: true, claims };
}
