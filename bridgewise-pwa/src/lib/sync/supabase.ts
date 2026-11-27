import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { RemoteRow, SyncRemote } from "@/lib/sync/cloudSync";

const SB_URL = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
const KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ?? "";

/** Backup is offered only when both public values are set. Without them every sync call is a no-op. */
export const cloudConfigured = !!SB_URL && !!KEY;

let client: SupabaseClient | null = null;

/** Browser-only Supabase client, or null when not configured / on the server. */
export function getSupabase(): SupabaseClient | null {
  if (!cloudConfigured || typeof window === "undefined") return null;
  client ??= createClient(SB_URL, KEY, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      // Sign-in is a 6-digit email code typed into the app, never a link.
      detectSessionInUrl: false,
      storageKey: "onrecord_auth",
    },
  });
  return client;
}

const COLUMNS = "tbl,id,data,updated_at,deleted,server_at";

/** `public.sync_records` for one signed-in vendor. Row-level security limits it to their rows. */
export function supabaseRemote(sb: SupabaseClient, userId: string): SyncRemote {
  return {
    userId,
    async upsert(rows: RemoteRow[]) {
      const { error } = await sb.from("sync_records").upsert(
        rows.map((r) => ({
          user_id: userId,
          tbl: r.tbl,
          id: r.id,
          data: r.data,
          updated_at: r.updated_at,
          deleted: r.deleted,
        })),
        { onConflict: "user_id,tbl,id" },
      );
      if (error) throw new Error(`push_failed: ${error.code ?? ""} ${error.message}`);
    },
    async pullSince(since, limit) {
      let q = sb.from("sync_records").select(COLUMNS).order("server_at", { ascending: true }).limit(limit);
      if (since) q = q.gt("server_at", since);
      const { data, error } = await q;
      if (error) throw new Error(`pull_failed: ${error.code ?? ""} ${error.message}`);
      return (data ?? []).map((r) => ({ ...r, updated_at: Number(r.updated_at) })) as RemoteRow[];
    },
  };
}
