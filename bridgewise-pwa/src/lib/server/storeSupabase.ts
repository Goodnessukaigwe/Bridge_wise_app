import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { BuyerOrder, PushSub, Storefront } from "@/lib/shop/types";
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
  payments: "sync_payments",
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

  const bucket = () => db.storage.from("product-photos");
  const listFolder = async (folder: string) => {
    const r = await bucket().list(folder, { limit: 1000 });
    if (r.error) throw new Error("db_photo_list_error");
    return r.data.map((f) => `${folder}/${f.name}`);
  };
  const removePaths = async (paths: string[]) => {
    if (paths.length === 0) return;
    if ((await bucket().remove(paths)).error) throw new Error("db_photo_remove_error");
  };

  cached = {
    photos: {
      async put(path, bytes) {
        const r = await bucket().upload(path, bytes, { contentType: "image/jpeg", cacheControl: "31536000", upsert: true });
        if (r.error) throw new Error("db_photo_put_error");
      },
      async count(folder) {
        return (await listFolder(folder)).length;
      },
      remove: removePaths,
      async removeFolder(folder) {
        await removePaths(await listFolder(folder));
      },
      url(path) {
        return bucket().getPublicUrl(path).data.publicUrl;
      },
    },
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
    shop: {
      async get(userId) {
        return check(await db.from("storefronts").select("*").eq("user_id", userId).maybeSingle(), "shop_get") as Storefront | null;
      },
      async bySlug(slug) {
        return check(await db.from("storefronts").select("*").eq("slug", slug).maybeSingle(), "shop_slug") as Storefront | null;
      },
      async save(userId, slug, patch) {
        const existing = check(await db.from("storefronts").select("user_id").eq("user_id", userId).maybeSingle(), "shop_exists");
        const row = { ...patch, updated_at: new Date().toISOString() };
        // If the payment-details migration has not been run yet, save everything else instead of failing.
        const run = async (r: typeof row) =>
          existing
            ? await db.from("storefronts").update(r).eq("user_id", userId).select("*").single()
            : await db.from("storefronts").insert({ user_id: userId, slug, ...r }).select("*").single();
        let res = await run(row);
        if (res.error && /pay_accounts|shop_info/.test(res.error.message ?? "")) {
          const { pay_accounts: _a, shop_info: _b, ...rest } = row as Record<string, unknown>;
          void _a;
          void _b;
          res = await run(rest as typeof row);
        }
        return check(res, existing ? "shop_update" : "shop_create") as Storefront;
      },
      async rotate(userId, newSlug) {
        const now = new Date().toISOString();
        return check(
          await db.from("storefronts").update({ slug: newSlug, rotated_at: now, updated_at: now }).eq("user_id", userId).select("*").maybeSingle(),
          "shop_rotate",
        ) as Storefront | null;
      },
    },
    reports: {
      async create(r) {
        check(await db.from("shop_reports").insert(r), "report_create");
      },
    },
    buyerOrders: {
      async create(o) {
        return check(await db.from("buyer_orders").insert(o).select("*").single(), "buyer_create") as BuyerOrder;
      },
      async pending(userId, limit) {
        return (check(
          await db.from("buyer_orders").select("*").eq("user_id", userId).is("imported_at", null).order("created_at", { ascending: true }).limit(limit),
          "buyer_pending",
        ) ?? []) as BuyerOrder[];
      },
      async ack(userId, ids) {
        if (ids.length === 0) return;
        check(
          await db.from("buyer_orders").update({ imported_at: new Date().toISOString() }).eq("user_id", userId).in("id", ids).is("imported_at", null),
          "buyer_ack",
        );
      },
      async count(userId) {
        const r = await db.from("buyer_orders").select("id", { count: "exact", head: true }).eq("user_id", userId);
        if (r.error) throw new Error(`db_buyer_count_${r.error.code ?? "error"}`);
        return r.count ?? 0;
      },
      async codeTaken(userId, code) {
        const rows = check(await db.from("buyer_orders").select("id").eq("user_id", userId).eq("code", code).is("imported_at", null).limit(1), "buyer_code") as unknown[] | null;
        return (rows?.length ?? 0) > 0;
      },
      async purge(days) {
        const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
        check(await db.from("buyer_orders").delete().lt("imported_at", cutoff), "buyer_purge");
      },
    },
    push: {
      async upsert(sub) {
        check(await db.from("push_subscriptions").upsert(sub, { onConflict: "endpoint" }), "push_upsert");
      },
      async list(userId) {
        return (check(await db.from("push_subscriptions").select("*").eq("user_id", userId), "push_list") ?? []) as PushSub[];
      },
      async remove(endpoint, userId) {
        let q = db.from("push_subscriptions").delete().eq("endpoint", endpoint);
        if (userId) q = q.eq("user_id", userId);
        check(await q, "push_remove");
      },
      async touch(endpoint) {
        check(await db.from("push_subscriptions").update({ last_success_at: new Date().toISOString() }).eq("endpoint", endpoint), "push_touch");
      },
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
