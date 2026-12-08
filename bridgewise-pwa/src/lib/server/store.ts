import type { BuyerOrder, PushSub, ShopInfo, ShopReport, Storefront, StoredItem } from "@/lib/shop/types";
import type { ServerRow, SyncStore } from "@/lib/sync/model";

/**
 * Everything the auth and sync routes need from the database. Production uses
 * Supabase (storeSupabase.ts) with the service role key; tests use the
 * in-memory copy (storeMemory.ts). Every sync call takes the user id from the
 * verified login token, never from a request body.
 */
export type AppUser = {
  id: string;
  email: string;
  password_hash: string;
  email_verified_at: string | null;
  business_name: string | null;
  failed_attempts: number;
  locked_until: string | null;
  created_at: string;
};

export type CodePurpose = "verify" | "reset";

export type EmailCode = {
  id: string;
  user_id: string;
  purpose: CodePurpose;
  code_hash: string;
  expires_at: string;
  used_at: string | null;
  attempts: number;
  created_at: string;
};

export type RefreshRow = {
  id: string;
  user_id: string;
  family_id: string;
  token_hash: string;
  device_id: string | null;
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
};

export type SyncWrite = Omit<ServerRow, "updated_at">;
export type PullCursor = { at: string; id: string } | null;

export interface ServerStore {
  users: {
    byEmail(email: string): Promise<AppUser | null>;
    byId(id: string): Promise<AppUser | null>;
    create(u: { email: string; password_hash: string }): Promise<AppUser>;
    update(id: string, patch: Partial<Omit<AppUser, "id" | "email" | "created_at">>): Promise<void>;
    /** Removes the user; the database cascades to codes, tokens and all synced rows. */
    delete(id: string): Promise<void>;
  };
  codes: {
    /** Adds a code and retires any unused code for the same user and purpose. */
    create(c: { user_id: string; purpose: CodePurpose; code_hash: string; expires_at: string }): Promise<EmailCode>;
    latest(userId: string, purpose: CodePurpose): Promise<EmailCode | null>;
    update(id: string, patch: Partial<Pick<EmailCode, "used_at" | "attempts">>): Promise<void>;
  };
  refresh: {
    create(r: Omit<RefreshRow, "created_at" | "revoked_at">): Promise<void>;
    get(id: string): Promise<RefreshRow | null>;
    /** Revokes one token only if it is still live. Returns false if it was already revoked (a race or reuse). */
    revokeIfLive(id: string): Promise<boolean>;
    revokeFamily(familyId: string): Promise<void>;
    revokeAllForUser(userId: string): Promise<void>;
  };
  /** Fixed-window counter. Returns false once `key` has been hit more than `limit` times in the window. */
  hitRateLimit(key: string, limit: number, windowSeconds: number): Promise<boolean>;
  /** The private shop link. Vendor routes pass the user id from the token; buyer routes look up by slug. */
  shop: {
    get(userId: string): Promise<Storefront | null>;
    bySlug(slug: string): Promise<Storefront | null>;
    /** Creates the row (with `slug`) if there is none, otherwise changes only the fields given. */
    save(
      userId: string,
      slug: string,
      patch: Partial<Pick<Storefront, "enabled" | "business_name" | "whatsapp_number" | "email_backup" | "pay_accounts"> & { shop_info: ShopInfo }> & { items?: StoredItem[] },
    ): Promise<Storefront>;
    /** A new slug; the old link stops working at once. */
    rotate(userId: string, newSlug: string): Promise<Storefront | null>;
  };
  buyerOrders: {
    create(o: Omit<BuyerOrder, "id" | "created_at" | "imported_at">): Promise<BuyerOrder>;
    /** Orders the vendor's app has not received yet, oldest first. */
    pending(userId: string, limit: number): Promise<BuyerOrder[]>;
    /** Marks these orders (of this user only) as received. Safe to repeat. */
    ack(userId: string, ids: string[]): Promise<void>;
    /** How many orders ever arrived through the link. */
    count(userId: string): Promise<number>;
    codeTaken(userId: string, code: string): Promise<boolean>;
    /** Deletes orders received more than `days` days ago. */
    purge(days: number): Promise<void>;
  };
  /** Reports from buyers. Written by the public report route; read in the Supabase table editor. */
  reports: {
    create(r: Omit<ShopReport, "id" | "created_at">): Promise<void>;
  };
  push: {
    upsert(sub: PushSub): Promise<void>;
    list(userId: string): Promise<PushSub[]>;
    remove(endpoint: string, userId?: string): Promise<void>;
    touch(endpoint: string): Promise<void>;
  };
  /** Product photo files. Paths are `<vendor folder>/<photo id>.jpg`. */
  photos: {
    put(path: string, bytes: Uint8Array): Promise<void>;
    count(folder: string): Promise<number>;
    remove(paths: string[]): Promise<void>;
    removeFolder(folder: string): Promise<void>;
    /** The public web address of a path. */
    url(path: string): string;
  };
  sync: {
    get(userId: string, store: SyncStore, ids: string[]): Promise<ServerRow[]>;
    /** Upserts; the database sets updated_at. */
    put(userId: string, store: SyncStore, rows: SyncWrite[]): Promise<void>;
    /** Rows after the cursor, ordered by (updated_at, id). */
    since(userId: string, store: SyncStore, after: PullCursor, limit: number): Promise<ServerRow[]>;
  };
}

let override: ServerStore | null = null;

/** Tests only. */
export function setStoreForTests(s: ServerStore | null) {
  override = s;
}

export async function getStore(): Promise<ServerStore> {
  if (override) return override;
  const { supabaseStore } = await import("@/lib/server/storeSupabase");
  return supabaseStore();
}
