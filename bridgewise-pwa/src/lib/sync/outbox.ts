import type { DBCore, DBCoreMutateRequest, DBCoreTable, Middleware } from "dexie";
import { deviceId } from "@/lib/device";
import { LOCAL_TABLE, PRIMARY_KEY, type SyncMeta, type SyncStore } from "@/lib/sync/model";

/**
 * A Dexie middleware that makes every write to a synced store sync, without
 * touching the code that does the write (Confirm Sale, returns, restocks,
 * deletes, the assistant's tools, …).
 *
 * - Every read-write transaction that touches a synced store also opens the
 *   outbox, so the outbox entry is written in the SAME transaction as the
 *   change: if one is saved, both are.
 * - Each written record gets `_sync` = { v: version + 1, origin, dev }.
 * - A delete becomes a tombstone in the outbox, so other phones delete it too.
 *   Ledger entries are append-only: a local delete is never sent.
 * - Writes made while applying cloud changes are marked and pass straight
 *   through, so they are not sent back.
 */
export const OUTBOX = "sync_outbox";

export type OutboxEntry = {
  /** `${store}:${id}`: one entry per record; a newer change replaces it. */
  key: string;
  store: SyncStore;
  id: string;
  op: "put" | "delete";
  /** Ordering and "has it changed since we sent it" check. */
  seq: number;
  origin: string;
  /** Version for a delete (a put reads it from the record when sent). */
  version: number;
  attempts: number;
  /** ms epoch before which this entry is not retried automatically. */
  next_at: number;
};

const STORE_OF_TABLE: Record<string, SyncStore> = Object.fromEntries(
  Object.entries(LOCAL_TABLE).map(([store, table]) => [table, store as SyncStore]),
);

const remoteTxns = new WeakSet<object>();
let lastSeq = 0;
let onChange: (() => void) | null = null;

/** Writes inside this transaction came from the cloud (or are bookkeeping): do not outbox them. */
export function markRemote(tx: { idbtrans: object }): void {
  remoteTxns.add(tx.idbtrans);
}

export function nextSeq(): number {
  lastSeq = Math.max(Date.now(), lastSeq + 1);
  return lastSeq;
}

export function newOrigin(dev = deviceId()): string {
  return `${dev}.${Math.random().toString(36).slice(2, 10)}`;
}

/** Called after a local change is queued; the sync engine debounces a push. */
export function setOutboxListener(fn: (() => void) | null): void {
  onChange = fn;
}

export function outboxEntry(store: SyncStore, id: string, op: "put" | "delete", origin: string, version: number): OutboxEntry {
  return { key: `${store}:${id}`, store, id, op, seq: nextSeq(), origin, version, attempts: 0, next_at: 0 };
}

type Rec = Record<string, unknown> & { _sync?: SyncMeta };

function syncedTable(store: SyncStore, table: DBCoreTable, getOutbox: () => DBCoreTable): DBCoreTable {
  const pk = PRIMARY_KEY[store];
  return {
    ...table,
    async mutate(req: DBCoreMutateRequest) {
      const trans = req.trans as unknown as IDBTransaction;
      if (remoteTxns.has(trans) || trans.mode === "versionchange") return table.mutate(req);
      if (!trans.objectStoreNames?.contains(OUTBOX)) return table.mutate(req);
      const outbox = getOutbox();

      const dev = deviceId();
      if (req.type === "add" || req.type === "put") {
        const keys = req.values.map((v) => (v as Rec)[pk]);
        const prev = (await table.getMany({ trans: req.trans, keys })) as (Rec | undefined)[];
        const values = req.values.map((v, i) => {
          const before = prev[i]?._sync;
          const own = (v as Rec)._sync;
          const meta: SyncMeta = {
            v: Math.max(before?.v ?? 0, own?.v ?? 0) + 1,
            origin: before?.origin ?? own?.origin ?? newOrigin(dev),
            dev,
          };
          return { ...(v as Rec), _sync: meta } as Rec & { _sync: SyncMeta };
        });
        const res = await table.mutate({ ...req, values } as DBCoreMutateRequest);
        await outbox.mutate({
          type: "put",
          trans: req.trans,
          values: values.map((v) => outboxEntry(store, String(v[pk]), "put", v._sync.origin, v._sync.v)),
        });
        notify(trans);
        return res;
      }

      if (req.type === "delete" || req.type === "deleteRange") {
        const keys =
          req.type === "delete"
            ? req.keys
            : (
                await table.query({
                  trans: req.trans,
                  query: { index: table.schema.primaryKey, range: req.range },
                  values: false,
                })
              ).result;
        const prev = (await table.getMany({ trans: req.trans, keys })) as (Rec | undefined)[];
        const res = await table.mutate(req);
        if (store === "ledger_entries") return res;
        const stones = keys
          .map((k, i) => ({ k, before: prev[i] }))
          .filter((x) => x.before)
          .map((x) => outboxEntry(store, String(x.k), "delete", x.before!._sync?.origin ?? newOrigin(dev), (x.before!._sync?.v ?? 0) + 1));
        if (stones.length) {
          await outbox.mutate({ type: "put", trans: req.trans, values: stones });
          notify(trans);
        }
        return res;
      }
      return table.mutate(req);
    },
  };
}

function notify(trans: IDBTransaction) {
  if (!onChange) return;
  trans.addEventListener("complete", () => onChange?.(), { once: true });
}

export const outboxMiddleware: Middleware<DBCore> = {
  stack: "dbcore",
  name: "OnRecordOutbox",
  create(down) {
    return {
      ...down,
      transaction(stores, mode, options) {
        const hasOutbox = down.schema.tables.some((t) => t.name === OUTBOX);
        const touchesSynced = hasOutbox && mode === "readwrite" && stores.some((s) => STORE_OF_TABLE[s]);
        const scope = touchesSynced && !stores.includes(OUTBOX) ? [...stores, OUTBOX] : stores;
        return down.transaction(scope, mode, options);
      },
      table(name) {
        const table = down.table(name);
        const store = STORE_OF_TABLE[name];
        return store ? syncedTable(store, table, () => down.table(OUTBOX)) : table;
      },
    };
  },
};
