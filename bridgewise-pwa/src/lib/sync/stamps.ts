import type Dexie from "dexie";
import type { Transaction } from "dexie";

/** The local stores mirrored to the cloud. Chat, sync_queue and tombstones stay on the phone. */
export const SYNCED_TABLES = [
  "orders",
  "inventory",
  "ledger_entries",
  "daily_statements",
  "customers",
] as const;
export type SyncedTable = (typeof SYNCED_TABLES)[number];

/** A local delete waiting to be sent to the cloud. */
export interface SyncTombstone {
  /** `${tbl}:${id}` */
  key: string;
  tbl: SyncedTable;
  id: string;
  updated_at: number;
}

const remoteTxns = new WeakSet<object>();
let lastStamp = 0;
let onLocalWrite: (() => void) | null = null;

/** Strictly increasing ms stamp, so two writes in the same ms still order. */
export function nextStamp(): number {
  lastStamp = Math.max(Date.now(), lastStamp + 1);
  return lastStamp;
}

/** Future local stamps will be later than `ms` (a stamp seen from another device). */
export function observeStamp(ms: number): void {
  if (Number.isFinite(ms) && ms > lastStamp && ms < Date.now() + 365 * 86_400_000) lastStamp = ms;
}

/** Writes inside this transaction came from the cloud: keep their stamps, do not re-push. */
export function markRemote(tx: Transaction): void {
  remoteTxns.add(tx);
}

function isRemote(tx: Transaction | undefined): boolean {
  for (let t = tx as (Transaction & { parent?: Transaction }) | undefined; t; t = t.parent) {
    if (remoteTxns.has(t)) return true;
  }
  return false;
}

/** Called after every committed local write to a synced store (debounced by the caller). */
export function setLocalWriteListener(fn: (() => void) | null): void {
  onLocalWrite = fn;
}

function notifyOnCommit(tx: Transaction) {
  if (!onLocalWrite) return;
  tx.on("complete", () => onLocalWrite?.());
}

/**
 * Every app write to a synced store gets `updated_at` (ms epoch) inside the
 * same transaction, so a crash can never leave a change unmarked. Deletes
 * leave a tombstone. Nothing at any write site needs to know about sync.
 */
export function installSyncStamps(db: Dexie): void {
  for (const name of SYNCED_TABLES) {
    const table = db.table(name);

    table.hook("creating", function (_key, obj: Record<string, unknown>, tx) {
      if (isRemote(tx)) return;
      obj.updated_at = nextStamp();
      notifyOnCommit(tx);
    });

    table.hook("updating", function (_mods, _key, _obj, tx) {
      if (isRemote(tx)) return;
      notifyOnCommit(tx);
      return { updated_at: nextStamp() };
    });

    table.hook("deleting", function (key, _obj, tx) {
      if (isRemote(tx)) return;
      const stone: SyncTombstone = {
        key: `${name}:${String(key)}`,
        tbl: name,
        id: String(key),
        updated_at: nextStamp(),
      };
      // The tombstone store is not part of the app's transaction, so it is
      // written once the delete has committed.
      tx.on("complete", () => {
        void db.table("sync_tombstones").put(stone).catch(() => {});
        onLocalWrite?.();
      });
    });
  }
}
