import { retryOnAbort } from "@/lib/db/retry";
import { db, LOW_STOCK_THRESHOLD, skuId, toIdToken, variantFromSkuId } from "@/lib/db/dexie";
import {
  fullName,
  groupKey,
  isActive,
  isMenu,
  productNameOf,
  skuKind,
  stockColorForSku,
  typeLabelOf,
} from "@/lib/stock/model";
import type { ProductType, Sku, SkuKind } from "@/types/bridgewise";

/**
 * Product management. Every field is optional: blanks are stored as "not set"
 * and the maths stays honest (see `src/lib/stock/model.ts`).
 *
 * Stock counts are only ever set here at creation, or once when a product that
 * was not counted starts counting. After that they move only through
 * Confirm Sale, returns and restocks.
 */

/** Active (not removed) records. Removed products are kept only for old records. */
export async function listActiveSkus(): Promise<Sku[]> {
  return db.inventory.filter(isActive).toArray();
}

// ── Validation: format only, never "required" ───────────────────────────────

function checkMoney(v: number | null | undefined, label: string): void {
  if (v === null || v === undefined) return;
  if (!Number.isFinite(v) || v < 0) throw new Error(`${label}: use numbers only, 0 or more.`);
}

function checkWhole(v: number | null | undefined, label: string): void {
  if (v === null || v === undefined) return;
  if (!Number.isInteger(v) || v < 0) throw new Error(`${label}: use a whole number, 0 or more.`);
}

const NAMELESS = "Unnamed product";

export function newGroupId(name: string): string {
  const token = toIdToken(name).slice(0, 40) || "Product";
  return `G_${token}_${Math.random().toString(36).slice(2, 7)}`;
}

/** A sku_id that is not used yet (removed products keep their ids). */
async function uniqueSkuId(base: string, taken: Set<string> = new Set()): Promise<string> {
  const root = base.replace(/^_+/, "") || "Product";
  let id = root;
  let n = 1;
  while (taken.has(id) || (await db.inventory.get(id))) {
    n += 1;
    id = `${root}_${n}`;
  }
  taken.add(id);
  return id;
}

type RecordParts = {
  id: string;
  display: string;
  kind: SkuKind;
  qty: number | null;
  cost: number | null;
  price: number | null;
  threshold: number;
  group?: { id: string; name: string; label: string };
  product_type?: ProductType;
  batch_cost?: number | null;
  batch_qty?: number | null;
};

function makeRecord(p: RecordParts): Sku {
  const menu = p.kind === "menu";
  const qty = menu ? null : p.qty;
  return {
    sku_id: p.id,
    display_name: p.display,
    stock_qty: qty,
    low_stock_threshold: p.threshold,
    unit_cost_price: p.cost,
    unit_selling_price: p.price,
    status_color: stockColorForSku({ stock_qty: qty, low_stock_threshold: p.threshold }),
    ...(menu ? { kind: "menu" as const } : {}),
    ...(p.group ? { group_id: p.group.id, product_name: p.group.name, type_label: p.group.label } : {}),
    ...(p.product_type ? { product_type: p.product_type } : {}),
    ...(p.batch_cost != null ? { batch_cost: p.batch_cost } : {}),
    ...(p.batch_qty != null ? { batch_qty: p.batch_qty } : {}),
  };
}

// ── Create ───────────────────────────────────────────────────────────────────

export type ProductTypeInput = {
  label?: string;
  qty?: number | null;
  cost?: number | null;
  price?: number | null;
};

export type CreateProductInput = {
  name?: string;
  kind?: SkuKind;
  cost?: number | null;
  price?: number | null;
  /** Blank: stock is not counted. */
  qty?: number | null;
  threshold?: number | null;
  /** Optional types, e.g. colours or sizes. Each is its own stock record. */
  types?: ProductTypeInput[];
  product_type?: ProductType;
  batch_cost?: number | null;
  batch_qty?: number | null;
};

/**
 * Creates one product: a single record, or one record per type linked by a
 * hidden group id. Returns the new records.
 */
