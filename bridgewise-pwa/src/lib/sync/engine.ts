import type { BridgeWiseDB, BusinessProfile } from "@/lib/db/dexie";
import { nextOrderId, nextTxnId } from "@/lib/db/dexie";
import { recalculateDailyPocketStatement } from "@/lib/db/transactions";
import { paymentIdFor } from "@/lib/db/payments";
import { deviceId } from "@/lib/device";
import { incomingWins, unionPendingLines, type MergeSide } from "@/lib/sync/merge";
import {
  LOCAL_TABLE,
  originOf,
  PRIMARY_KEY,
  PUSH_BATCH,
  SYNC_STORES,
  type PullResponse,
  type PushChange,
  type PushResult,
  type ServerRow,
  type SyncMeta,
  type SyncStore,
} from "@/lib/sync/model";
import { markRemote, newOrigin, outboxEntry, OUTBOX, type OutboxEntry } from "@/lib/sync/outbox";
import type { LedgerEntryType, Order } from "@/types/bridgewise";

/**
 * Push the outbox, pull everything newer, merge with the shared rules
 * (merge.ts), renumber order-number collisions, rebuild daily statements and
 * flag stock problems. Business logic is never called from here: cloud rows
 * are written as they are, in transactions marked so they are not sent back.
 */
type CollidingStore = "orders" | "ledger_entries" | "payments";

export interface SyncTransport {
  push(deviceId: string, changes: PushChange[]): Promise<PushResult[]>;
  pull(store: SyncStore, cursor: string | null): Promise<PullResponse>;
}

/** The server said the login is no longer valid. */
export class SignedOutError extends Error {
  constructor() {
    super("signed_out");
    this.name = "SignedOutError";
  }
}

export interface CursorStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

export type SyncContext = {
  db: BridgeWiseDB;
  t: SyncTransport;
  userId: string;
  cursors: CursorStore;
  /** First sync after signing in: merge by union, delete nothing local. */
  initial?: boolean;
  /** Ignore retry back-off (the vendor tapped Sync now). */
  force?: boolean;
  /**
   * Read everything from the start, whatever the caught-up markers say, and
   * apply only what this phone is missing or has an older copy of. Catches a
   * phone whose records were cleared while its markers survived.
   */
  reconcile?: boolean;
  onBusiness?: (b: BusinessProfile) => void;
};

export type SyncSummary = { pushed: number; pulled: number; renumbered: number; stockChecks: number };

type Rec = Record<string, unknown> & { _sync?: SyncMeta };

/** Re-read this much before the last cursor: rows can commit slightly out of time order. */
const PULL_OVERLAP_MS = 10_000;
const MAX_BACKOFF_MS = 10 * 60_000;

const cursorKey = (userId: string, s: SyncStore) => `onrecord_sync_${userId}_${s}`;
const table = (db: BridgeWiseDB, s: SyncStore) => db.table(LOCAL_TABLE[s]);

