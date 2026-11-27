import { syncGate } from "@/lib/server/syncAuth";
import { getAdmin } from "@/lib/server/supabaseAdmin";
import { SYNCED_TABLES } from "@/lib/sync/stamps";

export const runtime = "nodejs";

const MAX_ROWS = 200;
const MAX_BODY = 3_000_000;
const MAX_ROW_BYTES = 200_000;

type InRow = { tbl: string; id: string; data: Record<string, unknown> | null; updated_at: number; deleted: boolean };

function valid(r: unknown): r is InRow {
  if (!r || typeof r !== "object") return false;
  const x = r as InRow;
  if (!(SYNCED_TABLES as readonly string[]).includes(x.tbl)) return false;
  if (typeof x.id !== "string" || x.id.length < 1 || x.id.length > 200) return false;
  if (!Number.isSafeInteger(x.updated_at) || x.updated_at < 0) return false;
  if (typeof x.deleted !== "boolean") return false;
  if (x.deleted) return x.data === null;
  if (!x.data || typeof x.data !== "object" || Array.isArray(x.data)) return false;
  return JSON.stringify(x.data).length <= MAX_ROW_BYTES;
}

/** POST { rows } with the session token → upserts into this account's mirror. */
export async function POST(request: Request) {
  const gate = syncGate(request);
  if (!gate.ok) return gate.res;

  const text = await request.text().catch(() => "");
  if (!text || text.length > MAX_BODY) return Response.json({ error: "too_large" }, { status: 413 });
  let rows: unknown;
  try {
    rows = (JSON.parse(text) as { rows?: unknown }).rows;
  } catch {
    return Response.json({ error: "bad_request" }, { status: 400 });
  }
  if (!Array.isArray(rows) || rows.length > MAX_ROWS || !rows.every(valid)) {
    return Response.json({ error: "bad_request" }, { status: 400 });
  }
  if (rows.length === 0) return Response.json({ ok: true });

  // The account comes from the signed token only, never from the body.
  const { error } = await getAdmin()
    .from("sync_records")
    .upsert(
      rows.map((r) => ({ user_id: gate.claims.sub, tbl: r.tbl, id: r.id, data: r.data, updated_at: r.updated_at, deleted: r.deleted })),
      { onConflict: "user_id,tbl,id" },
    );
  if (error) {
    console.error("sync_push_failed", error.code);
    return Response.json({ error: "server_failed" }, { status: 502 });
  }
  return Response.json({ ok: true });
}