export async function createProduct(input: CreateProductInput): Promise<Sku[]> {
  const name = (input.name ?? "").trim() || NAMELESS;
  const kind: SkuKind = input.kind === "menu" ? "menu" : "counted";
  checkMoney(input.cost, "What it cost you");
  checkMoney(input.price, "Your selling price");
  checkWhole(input.qty, "How many you have");
  checkWhole(input.threshold, "Warn me when stock gets to");
  const threshold = input.threshold ?? LOW_STOCK_THRESHOLD;
  const types = (input.types ?? []).filter(
    (t) => (t.label ?? "").trim() || t.qty != null || t.cost != null || t.price != null,
  );
  for (const t of types) {
    checkMoney(t.cost, "Cost");
    checkMoney(t.price, "Price");
    checkWhole(t.qty, "How many");
  }

  return retryOnAbort(() => db.transaction("rw", db.inventory, async () => {
    const taken = new Set<string>();
    if (types.length === 0) {
      const id = await uniqueSkuId(skuId(name, "Std"), taken);
      const rec = makeRecord({
        id,
        display: name,
        kind,
        qty: input.qty ?? null,
        cost: input.cost ?? null,
        price: input.price ?? null,
        threshold,
        product_type: input.product_type,
        batch_cost: input.batch_cost,
        batch_qty: input.batch_qty,
      });
      await db.inventory.add(rec);
      return [rec];
    }
    const group = newGroupId(name);
    const labels = new Set<string>();
    const out: Sku[] = [];
    for (let i = 0; i < types.length; i += 1) {
      const t = types[i];
      let label = (t.label ?? "").trim() || `Type ${i + 1}`;
      while (labels.has(label.toLowerCase())) label = `${label} 2`;
      labels.add(label.toLowerCase());
      const id = await uniqueSkuId(skuId(name, label), taken);
      const rec = makeRecord({
        id,
        display: fullName(name, label),
        kind,
        qty: t.qty !== undefined ? t.qty : (input.qty ?? null),
        cost: t.cost !== undefined ? t.cost : (input.cost ?? null),
        price: t.price !== undefined ? t.price : (input.price ?? null),
        threshold,
        group: { id: group, name, label },
        product_type: input.product_type,
        batch_cost: input.batch_cost,
        batch_qty: input.batch_qty,
      });
      await db.inventory.add(rec);
      out.push(rec);
    }
    return out;
  }));
}

/** Older single-record API (the assistant and older tests). Every field is optional. */
export type CreateSkuInput = {
  name?: string;
  variant?: string;
  unit_cost_price?: number | null;
  unit_selling_price?: number | null;
  low_stock_threshold?: number | null;
  initial_qty?: number | null;
  kind?: SkuKind;
  product_type?: ProductType;
  batch_cost?: number | null;
  batch_qty?: number | null;
};

export async function createSku(input: CreateSkuInput): Promise<Sku> {
  const name = (input.name ?? "").trim() || NAMELESS;
  const variant = (input.variant ?? "").trim();
  checkMoney(input.unit_cost_price, "What it cost you");
  checkMoney(input.unit_selling_price, "Your selling price");
  checkWhole(input.initial_qty, "How many you have");
  checkWhole(input.low_stock_threshold, "Warn me when stock gets to");
  const kind: SkuKind = input.kind === "menu" ? "menu" : "counted";
  return db.transaction("rw", db.inventory, async () => {
    const id = await uniqueSkuId(skuId(name, variant || "Std"));
    const rec = makeRecord({
      id,
      display: name,
      kind,
      qty: input.initial_qty ?? null,
      cost: input.unit_cost_price ?? null,
      price: input.unit_selling_price ?? null,
      threshold: input.low_stock_threshold ?? LOW_STOCK_THRESHOLD,
      product_type: input.product_type,
      batch_cost: input.batch_cost,
      batch_qty: input.batch_qty,
    });
    await db.inventory.add(rec);
    return rec;
  });
}

// ── Edit ─────────────────────────────────────────────────────────────────────

export type UpdateSkuInput = {
  sku_id: string;
  /** Product name. For a product with types this renames every type's full name. */
  name?: string;
  /** Rename just this type. */
  type_label?: string;
  /** `undefined` keeps the value, `null` clears it to "not set". */
  unit_cost_price?: number | null;
  unit_selling_price?: number | null;
  low_stock_threshold?: number | null;
  /** Only used while the product is not counted: starts counting from this number. */
  start_count?: number | null;
  product_type?: ProductType | null;
  batch_cost?: number | null;
  batch_qty?: number | null;
};

/**
 * Edit catalog fields. Never changes a counted product's stock (that would
 * bypass the engine). A product that is not counted can start counting.
 */
