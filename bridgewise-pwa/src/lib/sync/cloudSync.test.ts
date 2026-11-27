import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db/dexie";
import {
  applyRemote,
  pullChanges,
  pushChanges,
  syncOnce,
  takeRemote,
  type CursorStore,
  type RemoteRow,
  type SyncRemote,
} from "@/lib/sync/cloudSync";
import type { Order, Sku } from "@/types/bridgewise";

function memCursors(): CursorStore {
  const m = new Map<string, string>();
  return { get: (k) => m.get(k) ?? null, set: (k, v) => void m.set(k, v) };
}

/** In-memory stand-in for public.sync_records, including the SQL guard trigger. */
function fakeServer() {
  const rows = new Map<string, RemoteRow & { server_at: string }>();
  let clock = Date.parse("2026-11-27T00:00:00Z");
  const remote = (userId = "u1"): SyncRemote => ({
    userId,
    async upsert(batch) {
      for (const r of batch) {
        const key = `${r.tbl}:${r.id}`;
        const old = rows.get(key);
        if (old) {
          const oldCommitted = old.tbl === "orders" && old.data?.ledger_committed === true;
          const newCommitted = !r.deleted && r.data?.ledger_committed === true;
          if (oldCommitted && !newCommitted) continue;
          if (r.updated_at <= old.updated_at) continue;
        }
        rows.set(key, { ...structuredClone(r), server_at: new Date(++clock).toISOString() });
      }
    },
    async pullSince(since, limit) {
      return [...rows.values()]
        .filter((r) => !since || r.server_at > since)
        .sort((a, b) => a.server_at.localeCompare(b.server_at))
        .slice(0, limit)
        .map((r) => structuredClone(r));
    },
  });
  return { rows, remote };
}

const sku = (id: string, qty: number): Sku => ({
  sku_id: id,
  display_name: id,
  stock_qty: qty,
  low_stock_threshold: 4,
  unit_cost_price: 1,
  unit_selling_price: 2,
  status_color: "GREEN",
});

const order = (id: string, committed: boolean): Order => ({
  order_id: id,
  customer_name: "Ada",
  items: [],
  delivery_address: "",
  status: committed ? "CONFIRMED_SALE" : "PENDING_INQUIRY",
  ledger_committed: committed,
  capture_method: "manual",
  date_key: "2026-11-27",
  seq: 1,
});

beforeEach(async () => {
  await db.delete();
  await db.open();
});
afterEach(async () => {
  await db.delete();
});

describe("change stamps", () => {
  it("stamps app writes on add, put, update and modify", async () => {
    await db.inventory.add(sku("A_Std", 5));
    const a = (await db.inventory.get("A_Std"))!.updated_at!;
    expect(a).toBeGreaterThan(0);

    await db.inventory.update("A_Std", { stock_qty: 4 });
    const b = (await db.inventory.get("A_Std"))!.updated_at!;
    expect(b).toBeGreaterThan(a);

    await db.inventory.put(sku("A_Std", 3));
    const c = (await db.inventory.get("A_Std"))!.updated_at!;
    expect(c).toBeGreaterThan(b);

    await db.inventory.toCollection().modify({ stock_qty: 2 });
    expect((await db.inventory.get("A_Std"))!.updated_at!).toBeGreaterThan(c);
  });

  it("leaves a tombstone for a local delete", async () => {
    await db.orders.add(order("Ada_2026-11-27_Ord001", false));
    await db.orders.delete("Ada_2026-11-27_Ord001");
    await new Promise((r) => setTimeout(r, 20));
    const stones = await db.sync_tombstones.toArray();
    expect(stones.map((s) => s.key)).toEqual(["orders:Ada_2026-11-27_Ord001"]);
  });

  it("keeps cloud stamps and leaves no tombstone for cloud writes", async () => {
    await applyRemote([
      { tbl: "inventory", id: "A_Std", data: { ...sku("A_Std", 9) }, updated_at: 1234, deleted: false },
    ]);
    expect((await db.inventory.get("A_Std"))!.updated_at).toBe(1234);
    await applyRemote([{ tbl: "inventory", id: "A_Std", data: null, updated_at: 99_999, deleted: true }]);
    await new Promise((r) => setTimeout(r, 20));
    expect(await db.inventory.get("A_Std")).toBeUndefined();
    expect(await db.sync_tombstones.count()).toBe(0);
  });
});

