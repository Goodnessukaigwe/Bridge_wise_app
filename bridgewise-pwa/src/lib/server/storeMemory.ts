import { randomUUID } from "node:crypto";
import type { BuyerOrder, PushSub, ShopReport, Storefront } from "@/lib/shop/types";
import type { ServerRow, SyncStore } from "@/lib/sync/model";
import type { AppUser, EmailCode, RefreshRow, ServerStore } from "@/lib/server/store";

/**
 * In-memory ServerStore for tests. Mirrors the SQL: unique lowercase emails,
 * cascade on user delete, a server clock for updated_at, per-user sync rows.
 */
export function memoryStore() {
  const users = new Map<string, AppUser>();
  const codes = new Map<string, EmailCode>();
  const tokens = new Map<string, RefreshRow>();
  const rates = new Map<string, { start: number; count: number }>();
  const sync = new Map<string, ServerRow>(); // `${user}|${store}|${id}`
  const storefronts = new Map<string, Storefront>(); // by user id
  const buyerRows = new Map<string, BuyerOrder>();
  const reportRows: ShopReport[] = [];
  const pushRows = new Map<string, PushSub>(); // by endpoint
  let clock = Date.parse("2026-11-28T00:00:00.000Z");
  let fail = 0;
  const files = new Map<string, Uint8Array>(); // photo path -> bytes
  const inFolder = (folder: string) => [...files.keys()].filter((p) => p.startsWith(`${folder}/`));

  const now = () => new Date().toISOString();
  const serverTime = () => new Date((clock += 1)).toISOString();
  const k = (u: string, s: SyncStore, id: string) => `${u}|${s}|${id}`;
  const maybeFail = () => {
    if (fail > 0) {
      fail--;
      throw new Error("db_sync_put_simulated");
    }
  };

  const store: ServerStore = {
    photos: {
      async put(path, bytes) {
        files.set(path, bytes);
      },
      async count(folder) {
        return inFolder(folder).length;
      },
      async remove(paths) {
        for (const p of paths) files.delete(p);
      },
      async removeFolder(folder) {
        for (const p of inFolder(folder)) files.delete(p);
      },
      url: (path) => `https://photos.test/${path}`,
    },
    users: {
      async byEmail(email) {
        return [...users.values()].find((u) => u.email === email) ?? null;
      },
      async byId(id) {
        return users.get(id) ?? null;
      },
      async create(u) {
        if ([...users.values()].some((x) => x.email === u.email)) throw new Error("db_user_create_23505");
        const row: AppUser = {
          id: randomUUID(),
          email: u.email,
          password_hash: u.password_hash,
          email_verified_at: null,
          business_name: null,
          failed_attempts: 0,
          locked_until: null,
          created_at: now(),
        };
        users.set(row.id, row);
        return { ...row };
      },
      async update(id, patch) {
        const u = users.get(id);
        if (u) users.set(id, { ...u, ...patch });
      },
      async delete(id) {
        users.delete(id);
        for (const [cid, c] of codes) if (c.user_id === id) codes.delete(cid);
        for (const [tid, t] of tokens) if (t.user_id === id) tokens.delete(tid);
        for (const key of sync.keys()) if (key.startsWith(`${id}|`)) sync.delete(key);
      },
    },
    codes: {
      async create(c) {
        for (const x of codes.values()) {
          if (x.user_id === c.user_id && x.purpose === c.purpose && !x.used_at) x.used_at = now();
        }
        const row: EmailCode = { id: randomUUID(), used_at: null, attempts: 0, created_at: now(), ...c };
        codes.set(row.id, row);
        return { ...row };
      },
      async latest(userId, purpose) {
        const all = [...codes.values()].filter((c) => c.user_id === userId && c.purpose === purpose);
        const last = all[all.length - 1];
        return last ? { ...last } : null;
      },
      async update(id, patch) {
        const c = codes.get(id);
        if (c) codes.set(id, { ...c, ...patch });
      },
    },
    refresh: {
      async create(r) {
        tokens.set(r.id, { ...r, revoked_at: null, created_at: now() });
      },
      async get(id) {
        const t = tokens.get(id);
        return t ? { ...t } : null;
      },
      async revokeIfLive(id) {
        const t = tokens.get(id);
        if (!t || t.revoked_at) return false;
        t.revoked_at = now();
        return true;
      },
      async revokeFamily(familyId) {
        for (const t of tokens.values()) if (t.family_id === familyId && !t.revoked_at) t.revoked_at = now();
      },
      async revokeAllForUser(userId) {
        for (const t of tokens.values()) if (t.user_id === userId && !t.revoked_at) t.revoked_at = now();
      },
    },
    async hitRateLimit(key, limit, windowSeconds) {
      const t = Date.now();
      const r = rates.get(key);
      if (!r || t - r.start > windowSeconds * 1000) {
        rates.set(key, { start: t, count: 1 });
        return 1 <= limit;
      }
      r.count++;
      return r.count <= limit;
    },
    shop: {
      async get(userId) {
        const r = storefronts.get(userId);
        return r ? structuredClone(r) : null;
      },
      async bySlug(slug) {
        const r = [...storefronts.values()].find((x) => x.slug === slug);
        return r ? structuredClone(r) : null;
      },
      async save(userId, slug, patch) {
        const t = now();
        const cur = storefronts.get(userId);
        const next: Storefront = cur
          ? { ...cur, ...structuredClone(patch), updated_at: t }
          : {
              user_id: userId,
              slug,
              enabled: false,
              business_name: "",
              whatsapp_number: "",
              items: [],
              pay_accounts: [],
              shop_info: { show: false, area: "", landmark: "", link: "" },
              email_backup: false,
              created_at: t,
              rotated_at: t,
              updated_at: t,
              ...structuredClone(patch),
            };
        storefronts.set(userId, next);
        return structuredClone(next);
      },
      async rotate(userId, newSlug) {
        const cur = storefronts.get(userId);
        if (!cur) return null;
        if ([...storefronts.values()].some((x) => x.user_id !== userId && x.slug === newSlug)) throw new Error("db_shop_rotate_23505");
        const t = now();
        const next = { ...cur, slug: newSlug, rotated_at: t, updated_at: t };
        storefronts.set(userId, next);
        return structuredClone(next);
      },
    },
    reports: {
      async create(r) {
        reportRows.push({ ...structuredClone(r), id: randomUUID(), created_at: now() });
      },
    },
    buyerOrders: {
      async create(o) {
        const row: BuyerOrder = { ...structuredClone(o), id: randomUUID(), created_at: now(), imported_at: null };
        buyerRows.set(row.id, row);
        return structuredClone(row);
      },
      async pending(userId, limit) {
        return [...buyerRows.values()]
          .filter((r) => r.user_id === userId && !r.imported_at)
          .sort((a, b) => a.created_at.localeCompare(b.created_at))
          .slice(0, limit)
          .map((r) => structuredClone(r));
      },
      async ack(userId, ids) {
        for (const id of ids) {
          const r = buyerRows.get(id);
          if (r && r.user_id === userId && !r.imported_at) r.imported_at = now();
        }
      },
      async count(userId) {
        return [...buyerRows.values()].filter((r) => r.user_id === userId).length;
      },
      async codeTaken(userId, code) {
        return [...buyerRows.values()].some((r) => r.user_id === userId && r.code === code && !r.imported_at);
      },
      async purge(days) {
        const cutoff = Date.now() - days * 86_400_000;
        for (const [id, r] of buyerRows) if (r.imported_at && Date.parse(r.imported_at) < cutoff) buyerRows.delete(id);
      },
      /** Tests only. */
      _backdateImported(id: string, daysAgo: number) {
        const r = buyerRows.get(id);
        if (r) r.imported_at = new Date(Date.now() - daysAgo * 86_400_000).toISOString();
      },
      _all() {
        return [...buyerRows.values()].map((r) => structuredClone(r));
      },
    } as ServerStore["buyerOrders"] & { _backdateImported(id: string, d: number): void; _all(): BuyerOrder[] },
    push: {
      async upsert(sub) {
        pushRows.set(sub.endpoint, { ...structuredClone(sub), created_at: sub.created_at ?? now() });
      },
      async list(userId) {
        return [...pushRows.values()].filter((r) => r.user_id === userId).map((r) => structuredClone(r));
      },
      async remove(endpoint, userId) {
        const r = pushRows.get(endpoint);
        if (r && (!userId || r.user_id === userId)) pushRows.delete(endpoint);
      },
      async touch(endpoint) {
        const r = pushRows.get(endpoint);
        if (r) r.last_success_at = now();
      },
    },
    sync: {
      async get(userId, s, ids) {
        return ids.map((id) => sync.get(k(userId, s, id))).filter((r): r is ServerRow => !!r).map((r) => structuredClone(r));
      },
      async put(userId, s, rows) {
        maybeFail();
        for (const r of rows) sync.set(k(userId, s, r.id), { ...structuredClone(r), updated_at: serverTime() });
      },
      async since(userId, s, after, limit) {
        return [...sync.entries()]
          .filter(([key]) => key.startsWith(`${userId}|${s}|`))
          .map(([, r]) => r)
          .filter((r) => !after || r.updated_at > after.at || (r.updated_at === after.at && r.id > after.id))
          .sort((a, b) => a.updated_at.localeCompare(b.updated_at) || a.id.localeCompare(b.id))
          .slice(0, limit)
          .map((r) => structuredClone(r));
      },
    },
  };

  return {
    store,
    users,
    codes,
    tokens,
    sync,
    files,
    reports: reportRows,
    /** Make the next `n` sync writes fail, to test retries. */
    failNextPuts(n: number) {
      fail = n;
    },
  };
}
