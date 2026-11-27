import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { ServerRow, SyncStore } from "@/lib/sync/model";
import type { AppUser, EmailCode, RefreshRow, ServerStore } from "@/lib/server/store";

/**
 * Supabase as a plain database, reached only from these server routes with the
 * service role key (which bypasses row-level security). Supabase Auth is not
 * used. Never import this from client code.
 */
let cached: ServerStore | null = null;

export function dbConfigured(): boolean {
  return !!process.env.SUPABASE_URL?.trim() && !!process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
}

const TABLE: Record<SyncStore, string> = {
  orders: "sync_orders",
  inventory: "sync_inventory",
  ledger_entries: "sync_ledger_entries",
  customers: "sync_customers",
  business: "sync_business",
};

const SYNC_COLS = "id,data,version,device_id,updated_at,deleted_at";

/** Database errors carry only their code into logs, never data. */
function check<T>(r: { data: T; error: { code?: string } | null }, what: string): T {
  if (r.error) throw new Error(`db_${what}_${r.error.code ?? "error"}`);
  return r.data;
}

export function supabaseStore(): ServerStore {
  if (cached) return cached;
  if (!dbConfigured()) throw new Error("db_not_configured");
  const db: SupabaseClient = createClient(process.env.SUPABASE_URL!.trim(), process.env.SUPABASE_SERVICE_ROLE_KEY!.trim(), {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  cached = {
    users: {
      async byEmail(email) {
        return check(await db.from("app_users").select("*").eq("email", email).maybeSingle(), "user") as AppUser | null;
      },
      async byId(id) {
        return check(await db.from("app_users").select("*").eq("id", id).maybeSingle(), "user") as AppUser | null;
      },
      async create(u) {
        return check(await db.from("app_users").insert(u).select("*").single(), "user_create") as AppUser;
      },
      async update(id, patch) {
        check(await db.from("app_users").update(patch).eq("id", id), "user_update");
      },
      async delete(id) {
        check(await db.from("app_users").delete().eq("id", id), "user_delete");
      },
    },
    codes: {
      async create(c) {
        check(
          await db
            .from("email_codes")
            .update({ used_at: new Date().toISOString() })
            .eq("user_id", c.user_id)
            .eq("purpose", c.purpose)
            .is("used_at", null),
          "code_retire",
        );
        return check(await db.from("email_codes").insert(c).select("*").single(), "code_create") as EmailCode;
      },
      async latest(userId, purpose) {
        return check(
          await db
            .from("email_codes")
            .select("*")
            .eq("user_id", userId)
            .eq("purpose", purpose)
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle(),
          "code",
        ) as EmailCode | null;
      },
      async update(id, patch) {
        check(await db.from("email_codes").update(patch).eq("id", id), "code_update");
      },
    },
    refresh: {
      async create(r) {
        check(await db.from("refresh_tokens").insert(r), "rt_create");
      },
      async get(id) {
        return check(await db.from("refresh_tokens").select("*").eq("id", id).maybeSingle(), "rt") as RefreshRow | null;
      },
      async revokeIfLive(id) {
        const rows = check(
          await db
            .from("refresh_tokens")
            .update({ revoked_at: new Date().toISOString() })
            .eq("id", id)
            .is("revoked_at", null)
            .select("id"),
          "rt_revoke",
        ) as unknown[] | null;
        return (rows?.length ?? 0) > 0;
      },
      async revokeFamily(familyId) {
        check(
          await db.from("refresh_tokens").update({ revoked_at: new Date().toISOString() }).eq("family_id", familyId).is("revoked_at", null),
          "rt_family",
        );
      },
      async revokeAllForUser(userId) {
        check(
          await db.from("refresh_tokens").update({ revoked_at: new Date().toISOString() }).eq("user_id", userId).is("revoked_at", null),
          "rt_user",
        );
      },
    },
    async hitRateLimit(key, limit, windowSeconds) {
      const allowed = check(
        await db.rpc("hit_rate_limit", { p_key: key, p_limit: limit, p_window_seconds: windowSeconds }),
        "rate",
      );
      return allowed === true;
    },
    sync: {
      async get(userId, store, ids) {
        if (ids.length === 0) return [];
        return (check(await db.from(TABLE[store]).select(SYNC_COLS).eq("user_id", userId).in("id", ids), "sync_get") ??
          []) as ServerRow[];
      },
      async put(userId, store, rows) {
        if (rows.length === 0) return;
        check(
          await db.from(TABLE[store]).upsert(
            rows.map((r) => ({ ...r, user_id: userId })),
            { onConflict: "user_id,id" },
          ),
          "sync_put",
        );
      },
      async since(userId, store, after, limit) {
        let q = db
          .from(TABLE[store])
          .select(SYNC_COLS)
          .eq("user_id", userId)
          .order("updated_at", { ascending: true })
          .order("id", { ascending: true })
          .limit(limit);
        // Ids match ID_RE and timestamps are ISO, so both are safe inside the filter.
        if (after?.id === "") q = q.gte("updated_at", after.at);
        else if (after) q = q.or(`updated_at.gt."${after.at}",and(updated_at.eq."${after.at}",id.gt.${after.id})`);
        return (check(await q, "sync_since") ?? []) as ServerRow[];
      },
    },
  };
  return cached;
}
