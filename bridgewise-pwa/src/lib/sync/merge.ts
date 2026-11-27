import type { SyncStore } from "@/lib/sync/model";

/**
 * CONFLICT RULES (also in SETUP.md). The server and every phone use this one
 * function, so all copies end up the same.
 *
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

  if (store === "orders") {
    const a = orderStage(current);
    const b = orderStage(incoming);
    if (a !== b) return b > a;
  }

  if (incoming.version !== current.version) return incoming.version > current.version;
  return tie;
}
