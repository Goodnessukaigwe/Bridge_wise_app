import { db } from "@/lib/db/dexie";
import { markRemote, nextStamp, observeStamp, SYNCED_TABLES, type SyncedTable } from "@/lib/sync/stamps";

/** One mirrored record as stored in `public.sync_records`. */
export type RemoteRow = {
  tbl: SyncedTable;
  id: string;
  data: Record<string, unknown> | null;
  updated_at: number;
  deleted: boolean;
  /** Server clock (ISO). Present on pulled rows only. */
  server_at?: string;
};

/** What the engine needs from the cloud. Supabase in the app, an in-memory fake in tests. */
export interface SyncRemote {
  userId: string;
  upsert(rows: RemoteRow[]): Promise<void>;
  /** Rows with server_at after `since` (or all when null), oldest first. */
  pullSince(since: string | null, limit: number): Promise<RemoteRow[]>;
}

export interface CursorStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

export const localCursors: CursorStore = {
  get(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      /* Cursor lost: the next sync re-sends and re-reads, which is harmless. */
    }
  },
};

export const PRIMARY_KEY: Record<SyncedTable, string> = {
  orders: "order_id",
  inventory: "sku_id",
  ledger_entries: "txn_id",
  daily_statements: "date_key",
  customers: "customer_id",
};

const PUSH_BATCH = 200;
export const PULL_PAGE = 500;
/**
 * A write's stamp is taken when the app issues it, but it may commit a moment
 * later, after a push has read past it. Each push therefore re-reads the last
 * 30s; the server ignores rows it already has (same or older updated_at).
 */
const PUSH_OVERLAP_MS = 30_000;
/** Same idea for pulls: rows committed out of server_at order are caught next time. */
const PULL_OVERLAP_MS = 5_000;

const pushKey = (uid: string) => `onrecord_sync_push_${uid}`;
const pullKey = (uid: string) => `onrecord_sync_pull_${uid}`;

/** Sends every local change since the last push. Returns how many rows went up. */
export async function pushChanges(remote: SyncRemote, cursors: CursorStore = localCursors): Promise<number> {
  const since = Number(cursors.get(pushKey(remote.userId)) ?? 0) || 0;
  const startedAt = nextStamp();

  const rows: RemoteRow[] = [];
  const stones = await db.transaction(
    "r",
    [...SYNCED_TABLES.map((t) => db.table(t)), db.sync_tombstones],
    async () => {
      for (const tbl of SYNCED_TABLES) {
        const changed = await db.table(tbl).where("updated_at").above(since).toArray();
        for (const data of changed) {
          rows.push({ tbl, id: String(data[PRIMARY_KEY[tbl]]), data, updated_at: data.updated_at, deleted: false });
        }
      }
      return db.sync_tombstones.toArray();
    },
  );
  for (const s of stones) {
    rows.push({ tbl: s.tbl, id: s.id, data: null, updated_at: s.updated_at, deleted: true });
  }

  for (let i = 0; i < rows.length; i += PUSH_BATCH) {
    await remote.upsert(rows.slice(i, i + PUSH_BATCH));
  }

  // Sent: drop the tombstones that were not replaced by a newer delete meanwhile.
  await db.transaction("rw", db.sync_tombstones, async () => {
    for (const s of stones) {
      const now = await db.sync_tombstones.get(s.key);
      if (now && now.updated_at === s.updated_at) await db.sync_tombstones.delete(s.key);
    }
  });
  cursors.set(pushKey(remote.userId), String(Math.max(0, startedAt - PUSH_OVERLAP_MS)));
  return rows.length;
}

/**
 * Should a cloud row replace the local one?
 *
 * 1. A confirmed sale (ledger_committed) is never replaced by an uncommitted
 *    copy or a delete; an uncommitted local copy always yields to a committed
 *    cloud one. Stock and money were already moved by that confirm.
 * 2. Otherwise the newer updated_at wins (last write wins).
 *
 * The server trigger applies the same rule, so all devices converge.
 * Known limit: stock counts are whole-row last-write-wins, so two phones
 * selling the same SKU while both offline can lose one decrement.
 */
export function takeRemote(
  tbl: SyncedTable,
  local: Record<string, unknown> | undefined,
  remote: RemoteRow,
): boolean {
  if (!local) return !remote.deleted;
  if (tbl === "orders") {
    const localCommitted = local.ledger_committed === true;
    const remoteCommitted = !remote.deleted && remote.data?.ledger_committed === true;
    if (localCommitted && !remoteCommitted) return false;
    if (remoteCommitted && !localCommitted) return true;
  }
  const localAt = typeof local.updated_at === "number" ? local.updated_at : 0;
  return remote.updated_at > localAt;
}

function validRow(r: RemoteRow): boolean {
  if (!(SYNCED_TABLES as readonly string[]).includes(r.tbl)) return false;
  if (typeof r.id !== "string" || !r.id || typeof r.updated_at !== "number") return false;
  if (r.deleted) return true;
  return !!r.data && typeof r.data === "object" && String(r.data[PRIMARY_KEY[r.tbl]]) === r.id;
}

/** Applies cloud rows locally without re-stamping them. Returns how many changed. */
export async function applyRemote(rows: RemoteRow[]): Promise<number> {
  let changed = 0;
  await db.transaction("rw", SYNCED_TABLES.map((t) => db.table(t)), async (tx) => {
    markRemote(tx);
    for (const r of rows) {
      if (!validRow(r)) continue;
      // A peer whose clock runs ahead must not make this phone's next edit look older.
      observeStamp(r.updated_at);
      const table = db.table(r.tbl);
      const local = (await table.get(r.id)) as Record<string, unknown> | undefined;
      if (!takeRemote(r.tbl, local, r)) continue;
      if (r.deleted) await table.delete(r.id);
      else await table.put({ ...r.data, updated_at: r.updated_at });
      changed++;
    }
  });
  return changed;
}

/** Fetches and applies everything changed in the cloud since the last pull. */
export async function pullChanges(remote: SyncRemote, cursors: CursorStore = localCursors): Promise<number> {
  const saved = cursors.get(pullKey(remote.userId));
  let since = saved ? new Date(Date.parse(saved) - PULL_OVERLAP_MS).toISOString() : null;
  let latest = saved;
  let changed = 0;
  for (;;) {
    const rows = await remote.pullSince(since, PULL_PAGE);
    changed += rows.length ? await applyRemote(rows) : 0;
    const last = rows[rows.length - 1]?.server_at;
    if (last && (!latest || Date.parse(last) > Date.parse(latest))) latest = last;
    if (rows.length < PULL_PAGE || !last) break;
    since = last;
  }
  if (latest && latest !== saved) cursors.set(pullKey(remote.userId), latest);
  return changed;
}

/** Push first so local changes are safe, then pull what other devices did. */
export async function syncOnce(remote: SyncRemote, cursors: CursorStore = localCursors) {
  const pushed = await pushChanges(remote, cursors);
  const pulled = await pullChanges(remote, cursors);
  return { pushed, pulled };
}
