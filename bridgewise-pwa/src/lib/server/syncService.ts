import { incomingWins, unionPendingLines, type MergeSide } from "@/lib/sync/merge";
import {
  ID_RE,
  isSyncStore,
  MAX_RECORD_BYTES,
  originOf,
  PRIMARY_KEY,
  PULL_PAGE,
  PUSH_BATCH,
  type PullResponse,
  type PushChange,
  type PushResult,
  type ServerRow,
  type SyncStore,
} from "@/lib/sync/model";
import type { PullCursor, ServerStore, SyncWrite } from "@/lib/server/store";

const ORIGIN_RE = /^[A-Za-z0-9._:-]{1,120}$/;

/** Shape check of an untrusted push body. Returns the changes or null. */
export function validateChanges(raw: unknown): PushChange[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > PUSH_BATCH) return null;
  const out: PushChange[] = [];
  for (const c of raw as Record<string, unknown>[]) {
    if (!c || typeof c !== "object") return null;
    const { store, id, data, version, origin } = c;
    if (!isSyncStore(store) || typeof id !== "string" || !ID_RE.test(id)) return null;
    if (!Number.isSafeInteger(version) || (version as number) < 1 || (version as number) > 1e9) return null;
    if (typeof origin !== "string" || !ORIGIN_RE.test(origin)) return null;
    if (data !== null) {
      if (!data || typeof data !== "object" || Array.isArray(data)) return null;
      if (String((data as Record<string, unknown>)[PRIMARY_KEY[store]]) !== id) return null;
      if (JSON.stringify(data).length > MAX_RECORD_BYTES) return null;
    }
    out.push({ store, id, data: data as Record<string, unknown> | null, version: version as number, origin });
  }
  return out;
}

const side = (r: ServerRow): MergeSide => ({ data: r.data, version: r.version, deleted: !!r.deleted_at });

/**
 * Applies a batch for one user. Idempotent: sending the same batch again
 * changes nothing. The user id comes from the verified token only.
 */
export async function pushChanges(
  store: ServerStore,
  userId: string,
  deviceId: string | null,
  changes: PushChange[],
): Promise<PushResult[]> {
  const results: PushResult[] = [];
  const byStore = new Map<SyncStore, PushChange[]>();
  for (const c of changes) byStore.set(c.store, [...(byStore.get(c.store) ?? []), c]);

  for (const [s, list] of byStore) {
    const existing = new Map((await store.sync.get(userId, s, list.map((c) => c.id))).map((r) => [r.id, r]));
    const writes = new Map<string, SyncWrite>();
    for (const c of list) {
      const cur = writes.get(c.id) ? { ...writes.get(c.id)!, updated_at: "" } : existing.get(c.id);
      const curOrigin = originOf(cur);
      if (cur && (s === "orders" || s === "ledger_entries" || s === "payments") && curOrigin && curOrigin !== c.origin) {
        results.push({ store: s, id: c.id, status: "collision" });
        continue;
      }
      const deleted = c.data === null;
      // A tombstone keeps the last known data, so its stage and origin are still known.
      const data = deleted
        ? (cur?.data ?? { [PRIMARY_KEY[s]]: c.id, _sync: { v: c.version, origin: c.origin, dev: deviceId ?? "" } })
        : c.data;
      const bothPending = s === "orders" && !!cur && !deleted && !cur.deleted_at && !!cur.data && !!data;
      if (!incomingWins(s, cur ? side(cur) : undefined, { data, version: c.version, deleted }, true)) {
        // Two phones changed the same pending order: keep the winner and add any line it has never seen.
        const merged = bothPending ? unionPendingLines(cur!.data as Record<string, unknown>, data as Record<string, unknown>) : null;
        if (merged && cur) {
          const version = Math.max(cur.version, c.version) + 1;
          const row: SyncWrite = {
            id: c.id,
            data: { ...merged, _sync: { ...((cur.data?._sync as object) ?? {}), v: version } },
            version,
            device_id: deviceId,
            deleted_at: null,
          };
          writes.set(c.id, row);
          results.push({ store: s, id: c.id, status: "stale", row: { ...row, updated_at: new Date().toISOString() } as ServerRow });
          continue;
        }
        if (cur && existing.get(c.id)) results.push({ store: s, id: c.id, status: "stale", row: existing.get(c.id)! });
        else results.push({ store: s, id: c.id, status: "ok" });
        continue;
      }
      const union = bothPending ? unionPendingLines(data as Record<string, unknown>, cur!.data as Record<string, unknown>) : null;
      writes.set(c.id, {
        id: c.id,
        data: union ?? data,
        version: c.version,
        device_id: deviceId,
        deleted_at: deleted ? new Date().toISOString() : null,
      });
      results.push({ store: s, id: c.id, status: "ok" });
    }
    await store.sync.put(userId, s, [...writes.values()]);

    const biz = s === "business" ? writes.get("business") : undefined;
    if (biz?.data && typeof biz.data.name === "string") {
      await store.users.update(userId, { business_name: biz.data.name.slice(0, 120) });
    }
  }
  return results;
}

export function encodeCursor(c: PullCursor): string | null {
  return c ? Buffer.from(JSON.stringify(c)).toString("base64url") : null;
}

export function decodeCursor(raw: string | null): PullCursor | "bad" {
  if (!raw) return null;
  try {
    const c = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as { at?: unknown; id?: unknown };
    if (typeof c.at !== "string" || Number.isNaN(Date.parse(c.at)) || typeof c.id !== "string" || (c.id !== "" && !ID_RE.test(c.id))) return "bad";
    return { at: new Date(c.at).toISOString(), id: c.id };
  } catch {
    return "bad";
  }
}

export async function pullChanges(
  store: ServerStore,
  userId: string,
  s: SyncStore,
  after: PullCursor,
  limit = PULL_PAGE,
): Promise<PullResponse> {
  const lim = Math.min(PULL_PAGE, Math.max(1, Math.floor(limit)));
  const rows = await store.sync.since(userId, s, after, lim);
  const last = rows[rows.length - 1];
  return { rows, next: rows.length === lim && last ? encodeCursor({ at: last.updated_at, id: last.id }) : null };
}
