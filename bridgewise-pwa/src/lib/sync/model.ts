/**
 * What is synced, shared by the phone and the server.
 *
 * Synced: orders, inventory, ledger_entries, payments, customers, and the business
 * details (one record). NOT synced: daily_statements (rebuilt on the phone
 * from ledger entries after every pull), chat history, the parse queue,
 * floating-button position, splash state and anything else device-specific.
 */
export const SYNC_STORES = ["orders", "inventory", "ledger_entries", "payments", "customers", "business"] as const;
export type SyncStore = (typeof SYNC_STORES)[number];

export function isSyncStore(s: unknown): s is SyncStore {
  return typeof s === "string" && (SYNC_STORES as readonly string[]).includes(s);
}

/** Local Dexie table for each synced store. */
export const LOCAL_TABLE: Record<SyncStore, string> = {
  orders: "orders",
  inventory: "inventory",
  ledger_entries: "ledger_entries",
  payments: "payments",
  customers: "customers",
  business: "business_profile",
};

/** Primary key field inside each record. */
export const PRIMARY_KEY: Record<SyncStore, string> = {
  orders: "order_id",
  inventory: "sku_id",
  ledger_entries: "txn_id",
  payments: "id",
  customers: "customer_id",
  business: "id",
};

/** Every id the app generates is built from these characters (see toIdToken). */
export const ID_RE = /^[A-Za-z0-9_+-]{1,200}$/;

/** Largest single record accepted (a business logo is the biggest, ~100 KB). */
export const MAX_RECORD_BYTES = 300_000;
export const PUSH_BATCH = 100;
export const PULL_PAGE = 500;

/**
 * Sync bookkeeping kept on every synced record under `_sync`.
 * v      – version, +1 on every local write
 * origin – who created the record: `${deviceId}.${random}`; same id with a
 *          different origin means two phones made the same order number
 * dev    – device of the last write
 */
export type SyncMeta = { v: number; origin: string; dev: string };

/** One change sent by a phone. `data: null` is a deletion. */
export type PushChange = {
  store: SyncStore;
  id: string;
  data: Record<string, unknown> | null;
  version: number;
  origin: string;
};

/** A row as the server keeps it. `updated_at` is server time. */
export type ServerRow = {
  id: string;
  data: Record<string, unknown> | null;
  version: number;
  device_id: string | null;
  updated_at: string;
  deleted_at: string | null;
};

export type PushResult =
  | { store: SyncStore; id: string; status: "ok" }
  /** Server kept its own copy (it wins under the rules); apply `row` locally. */
  | { store: SyncStore; id: string; status: "stale"; row: ServerRow }
  /** Same id, different origin: renumber the local record and push again. */
  | { store: SyncStore; id: string; status: "collision" };

export type PullResponse = { rows: ServerRow[]; next: string | null };

export function originOf(row: { data: Record<string, unknown> | null } | undefined): string | null {
  const meta = row?.data?._sync as SyncMeta | undefined;
  return typeof meta?.origin === "string" ? meta.origin : null;
}
