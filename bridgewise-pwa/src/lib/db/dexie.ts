import Dexie, { type EntityTable } from "dexie";
import type { ChatMessage } from "@/lib/agent/types";
import { outboxMiddleware, outboxEntry, OUTBOX, type OutboxEntry } from "@/lib/sync/outbox";
import { buildMigrationRows } from "@/lib/payments/migrate";
import type {
  Customer,
  DailyStatement,
  LedgerEntry,
  LedgerEntryType,
  Order,
  Payment,
  Sku,
  SyncQueueRow,
} from "@/types/bridgewise";

export const LOW_STOCK_THRESHOLD = 4;

export type BusinessProfile = {
  id: "business";
  name: string;
  phone: string;
  logo?: string;
  logoW?: number;
  logoH?: number;
  /** Payment accounts (see src/lib/pay/accounts.ts). */
  pay?: unknown;
  /** Shop details for buyers (see src/lib/pay/identity.ts). */
  shop?: unknown;
};

export type StockCheck = {
  sku_id: string;
  /** negative: count below zero. conflict: changed on two phones before they synced. */
  reason: "negative" | "conflict";
  at: number;
};

/** A photo kept on this phone. `upload` and `delete` still have to reach the server. */
export type PhotoBlob = { id: string; blob?: Blob; state: "upload" | "done" | "delete" };

export class BridgeWiseDB extends Dexie {
  orders!: EntityTable<Order, "order_id">;
  inventory!: EntityTable<Sku, "sku_id">;
  ledger_entries!: EntityTable<LedgerEntry, "txn_id">;
  daily_statements!: EntityTable<DailyStatement, "date_key">;
  customers!: EntityTable<Customer, "customer_id">;
  sync_queue!: EntityTable<SyncQueueRow, "id">;
  chat_messages!: EntityTable<ChatMessage, "id">;
  sync_outbox!: EntityTable<OutboxEntry, "key">;
  /** Business details (one row, id "business"), mirrored from localStorage so they sync. */
  business_profile!: EntityTable<BusinessProfile, "id">;
  /** Products to check after sync found a stock problem. Phone-only. */
  stock_checks!: EntityTable<StockCheck, "sku_id">;

  /** Product photos on this phone. Phone-only: the photo list on each product is what syncs. */
  photo_blobs!: EntityTable<PhotoBlob, "id">;

  /** Money received or given back against an order. Append-only: undo marks a row, never removes it. */
  payments!: EntityTable<Payment, "id">;

  constructor(name = "BridgeWise") {
    super(name);
    this.version(1).stores({
      orders: "&order_id, status, date_key, ledger_committed",
      inventory: "&sku_id, status_color",
      ledger_entries: "&txn_id, date_key, entry_type, ref_order_id",
      daily_statements: "&date_key",
      customers: "&customer_id, name",
    });
    this.version(2).stores({
      sync_queue: "&id, kind, created_at",
    });
    // Assistant chat (text, cards, small thumbnails). New store only: every
    // existing store is carried over untouched.
    this.version(3).stores({
      chat_messages: "&id, at",
    });
    // v4 (briefly shipped) indexed an `updated_at` stamp; v5 replaces it
    // with `_sync` metadata on each record and an outbox. Every existing row
    // is kept; the stamps are simply dropped.
    this.version(4).stores({
      orders: "&order_id, status, date_key, ledger_committed, updated_at",
      inventory: "&sku_id, status_color, updated_at",
      ledger_entries: "&txn_id, date_key, entry_type, ref_order_id, updated_at",
      daily_statements: "&date_key, updated_at",
      customers: "&customer_id, name, updated_at",
      sync_tombstones: "&key, updated_at",
    });
    this.version(5)
      .stores({
        orders: "&order_id, status, date_key, ledger_committed",
        inventory: "&sku_id, status_color",
        ledger_entries: "&txn_id, date_key, entry_type, ref_order_id",
        daily_statements: "&date_key",
        customers: "&customer_id, name",
        sync_tombstones: null,
        [OUTBOX]: "&key, seq",
        business_profile: "&id",
        stock_checks: "&sku_id",
      })
      .upgrade(async (tx) => {
        for (const name of ["orders", "inventory", "ledger_entries", "daily_statements", "customers"]) {
          await tx
            .table(name)
            .toCollection()
            .modify((row: Record<string, unknown>) => {
              delete row.updated_at;
            });
        }
      });
    this.version(6).stores({
      photo_blobs: "&id, state",
    });
    // v7: payments. Every sale made before this was paid in full, so each one gets a
    // payment for its full amount (and each return the matching refund). Safe to run twice.
    this.version(7)
      .stores({ payments: "&id, order_id, paid_at" })
      .upgrade(async (tx) => {
        const orders = await tx.table("orders").toArray();
        const ledger = await tx.table("ledger_entries").toArray();
        const haveP = new Set<string>((await tx.table("payments").toCollection().primaryKeys()) as string[]);
        const haveL = new Set<string>(ledger.map((e: LedgerEntry) => e.txn_id));
        const rows = buildMigrationRows(orders, ledger, haveP, haveL);
        if (rows.payments.length) await tx.table("payments").bulkPut(rows.payments);
        if (rows.ledger.length) await tx.table("ledger_entries").bulkPut(rows.ledger);
        // Daily statements are rebuilt from the new rows, with the same numbers as before.
        const days = new Set<string>(rows.ledger.map((l) => l.date_key));
        for (const day of days) {
          const entries = (await tx.table("ledger_entries").where("date_key").equals(day).toArray()) as LedgerEntry[];
          let total_sales = 0;
          let total_expenses = 0;
          let protected_capital = 0;
          let profit = 0;
          for (const e of entries) {
            if (e.entry_type === "SALE") total_sales += e.gross_amount;
            else if (e.entry_type === "RETURN") total_sales -= e.gross_amount;
            else if (e.entry_type === "PAYMENT") {
              protected_capital += e.capital_portion;
              profit += e.net_profit_portion;
            } else total_expenses += e.gross_amount;
          }
          await tx.table("daily_statements").put({ date_key: day, total_sales, total_expenses, protected_capital, net_profit: profit - total_expenses });
        }
        // Queue them, so a phone that signs in later gets them too.
        const queue = tx.table(OUTBOX);
        for (const p of rows.payments) await queue.put(outboxEntry("payments", p.id, "put", "migration", 1));
        for (const l of rows.ledger) await queue.put(outboxEntry("ledger_entries", l.txn_id, "put", "migration", 1));
      });
    this.use(outboxMiddleware);
  }
}