export async function updateSku(input: UpdateSkuInput): Promise<Sku> {
  checkMoney(input.unit_cost_price, "What it cost you");
  checkMoney(input.unit_selling_price, "Your selling price");
  checkWhole(input.low_stock_threshold, "Warn me when stock gets to");
  checkWhole(input.start_count, "How many you have");

  return db.transaction("rw", db.inventory, async () => {
    const existing = await db.inventory.get(input.sku_id);
    if (!existing) throw new Error("We could not find that product");

    const threshold =
      input.low_stock_threshold === undefined
        ? existing.low_stock_threshold
        : (input.low_stock_threshold ?? LOW_STOCK_THRESHOLD);

    let stock = existing.stock_qty;
    if (!isMenu(existing) && (stock === null || stock === undefined) && typeof input.start_count === "number") {
      stock = input.start_count;
    }
    if (isMenu(existing)) stock = null;

    const label = input.type_label !== undefined ? input.type_label.trim() : typeLabelOf(existing);
    const next: Sku = {
      ...existing,
      stock_qty: stock ?? null,
      low_stock_threshold: threshold,
      unit_cost_price: input.unit_cost_price === undefined ? existing.unit_cost_price : input.unit_cost_price,
      unit_selling_price:
        input.unit_selling_price === undefined ? existing.unit_selling_price : input.unit_selling_price,
    };
    if (input.product_type !== undefined) {
      if (input.product_type) next.product_type = input.product_type;
      else delete next.product_type;
    }
    if (input.batch_cost !== undefined) next.batch_cost = input.batch_cost;
    if (input.batch_qty !== undefined) next.batch_qty = input.batch_qty;
    next.status_color = stockColorForSku({
      stock_qty: next.stock_qty,
      low_stock_threshold: threshold,
      last_restock_qty: existing.last_restock_qty,
    });

    const newName = input.name !== undefined ? input.name.trim() || NAMELESS : undefined;
    if (existing.group_id) {
      if (input.type_label !== undefined) next.type_label = label;
      if (newName !== undefined) {
        const siblings = await db.inventory.filter((s) => s.group_id === existing.group_id).toArray();
        for (const s of siblings) {
          if (s.sku_id === existing.sku_id) continue;
          await db.inventory.put({ ...s, product_name: newName, display_name: fullName(newName, typeLabelOf(s)) });
        }
        next.product_name = newName;
      }
      next.display_name = fullName(next.product_name ?? productNameOf(next), next.type_label ?? "");
    } else if (newName !== undefined) {
      next.display_name = newName;
    }
    await db.inventory.put(next);
    return next;
  });
}

// ── Types: add, group, move ──────────────────────────────────────────────────

const PLACEHOLDER_TYPES = new Set(["", "none", "std", "default", "standard"]);

/** A sensible type name for a record that was a product on its own. */
export function ungroupedLabel(sku: Sku): string {
  const raw = variantFromSkuId(sku.sku_id).replace(/_/g, " ").trim();
  return PLACEHOLDER_TYPES.has(raw.toLowerCase()) ? "Standard" : raw;
}

/** Turns a single record into the first type of a new product group. */
async function makeGrouped(sku: Sku): Promise<Sku> {
  if (sku.group_id) return sku;
  const name = productNameOf(sku);
  const label = ungroupedLabel(sku);
  const next: Sku = {
    ...sku,
    group_id: newGroupId(name),
    product_name: name,
    type_label: label,
    display_name: fullName(name, label),
  };
  await db.inventory.put(next);
  return next;
}

async function activeInGroup(key: string): Promise<Sku[]> {
  return db.inventory.filter((s) => isActive(s) && groupKey(s) === key).toArray();
}

function uniqueLabel(label: string, taken: string[]): string {
  const used = new Set(taken.map((t) => t.toLowerCase()));
  let l = label;
  while (used.has(l.toLowerCase())) l = `${l} 2`;
  return l;
}