describe("conflict rule", () => {
  const remoteOrder = (committed: boolean, at: number): RemoteRow => ({
    tbl: "orders",
    id: "X",
    data: { ...order("X", committed) },
    updated_at: at,
    deleted: false,
  });

  it("newer write wins", () => {
    expect(takeRemote("inventory", { updated_at: 10 }, { ...remoteOrder(false, 11), tbl: "inventory" })).toBe(true);
    expect(takeRemote("inventory", { updated_at: 10 }, { ...remoteOrder(false, 10), tbl: "inventory" })).toBe(false);
  });

  it("a confirmed sale beats a newer pending copy, and wins over an older local pending", () => {
    expect(takeRemote("orders", { ledger_committed: true, updated_at: 5 }, remoteOrder(false, 50))).toBe(false);
    expect(takeRemote("orders", { ledger_committed: false, updated_at: 50 }, remoteOrder(true, 5))).toBe(true);
    expect(
      takeRemote("orders", { ledger_committed: true, updated_at: 5 }, { ...remoteOrder(false, 50), deleted: true, data: null }),
    ).toBe(false);
  });

  it("ignores rows whose key does not match their data", async () => {
    const n = await applyRemote([
      { tbl: "inventory", id: "A_Std", data: { ...sku("B_Std", 1) }, updated_at: 1, deleted: false },
    ]);
    expect(n).toBe(0);
  });
});

describe("two devices through the cloud", () => {
  it("a confirmed sale on phone A appears on phone B", async () => {
    const server = fakeServer();
    const cursorsA = memCursors();
    const cursorsB = memCursors();

    // Phone A
    await db.inventory.add(sku("A_Std", 5));
    await db.orders.add(order("Ada_2026-11-27_Ord001", true));
    expect(await pushChanges(server.remote(), cursorsA)).toBe(2);

    // Phone B: a fresh database, same account.
    await db.delete();
    await db.open();
    await pullChanges(server.remote(), cursorsB);
    expect((await db.orders.get("Ada_2026-11-27_Ord001"))!.ledger_committed).toBe(true);
    expect((await db.inventory.get("A_Std"))!.stock_qty).toBe(5);

    // Pulled rows are not stamped as new local edits, so B sends nothing new.
    await pushChanges(server.remote(), cursorsB);
    const before = server.rows.get("inventory:A_Std")!.server_at;
    await syncOnce(server.remote(), cursorsB);
    expect(server.rows.get("inventory:A_Std")!.server_at).toBe(before);
  });

  it("only re-sends what changed, and sends deletes", async () => {
    const server = fakeServer();
    const cursors = memCursors();
    await db.orders.add(order("P1", false));
    await db.orders.add(order("P2", false));
    await syncOnce(server.remote(), cursors);
    expect(server.rows.size).toBe(2);

    await db.orders.delete("P1");
    await new Promise((r) => setTimeout(r, 20));
    await syncOnce(server.remote(), cursors);
    expect(server.rows.get("orders:P1")!.deleted).toBe(true);
    expect(await db.sync_tombstones.count()).toBe(0);
    expect(await db.orders.get("P1")).toBeUndefined();
    expect(await db.orders.get("P2")).toBeDefined();
  });

  it("pulls more than one page", async () => {
    const server = fakeServer();
    const rows: RemoteRow[] = Array.from({ length: 1203 }, (_, i) => ({
      tbl: "customers",
      id: `CUST_${i}`,
      data: { customer_id: `CUST_${i}`, name: `C${i}`, saved_addresses: [], preferences: [] },
      updated_at: 1000 + i,
      deleted: false,
    }));
    await server.remote().upsert(rows);
    await pullChanges(server.remote(), memCursors());
    expect(await db.customers.count()).toBe(1203);
  });
});