export const db = new BridgeWiseDB();

/** Spaces become `_`; other non-token characters are dropped. */
export function toIdToken(value: string): string {
  return value
    .trim()
    .replace(/\s+/g, "_")
    .replace(/[^A-Za-z0-9_+-]/g, "")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
}

function padSeq(seq: number): string {
  return String(seq).padStart(3, "0");
}

/** `Chioma_2026-11-12_Ord004`. Parser `ORD-…` ids stay payload-only. */
export function nextOrderId(
  customerName: string,
  dateKey: string,
  seq: number,
): string {
  return `${toIdToken(customerName)}_${dateKey}_Ord${padSeq(seq)}`;
}

/** `Black_Shoes_Size42` */
export function skuId(productSlug: string, variant: string): string {
  return `${toIdToken(productSlug)}_${toIdToken(variant)}`;
}

/** Last `_` segment of `[Product_Slug]_[Variant]`. */
export function variantFromSkuId(id: string): string {
  const i = id.lastIndexOf("_");
  return i === -1 ? id : id.slice(i + 1);
}

/** `TXN_2026-11-12_SALE_009` */
export function nextTxnId(
  dateKey: string,
  type: LedgerEntryType,
  seq: number,
): string {
  return `TXN_${dateKey}_${type}_${padSeq(seq)}`;
}

/** `Daily_Summary_YYYY-MM-DD` */
export function statementId(dateKey: string): string {
  return `Daily_Summary_${dateKey}`;
}

/** Local calendar `YYYY-MM-DD` (device timezone). */
export function todayDateKey(now = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** `CUST_Chioma_Nwosu` */
export function customerId(phoneOrName: string): string {
  return `CUST_${toIdToken(phoneOrName)}`;
}

const DEV_SEED_SKUS: Sku[] = [
  {
    sku_id: skuId("Black Shoes", "Size42"),
    display_name: "Black Shoes Size 42",
    stock_qty: 18,
    low_stock_threshold: LOW_STOCK_THRESHOLD,
    unit_cost_price: 8000,
    unit_selling_price: 15000,
    status_color: "GREEN",
  },
  {
    sku_id: skuId("Blue Handbag", "Std"),
    display_name: "Blue Handbag",
    stock_qty: 3,
    low_stock_threshold: LOW_STOCK_THRESHOLD,
    unit_cost_price: 8000,
    unit_selling_price: 15000,
    status_color: "YELLOW",
  },
  {
    sku_id: skuId("Red Velvet Cake", "8in"),
    display_name: "Red Velvet Cake 8in",
    stock_qty: 0,
    low_stock_threshold: LOW_STOCK_THRESHOLD,
    unit_cost_price: 5000,
    unit_selling_price: 10000,
    status_color: "RED",
  },
];

/** Dev-only. Writes inventory SKUs; never orders or ledger. */
export async function ensureDevSeed(): Promise<void> {
  if (process.env.NODE_ENV === "production") return;
  if (process.env.VITEST) return;
  if (typeof indexedDB === "undefined") return;

  const count = await db.inventory.count();
  if (count > 0) return;

  await db.inventory.bulkPut(DEV_SEED_SKUS);
}

if (typeof indexedDB !== "undefined") {
  void ensureDevSeed();
}