function b64url(s: string): string {
  const b = typeof btoa === "function" ? btoa(unescape(encodeURIComponent(s))) : Buffer.from(s).toString("base64");
  return b.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// ── Push ───────────────────────────────────────────────────────────────────

async function changeFor(db: BridgeWiseDB, e: OutboxEntry): Promise<PushChange | null> {
  if (e.op === "delete") return { store: e.store, id: e.id, data: null, version: e.version, origin: e.origin };
  const rec = (await table(db, e.store).get(e.id)) as Rec | undefined;
  if (!rec) return null;
  return { store: e.store, id: e.id, data: rec, version: rec._sync?.v ?? 1, origin: rec._sync?.origin ?? e.origin };
}

/** Sends queued changes in batches. Returns ids the server reported as collisions. */
export async function pushOutbox(ctx: SyncContext): Promise<{ pushed: number; collisions: PushChange[] }> {
  const { db } = ctx;
  const collisions: PushChange[] = [];
  let pushed = 0;
  const sentKeys = new Set<string>();

  for (;;) {
    const now = Date.now();
    const due = (await db.sync_outbox.orderBy("seq").toArray()).filter(
      (e) => !sentKeys.has(`${e.key}@${e.seq}`) && (ctx.force || e.next_at <= now),
    );
    if (due.length === 0) break;
    const batch = due.slice(0, PUSH_BATCH);

    const changes: PushChange[] = [];
    const entries: OutboxEntry[] = [];
    for (const e of batch) {
      sentKeys.add(`${e.key}@${e.seq}`);
      const c = await changeFor(db, e);
      if (!c) {
        await db.sync_outbox.delete(e.key);
        continue;
      }
      changes.push(c);
      entries.push(e);
    }
    if (changes.length === 0) continue;

    let results: PushResult[];
    try {
      results = await ctx.t.push(deviceId(), changes);
    } catch (err) {
      // Keep everything queued and back off; nothing is lost.
      await db.transaction("rw", db.sync_outbox, async () => {
        for (const e of entries) {
          const cur = await db.sync_outbox.get(e.key);
          if (!cur) continue;
          const attempts = cur.attempts + 1;
          await db.sync_outbox.update(e.key, {
            attempts,
            next_at: Date.now() + Math.min(MAX_BACKOFF_MS, 5_000 * 2 ** Math.min(attempts, 10)),
          });
        }
      });
      throw err;
    }

    const bySeq = new Map(entries.map((e) => [e.key, e.seq]));
    const stale: { store: SyncStore; row: ServerRow }[] = [];
    for (const r of results) {
      const key = `${r.store}:${r.id}`;
      if (r.status === "collision") {
        const c = changes.find((x) => x.store === r.store && x.id === r.id);
        if (c) collisions.push(c);
        continue;
      }
      if (r.status === "stale") stale.push({ store: r.store, row: r.row });
      // Confirmed by the server: drop the entry unless it changed again meanwhile.
      const cur = await db.sync_outbox.get(key);
      if (cur && cur.seq === bySeq.get(key)) await db.sync_outbox.delete(key);
      pushed++;
    }
    for (const s of SYNC_STORES) {
      const rows = stale.filter((x) => x.store === s).map((x) => x.row);
      if (rows.length) await applyRows(ctx, s, rows, { serverWon: true });
    }
  }
  return { pushed, collisions };
}

// ── Pull and merge ─────────────────────────────────────────────────────────

type ApplyOut = { dates: Set<string>; collided: ServerRow[]; changed: number; business?: BusinessProfile };

function localSide(rec: Rec | undefined, pending: OutboxEntry | undefined): MergeSide | undefined {
  if (rec) return { data: rec, version: rec._sync?.v ?? 0, deleted: false };
  if (pending?.op === "delete") return { data: null, version: pending.version, deleted: true };
  return undefined;
}

/**
 * Writes cloud rows locally where they win. `serverWon` (a push came back
 * stale) means the server already decided: apply it even over a pending edit.
 */
export async function applyRows(
  ctx: SyncContext,
  s: SyncStore,
  rows: ServerRow[],
  opts: { serverWon?: boolean } = {},
): Promise<ApplyOut> {
  const { db } = ctx;
  const out: ApplyOut = { dates: new Set(), collided: [], changed: 0 };
  const t = table(db, s);
  const pk = PRIMARY_KEY[s];
  // Pending orders whose lines were also changed here: saved again after, so the merged copy is sent on.
  const remerge: Rec[] = [];

  await db.transaction("rw", [t, db.sync_outbox, db.stock_checks], async (tx) => {
    markRemote(tx);
    for (const row of rows) {
      const local = (await t.get(row.id)) as Rec | undefined;
      const pending = await db.sync_outbox.get(`${s}:${row.id}`);
      const remote: MergeSide = { data: row.data, version: row.version, deleted: !!row.deleted_at };

      // Two phones made the same order / ledger number: renumber ours first.
      if (
        local &&
        (s === "orders" || s === "ledger_entries" || s === "payments") &&
        local._sync?.origin &&
        originOf(row) &&
        local._sync.origin !== originOf(row)
      ) {
        out.collided.push(row);
        continue;
      }

      const wins = opts.serverWon || incomingWins(s, localSide(local, pending), remote, !pending);
      if (s === "inventory" && pending && local && row.version !== local._sync?.v) {
        // Both phones changed this product's stock before syncing: one change may be lost.
        await db.stock_checks.put({ sku_id: row.id, reason: "conflict", at: Date.now() });
      }
      if (!wins) continue;
      if (remote.deleted) {
        // First sign-in on a phone with its own records: never delete them.
        if (ctx.initial || !local) continue;
        await t.delete(row.id);
      } else {
        const data = { ...row.data!, [pk]: row.id, _sync: { ...(row.data!._sync as SyncMeta), v: row.version } };
        // This phone also changed the pending order's lines: keep any line the cloud copy has never seen.
        if (s === "orders" && pending && local && !opts.serverWon) {
          const merged = unionPendingLines(data as Rec, local as Rec);
          if (merged) remerge.push(merged as Rec);
        }
        await t.put(data);
        if (s === "ledger_entries" && typeof data.date_key === "string") out.dates.add(data.date_key);
        if (s === "business") out.business = data as unknown as BusinessProfile;
      }
      if (pending) await db.sync_outbox.delete(pending.key);
      out.changed++;
    }
  });
  // A normal write (not a cloud one), so the merged order is queued and sent on.
  for (const m of remerge) await (t as unknown as { put(r: Rec): Promise<unknown> }).put(m);
  return out;
}

/** Rows the cloud has that this phone lacks or holds an older copy of. Same-number clashes are kept so they get renumbered. */
async function onlyNewer(ctx: SyncContext, s: SyncStore, rows: ServerRow[]): Promise<ServerRow[]> {
  const t = table(ctx.db, s);
  const keep: ServerRow[] = [];
  for (const row of rows) {
    const local = (await t.get(row.id)) as Rec | undefined;
    const pending = await ctx.db.sync_outbox.get(`${s}:${row.id}`);
    const clash =
      !!local &&
      (s === "orders" || s === "ledger_entries" || s === "payments") &&
      !!local._sync?.origin &&
      !!originOf(row) &&
      local._sync.origin !== originOf(row);
    const remote: MergeSide = { data: row.data, version: row.version, deleted: !!row.deleted_at };
    if (clash || incomingWins(s, localSide(local, pending), remote, false)) keep.push(row);
  }
  return keep;
}

async function pullStore(ctx: SyncContext, s: SyncStore, acc: ApplyOut): Promise<void> {
  const key = cursorKey(ctx.userId, s);
  const saved = ctx.cursors.get(key);
  let cursor: string | null = null;
  if (saved) {
    const c = JSON.parse(saved) as { at: string; id: string };
    cursor = b64url(JSON.stringify({ at: new Date(Date.parse(c.at) - PULL_OVERLAP_MS).toISOString(), id: "" }));
  }
  if (ctx.reconcile) cursor = null;
  let last: { at: string; id: string } | null = null;
  for (;;) {
    const page = await ctx.t.pull(s, cursor);
    const rows = ctx.reconcile ? await onlyNewer(ctx, s, page.rows) : page.rows;
    if (rows.length) {
      const r = await applyRows(ctx, s, rows);
      r.dates.forEach((d) => acc.dates.add(d));
      acc.collided.push(...r.collided.map((row) => ({ ...row, data: { ...row.data, __store: s } })));
      acc.changed += r.changed;
      if (r.business) acc.business = r.business;
    }
    if (page.rows.length) {
      const tail = page.rows[page.rows.length - 1];
      last = { at: tail.updated_at, id: tail.id };
    }
    if (!page.next) break;
    cursor = page.next;
  }
  if (last && (ctx.reconcile || !saved || Date.parse(last.at) >= Date.parse((JSON.parse(saved) as { at: string }).at))) {
    ctx.cursors.set(key, JSON.stringify(last));
  }
}

// ── Collisions: renumber the later one ─────────────────────────────────────

async function freeOrderSeq(db: BridgeWiseDB, order: Order): Promise<{ id: string; seq: number }> {
  const sameDay = await db.orders.where("date_key").equals(order.date_key).toArray();
  let seq = sameDay.reduce((m, o) => Math.max(m, o.seq), 0) + 1;
  for (;;) {
    const id = nextOrderId(order.customer_name, order.date_key, seq);
    if (!(await db.orders.get(id))) return { id, seq };
    seq++;
  }
}

/**
 * Gives our record a new number. Its ledger references follow it. The old id
 * is dropped here without a tombstone: on the server it belongs to the other
 * phone's record, which arrives with the next pull.
 */
export async function renumber(db: BridgeWiseDB, s: CollidingStore, oldId: string): Promise<string | null> {
  const dev = deviceId();
  return db.transaction("rw", [db.orders, db.ledger_entries, db.payments, db.sync_outbox], async (tx) => {
    markRemote(tx);
    if (s === "orders") {
      const order = await db.orders.get(oldId);
      if (!order) return null;
      const { id, seq } = await freeOrderSeq(db, order);
      const meta: SyncMeta = { v: 1, origin: newOrigin(dev), dev };
      await db.orders.add({ ...order, order_id: id, seq, _sync: meta });
      await db.orders.delete(oldId);
      await db.sync_outbox.delete(`orders:${oldId}`);
      await db.sync_outbox.put(outboxEntry("orders", id, "put", meta.origin, meta.v));
      const refs = await db.ledger_entries.where("ref_order_id").equals(oldId).toArray();
      const own = order._sync?.origin?.split(".")[0];
      for (const e of refs) {
        // Only our own entries move; the other phone's entries keep pointing at its order.
        if (e._sync?.origin && own && e._sync.origin.split(".")[0] !== own) continue;
        const v = (e._sync?.v ?? 0) + 1;
        const origin = e._sync?.origin ?? newOrigin(dev);
        await db.ledger_entries.put({ ...e, ref_order_id: id, _sync: { v, origin, dev } });
        await db.sync_outbox.put(outboxEntry("ledger_entries", e.txn_id, "put", origin, v));
      }
      return id;
    }
    if (s === "payments") {
      const pay = await db.payments.get(oldId);
      if (!pay) return null;
      const sameDay = await db.payments.where("paid_at").equals(pay.paid_at).toArray();
      let seq = sameDay.reduce((m, p) => Math.max(m, Number(p.id.split("_").pop()) || 0), 0) + 1;
      let id = paymentIdFor(pay.paid_at, seq);
      while (await db.payments.get(id)) id = paymentIdFor(pay.paid_at, ++seq);
      const meta: SyncMeta = { v: 1, origin: newOrigin(dev), dev };
      await db.payments.add({ ...pay, id, _sync: meta });
      await db.payments.delete(oldId);
      await db.sync_outbox.delete(`payments:${oldId}`);
      await db.sync_outbox.put(outboxEntry("payments", id, "put", meta.origin, meta.v));
      return id;
    }
    const entry = await db.ledger_entries.get(oldId);
    if (!entry) return null;
    const sameDay = await db.ledger_entries.where("date_key").equals(entry.date_key).toArray();
    let seq =
      sameDay
        .filter((e) => e.entry_type === entry.entry_type)
        .reduce((m, e) => Math.max(m, Number(e.txn_id.split("_").pop()) || 0), 0) + 1;
    let id = nextTxnId(entry.date_key, entry.entry_type as LedgerEntryType, seq);
    while (await db.ledger_entries.get(id)) id = nextTxnId(entry.date_key, entry.entry_type as LedgerEntryType, ++seq);
    const meta: SyncMeta = { v: 1, origin: newOrigin(dev), dev };
    await db.ledger_entries.add({ ...entry, txn_id: id, _sync: meta });
    await db.ledger_entries.delete(oldId);
    await db.sync_outbox.delete(`ledger_entries:${oldId}`);
    await db.sync_outbox.put(outboxEntry("ledger_entries", id, "put", meta.origin, meta.v));
    return id;
  });
}

// ── Whole sync ─────────────────────────────────────────────────────────────

async function checkStock(db: BridgeWiseDB): Promise<number> {
  const below = await db.inventory.filter((s) => typeof s.stock_qty === "number" && s.stock_qty < 0).toArray();
  for (const s of below) {
    if (!(await db.stock_checks.get(s.sku_id))) await db.stock_checks.put({ sku_id: s.sku_id, reason: "negative", at: Date.now() });
  }
  return db.stock_checks.count();
}

/**
 * One full sync. Pushes first (so local work is safe), then pulls every store,
 * renumbers collisions and pushes again; at most three rounds.
 */
/**
 * The "caught up" markers live in localStorage but the records live in
 * IndexedDB, and a browser can clear one without the other. A phone with no
 * records at all must read everything again, whatever its markers say.
 * Otherwise the server still holds the records but the phone never asks.
 */
export async function resetCursorsIfEmpty(db: BridgeWiseDB, userId: string, cursors: CursorStore): Promise<boolean> {
  const counts = await Promise.all([db.orders.count(), db.inventory.count(), db.customers.count(), db.ledger_entries.count(), db.payments.count()]);
  if (counts.some((n) => n > 0)) return false;
  let had = false;
  for (const s of SYNC_STORES) {
    const k = cursorKey(userId, s);
    if (cursors.get(k) !== null) had = true;
    cursors.remove(k);
  }
  return had;
}

export async function syncOnce(ctx: SyncContext): Promise<SyncSummary> {
  await resetCursorsIfEmpty(ctx.db, ctx.userId, ctx.cursors);
  const summary: SyncSummary = { pushed: 0, pulled: 0, renumbered: 0, stockChecks: 0 };
  const dates = new Set<string>();
  let business: BusinessProfile | undefined;

  for (let round = 0; round < 3; round++) {
    const { pushed, collisions } = await pushOutbox(ctx);
    summary.pushed += pushed;

    const acc: ApplyOut = { dates, collided: [], changed: 0 };
    for (const s of SYNC_STORES) await pullStore(ctx, s, acc);
    summary.pulled += acc.changed;
    if (acc.business) business = acc.business;

    const toRenumber = new Map<string, CollidingStore>();
    for (const c of collisions) {
      if (c.store === "orders" || c.store === "ledger_entries" || c.store === "payments") toRenumber.set(`${c.store}:${c.id}`, c.store);
    }
    for (const row of acc.collided) {
      const s = row.data?.__store as CollidingStore;
      toRenumber.set(`${s}:${row.id}`, s);
    }
    for (const [key, s] of toRenumber) {
      const oldId = key.slice(s.length + 1);
      const entry = s === "ledger_entries" ? await ctx.db.ledger_entries.get(oldId) : null;
      if (await renumber(ctx.db, s, oldId)) {
        summary.renumbered++;
        if (entry) dates.add(entry.date_key);
      }
    }
    // The other phone's records that were blocked by ours can now come in.
    for (const row of acc.collided) {
      const s = row.data!.__store as CollidingStore;
      const { __store, ...data } = row.data!;
      void __store;
      const r = await applyRows(ctx, s, [{ ...row, data }]);
      r.dates.forEach((d) => dates.add(d));
    }
    if (toRenumber.size === 0) break;
  }

  for (const d of dates) await recalculateDailyPocketStatement(d, ctx.db);
  summary.stockChecks = await checkStock(ctx.db);
  if (business) ctx.onBusiness?.(business);
  return summary;
}

/**
 * On sign-in: queue every record already on this phone (from before accounts,
 * or from a previous account) so it goes into the new account. Changes nothing
 * else; never deletes.
 */
export async function queueEverything(db: BridgeWiseDB, business: Omit<BusinessProfile, "id"> | null): Promise<number> {
  const dev = deviceId();
  if (business && !(await db.business_profile.get("business"))) {
    await db.business_profile.put({ id: "business", ...business });
  }
  let n = 0;
  for (const s of SYNC_STORES) {
    const t = table(db, s);
    await db.transaction("rw", [t, db.sync_outbox], async (tx) => {
      markRemote(tx);
      const rows = (await t.toArray()) as Rec[];
      for (const r of rows) {
        const meta: SyncMeta = r._sync ?? { v: 1, origin: newOrigin(dev), dev };
        if (!r._sync) await t.put({ ...r, _sync: meta });
        const id = String(r[PRIMARY_KEY[s]]);
        if (!(await db.sync_outbox.get(`${s}:${id}`))) {
          await db.sync_outbox.put(outboxEntry(s, id, "put", meta.origin, meta.v));
          n++;
        }
      }
    });
  }
  return n;
}

/** "Remove my records from this phone" after signing out. */
export async function clearLocalData(db: BridgeWiseDB, userId: string | null, cursors: CursorStore): Promise<void> {
  const tables = [
    db.orders,
    db.inventory,
    db.ledger_entries,
    db.payments,
    db.customers,
    db.daily_statements,
    db.business_profile,
    db.stock_checks,
    db.sync_outbox,
    db.sync_queue,
    db.chat_messages,
    db.photo_blobs,
  ];
  await db.transaction("rw", tables, async (tx) => {
    markRemote(tx);
    for (const t of tables) await t.clear();
  });
  if (userId) for (const s of SYNC_STORES) cursors.remove(cursorKey(userId, s));
}

export { OUTBOX };