/** Add a type to a product. A single record becomes the product's first type. */
export async function addType(key: string, input: ProductTypeInput): Promise<Sku> {
  checkMoney(input.cost, "Cost");
  checkMoney(input.price, "Price");
  checkWhole(input.qty, "How many");
  return db.transaction("rw", db.inventory, async () => {
    const members = await activeInGroup(key);
    if (members.length === 0) throw new Error("We could not find that product");
    const first = await makeGrouped(members[0]);
    const all = members.map((m) => (m.sku_id === first.sku_id ? first : m));
    const name = productNameOf(first);
    const label = uniqueLabel(
      (input.label ?? "").trim() || `Type ${all.length + 1}`,
      all.map((m) => typeLabelOf(m)),
    );
    const id = await uniqueSkuId(skuId(name, label));
    const rec = makeRecord({
      id,
      display: fullName(name, label),
      kind: skuKind(first),
      qty: input.qty ?? null,
      cost: input.cost ?? null,
      price: input.price ?? null,
      threshold: first.low_stock_threshold,
      group: { id: first.group_id!, name, label },
      product_type: first.product_type,
    });
    await db.inventory.add(rec);
    return rec;
  });
}

export type MoveTarget = { key: string };

/**
 * Group an existing product under another product, as one of its types.
 * The record keeps its id, so old orders, receipts and history stay linked.
 */
export async function moveIntoProduct(
  skuIdToMove: string,
  target: MoveTarget,
  label?: string,
): Promise<Sku> {
  return db.transaction("rw", db.inventory, async () => {
    const source = await db.inventory.get(skuIdToMove);
    if (!source || !isActive(source)) throw new Error("We could not find that product");
    if (groupKey(source) === target.key) throw new Error("That is already part of this product");
    const members = await activeInGroup(target.key);
    if (members.length === 0) throw new Error("We could not find the product to move it into");
    const first = await makeGrouped(members[0]);
    const all = members.map((m) => (m.sku_id === first.sku_id ? first : m));
    if (skuKind(source) !== skuKind(first)) {
      throw new Error("A menu item and a counted product cannot share one product");
    }
    const name = productNameOf(first);
    const typeName = uniqueLabel(
      (label ?? "").trim() || typeLabelOf(source) || ungroupedLabel(source),
      all.map((m) => typeLabelOf(m)),
    );
    const moved: Sku = {
      ...source,
      group_id: first.group_id,
      product_name: name,
      type_label: typeName,
      display_name: fullName(name, typeName),
    };
    await db.inventory.put(moved);
    return moved;
  });
}

// ── Remove (hard delete, or keep for history) ────────────────────────────────

export type RemoveResult = { removed: number; kept: number };

/**
 * Remove records. A record that never appeared in any order or ledger entry is
 * deleted for good (a deletion that syncs as a tombstone). One that did is
 * kept but hidden, so old orders, receipts, customer history and the Pocket
 * Statement stay correct.
 */
export async function removeSkus(ids: string[]): Promise<RemoveResult> {
  if (ids.length === 0) return { removed: 0, kept: 0 };
  return db.transaction("rw", [db.inventory, db.orders, db.ledger_entries], async () => {
    const used = new Set<string>();
    await db.orders.each((o) => {
      for (const l of o.items) if (l.product_id) used.add(l.product_id);
    });
    await db.ledger_entries.each((e) => {
      if (e.ref_sku_id) used.add(e.ref_sku_id);
    });
    let removed = 0;
    let kept = 0;
    for (const id of ids) {
      const rec = await db.inventory.get(id);
      if (!rec) continue;
      if (used.has(id)) {
        if (!rec.archived) await db.inventory.put({ ...rec, archived: true });
        kept += 1;
      } else {
        await db.inventory.delete(id);
        removed += 1;
      }
    }
    return { removed, kept };
  });
}

/** Remove a whole product, with all of its types. */
export async function removeProduct(key: string): Promise<RemoveResult> {
  const members = await activeInGroup(key);
  return removeSkus(members.map((m) => m.sku_id));
}

/** Remove one type only. */
export async function removeType(id: string): Promise<RemoveResult> {
  return removeSkus([id]);
}

/** Show or hide products on the shop link. Takes every record of each product (all its types). */
export async function setHiddenOnLink(keys: string[], hidden: boolean): Promise<void> {
  await db.transaction("rw", db.inventory, async () => {
    const wanted = new Set(keys);
    const rows = await db.inventory.filter((s) => isActive(s) && wanted.has(groupKey(s))).toArray();
    for (const r of rows) {
      if (!!r.hide_on_link === hidden) continue;
      const next = { ...r };
      if (hidden) next.hide_on_link = true;
      else delete next.hide_on_link;
      await db.inventory.put(next);
    }
  });
}
