import { lineKey } from "@/lib/orders/lines";
import type { OrderLine } from "@/types/bridgewise";
import type { SyncStore } from "@/lib/sync/model";

/**
 * CONFLICT RULES (also in SETUP.md). The server and every phone use this one
 * function, so all copies end up the same.
 *
 * 0. Payments are append-only too and merge by union (by id). An undone payment
 *    (voided_at set) always wins over the same payment not undone.
 * 1. Ledger entries are append-only and merge by union: different ids are all
 *    kept, a ledger entry is never deleted, and an older version never
 *    replaces a newer one.
 * 2. Order status only moves forward:
 *      pending (0) < cancelled / expired (1) < deleted pending (1.5)
 *      < confirmed sale (2) < refunded / returned (3)
 *    A higher stage always wins, whatever the version or clock. So a confirmed
 *    sale is never replaced by a pending or cancelled copy, a return beats a
 *    confirmation, and a deleted pending order cannot come back from another
 *    phone. Same stage: higher version, then the later server write.
 * 3. Products, customers and business details: higher version wins; on equal
 *    versions the later server write wins.
 * 4. Same id from two phones (different `origin`) is a collision, not a
 *    conflict: the server keeps the first and the later phone renumbers its
 *    record (see renumber.ts). Products and customers are never collisions:
 *    their ids are built from the name, so the same id means the same thing.
 *
 * 5. Lines of a pending order: when two phones both changed the same pending
 *    order, the copy that wins keeps its lines and ALSO gets any line the other
 *    copy has that it has never seen (so a line added on one phone is not lost
 *    when another phone saves). A line the vendor took off is remembered in
 *    `removed_line_ids`, so merging never brings it back. If one phone removed a
 *    line while the other changed it, the changed line stays. Only pending
 *    orders merge; a sold order is never changed by this.
 *
 * Known limit: stock counts are whole-record. Two phones selling the same
 * product while both offline can lose one change; the phone flags those
 * products ("Please check these products") instead of hiding it.
 */
export type MergeSide = {
  data: Record<string, unknown> | null;
  version: number;
  deleted: boolean;
};

const STAGE: Record<string, number> = {
  PENDING_INQUIRY: 0,
  CANCELLED: 1,
  EXPIRED: 1,
  CONFIRMED_SALE: 2,
  REFUNDED: 3,
};

export function orderStage(side: MergeSide): number {
  const s = STAGE[String(side.data?.status ?? "")] ?? 0;
  // A tombstone keeps the last data; only unprotected orders can be deleted.
  if (side.deleted) return s >= 2 ? s : 1.5;
  return s;
}

/**
 * Does `incoming` replace `current`? `tie` decides equal versions: on the
 * server the incoming write is the later one (true); on a phone, a remote row
 * replaces a local one only if the local one has no unsent change.
 */
export function incomingWins(
  store: SyncStore,
  current: MergeSide | undefined,
  incoming: MergeSide,
  tie: boolean,
): boolean {
  if (!current) return true;

  if (store === "ledger_entries") {
    if (incoming.deleted) return false;
    if (current.deleted) return true;
  }

  // Payments are append-only like the ledger: never deleted, and an undo (voided_at) always wins over a copy that was not undone.
  if (store === "payments") {
    if (incoming.deleted) return false;
    if (current.deleted) return true;
    const a = !!current.data?.voided_at;
    const b = !!incoming.data?.voided_at;
    if (a !== b) return b;
  }

  if (store === "orders") {
    const a = orderStage(current);
    const b = orderStage(incoming);
    if (a !== b) return b > a;
  }

  if (incoming.version !== current.version) return incoming.version > current.version;
  return tie;
}


type OrderData = Record<string, unknown>;

export function isPendingOrderData(d: OrderData | null | undefined): boolean {
  return !!d && d.status === "PENDING_INQUIRY" && !d.ledger_committed && Array.isArray(d.items);
}

/**
 * `winner` with any line from `loser` it has never seen added on. Returns
 * null when there is nothing to add, so callers can keep the winner as it is.
 */
export function unionPendingLines(winner: OrderData, loser: OrderData): OrderData | null {
  if (!isPendingOrderData(winner) || !isPendingOrderData(loser)) return null;
  const mine = winner.items as OrderLine[];
  const have = new Set(mine.map(lineKey));
  const removed = new Set(((winner.removed_line_ids as string[] | undefined) ?? []).filter((k) => typeof k === "string"));
  const extra = (loser.items as OrderLine[]).filter((l) => !have.has(lineKey(l)) && !removed.has(lineKey(l)));
  if (extra.length === 0) return null;
  const tomb = [...new Set([...removed, ...(((loser.removed_line_ids as string[] | undefined) ?? []))])];
  return { ...winner, items: [...mine, ...extra], ...(tomb.length ? { removed_line_ids: tomb } : {}) };
}
