import { syncGate } from "@/lib/server/syncAuth";
import { getAdmin } from "@/lib/server/supabaseAdmin";

export const runtime = "nodejs";

const MAX_LIMIT = 500;

/** POST { since, limit } with the session token → this account's rows changed after `since`, oldest first. */
export async function POST(request: Request) {
  const gate = syncGate(request);
  if (!gate.ok) return gate.res;

  const body = (await request.json().catch(() => null)) as { since?: unknown; limit?: unknown } | null;
  const since = typeof body?.since === "string" && !Number.isNaN(Date.parse(body.since)) ? body.since : null;
  const limit = Math.min(MAX_LIMIT, Math.max(1, Number(body?.limit) || MAX_LIMIT));

  let q = getAdmin()
    .from("sync_records")
    .select("tbl,id,data,updated_at,deleted,server_at")
    .eq("user_id", gate.claims.sub)
    .order("server_at", { ascending: true })
    .limit(limit);
  if (since) q = q.gt("server_at", since);
  const { data, error } = await q;
  if (error) {
    console.error("sync_pull_failed", error.code);
    return Response.json({ error: "server_failed" }, { status: 502 });
  }
  return Response.json({ rows: (data ?? []).map((r) => ({ ...r, updated_at: Number(r.updated_at) })) });
}
