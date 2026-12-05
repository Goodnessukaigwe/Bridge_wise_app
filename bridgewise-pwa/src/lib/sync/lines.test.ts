import { beforeEach, describe, expect, it } from "vitest";
import { pushChanges } from "@/lib/server/syncService";
import { memoryStore } from "@/lib/server/storeMemory";
import { isPendingOrderData, unionPendingLines } from "@/lib/sync/merge";
import type { PushChange } from "@/lib/sync/model";

const line = (id: string, name: string, qty = 1) => ({ line_id: id, product_id: id, product_name: name, quantity: qty, unit_cost_price: null, unit_selling_price: 100 });
const order = (items: unknown[], extra: Record<string, unknown> = {}) => ({
  order_id: "Ada_2026-12-05_1",
  customer_name: "Ada",
  status: "PENDING_INQUIRY",
  ledger_committed: false,
  items,
  ...extra,
});

describe("merging the lines of a pending order", () => {
  it("adds a line the winner has never seen, and keeps the winner's own lines first", () => {
    const merged = unionPendingLines(order([line("a", "Jollof")]), order([line("a", "Jollof"), line("b", "Chicken")]))!;
    expect((merged.items as { line_id: string }[]).map((l) => l.line_id)).toEqual(["a", "b"]);
  });
  it("never brings back a line that was taken off", () => {
    const winner = order([line("a", "Jollof")], { removed_line_ids: ["b"] });
    const loser = order([line("a", "Jollof"), line("b", "Chicken")]);
    expect(unionPendingLines(winner, loser)).toBeNull();
  });
  it("does nothing when there is nothing new, and never touches a sold order", () => {
    expect(unionPendingLines(order([line("a", "x")]), order([line("a", "x")]))).toBeNull();
    expect(isPendingOrderData(order([], { status: "CONFIRMED_SALE", ledger_committed: true }))).toBe(false);
    expect(unionPendingLines(order([line("a", "x")], { status: "CONFIRMED_SALE", ledger_committed: true }), order([line("b", "y")]))).toBeNull();
  });
  it("an older line with no id is matched by its product and name, so it is not added twice", () => {
    const old = { product_id: "oil", product_name: "Palm oil", quantity: 1, unit_cost_price: null, unit_selling_price: 700 };
    expect(unionPendingLines(order([old]), order([{ ...old, quantity: 3 }]))).toBeNull();
  });
});

describe("two phones editing the same pending order", () => {
  let mem: ReturnType<typeof memoryStore>;
  let user: string;
  beforeEach(async () => {
    mem = memoryStore();
    user = (await mem.store.users.create({ email: "a@example.com", password_hash: "x" })).id;
  });
  const put = (data: Record<string, unknown>, version: number, origin = "devA.x"): PushChange => ({ store: "orders", id: String(data.order_id), data, version, origin });
  const stored = async () => (await mem.store.sync.get(user, "orders", ["Ada_2026-12-05_1"]))[0];

  it("a line added on one phone is not lost when the other phone saves its own change", async () => {
    // Both phones start from the same order (version 1), then each changes it before syncing.
    await pushChanges(mem.store, user, "devA", [put(order([line("a", "Jollof")]), 1)]);
    const phoneA = put(order([line("a", "Jollof"), line("b", "Chicken")]), 2);
    const phoneB = put(order([line("a", "Jollof", 3), line("c", "Zobo")]), 2); // same version: a conflict
    await pushChanges(mem.store, user, "devA", [phoneA]);
    const res = await pushChanges(mem.store, user, "devB", [phoneB]);
    const ids = ((await stored()).data!.items as { line_id: string }[]).map((l) => l.line_id).sort();
    expect(ids).toEqual(["a", "b", "c"]); // nothing lost
    // Phone B is told the merged copy (not left with its own).
    expect(res[0].status === "stale" || res[0].status === "ok").toBe(true);
    const row = (await stored()).version;
    expect(row).toBeGreaterThanOrEqual(2);
  });

  it("a removal made in order is kept: a removed line does not come back", async () => {
    await pushChanges(mem.store, user, "devA", [put(order([line("a", "Jollof"), line("b", "Chicken")]), 1)]);
    // The vendor removes Chicken on the phone, which notes the removal, and syncs.
    await pushChanges(mem.store, user, "devA", [put(order([line("a", "Jollof")], { removed_line_ids: ["b"] }), 2)]);
    const items = ((await stored()).data!.items as { line_id: string }[]).map((l) => l.line_id);
    expect(items).toEqual(["a"]);
  });

  it("the order's status still only moves forward: a sold order is not replaced by a pending copy", async () => {
    await pushChanges(mem.store, user, "devA", [put(order([line("a", "Jollof")], { status: "CONFIRMED_SALE", ledger_committed: true }), 3)]);
    const res = await pushChanges(mem.store, user, "devB", [put(order([line("a", "Jollof"), line("z", "Extra")]), 9)]);
    expect(res[0].status).toBe("stale");
    const row = await stored();
    expect(row.data!.status).toBe("CONFIRMED_SALE");
    expect((row.data!.items as unknown[]).length).toBe(1);
  });
});
