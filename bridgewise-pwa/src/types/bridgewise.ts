import type { SyncMeta } from "@/lib/sync/model";

/**
 * BridgeWise domain contract.
 *
 * Parse / paste / share never commit the ledger. Only Confirm Sale sets
 * `ledger_committed` and mutates stock.
 *
 * Deterministic IndexedDB keys (human-readable) — generators in `src/lib/db/dexie.ts`:
 * - orders:            `[Customer]_[YYYY-MM-DD]_[Seq]`  e.g. Chioma_2026-11-12_Ord004
 *                      Parser sample ids like `ORD-20261112-004` are payload-only, not PKs.
 * - inventory:         `[Product_Slug]_[Variant]`       e.g. Black_Shoes_Size42
 * - ledger_entries:    `TXN_[YYYY-MM-DD]_[Type]_[Seq]`
 * - daily_statements:  `Daily_Summary_[YYYY-MM-DD]`
 * - payments:          `PAY_[YYYY-MM-DD]_[Seq]`         e.g. PAY_2026-11-12_001
 * - customers:         `CUST_[Phone_or_NameHash]`       e.g. CUST_Chioma_Nwosu
 */

/** Persisted order states. READY_TO_CONFIRM is never stored. */
export type OrderStatus =
  | "PENDING_INQUIRY"
  | "CONFIRMED_SALE"
  | "CANCELLED"
  | "EXPIRED"
  | "REFUNDED";

/** AI / UI hint when payment or commitment language is detected. */
export type SuggestedConfirmStatus = "READY_TO_CONFIRM";

export type CaptureMethod =
  | "whatsapp_share_sheet"
  | "clipboard"
  | "manual";

export type IntentClassification =
  | "INQUIRY"
  | "HIGH_PURCHASE_INTENT";

export type StockColor = "GREEN" | "YELLOW" | "RED";

export type LedgerEntryType = "SALE" | "EXPENSE" | "RESTOCK" | "RETURN" | "PAYMENT";

/**
 * One line of an order. `product_id` is empty when the line was typed by name
 * only (no matched product). A price or cost of `null` means "not set".
 */
export interface OrderLine {
  product_id: string;
  product_name: string;
  quantity: number;
  unit_cost_price: number | null;
  unit_selling_price: number | null;
  /** Set by Confirm Sale: whether this line took stock. Missing on older sales (they did). */
  stock_taken?: boolean;
  /** A stable id for this line, so two phones editing the same pending order can be merged. Missing on older orders. */
  line_id?: string;
  /** The type of the product (for example 'Black'), when the product has types. For display only. */
  type_label?: string;
  /** True when the line came from reading a chat and no product matched it yet. Cleared when the vendor picks one. */
  unmatched?: boolean;
  /** How many of this line were given back in a part return. Missing means none. */
  returned_qty?: number;
}

export type ProductType = "reseller" | "maker";

/** `counted` products have a stock count. `menu` items are always available. */
export type SkuKind = "counted" | "menu";

/** One product photo. `url` is set once it has been uploaded. */
export type ProductPhoto = { id: string; url?: string };

export interface Sku {
  /** Sync bookkeeping, set by the outbox middleware, never by app code. */
  _sync?: SyncMeta;
  sku_id: string;
  /** Full name shown everywhere, e.g. "Chanel bag (Black)" for a type. */
  display_name: string;
  /** `null` means the stock is not counted (no deductions, no badge, never blocks a sale). */
  stock_qty: number | null;
  low_stock_threshold: number;
  /** `null` means not set. */
  unit_cost_price: number | null;
  unit_selling_price: number | null;
  /** Kept for the index. Only meaningful for counted products (see `healthOf`). */
  status_color: StockColor;
  /** Last restock batch size. Drives the 20% low-stock floor when set. */
  last_restock_qty?: number;
  product_type?: ProductType;
  batch_cost?: number | null;
  batch_qty?: number | null;
  /** Missing means `counted`. */
  kind?: SkuKind;
  /** Links the types of one product. Missing means a single, ungrouped record. */
  group_id?: string;
  /** The product name without the type, e.g. "Chanel bag". Set with `group_id`. */
  product_name?: string;
  /** e.g. "Black". Set with `group_id`. */
  type_label?: string;
  /** Removed by the vendor but kept because past orders or ledger entries use it. */
  archived?: boolean;
  /** The vendor chose not to list this on the shop link. Missing means listed. */
  hide_on_link?: boolean;
  /** Up to three, shared by all types of a product (see src/lib/photos/model.ts). */
  photos?: ProductPhoto[];
  /** When `photos` was last changed. */
  photos_at?: number;
}

export interface LedgerEntry {
  /** Sync bookkeeping, set by the outbox middleware, never by app code. */
  _sync?: SyncMeta;
  txn_id: string;
  date_key: string;
  ref_order_id?: string;
  /** SKU restocked; never set on SALE. */
  ref_sku_id?: string;
  entry_type: LedgerEntryType;
  gross_amount: number;
  capital_portion: number;
  net_profit_portion: number;
  category?: string;
  note?: string;
  /** ms epoch; stamped on new entries, absent on old ones. */
  created_at?: number;
}

export type PaymentMethod = "cash" | "transfer" | "other";
export type PaymentSource = "manual" | "alert_match" | "migration";

/**
 * Money received (or given back) against an order. Append-only: a payment is
 * never edited or deleted. Undo sets `voided_at`. A refund is a negative
 * amount. How much an order has been paid is worked out from these rows (see
 * src/lib/payments/model.ts); it is never stored on the order.
 */
export interface Payment {
  /** Sync bookkeeping, set by the outbox middleware, never by app code. */
  _sync?: SyncMeta;
  id: string;
  order_id: string;
  /** Whole naira. Positive for a payment, negative for a refund. */
  amount: number;
  method: PaymentMethod;
  /** The day the money came in, `YYYY-MM-DD`. */
  paid_at: string;
  note?: string;
  /** ms epoch. */
  created_at: number;
  voided_at: number | null;
  void_reason: string | null;
  source: PaymentSource;
}

export interface DailyStatement {
  /** Sync bookkeeping, set by the outbox middleware, never by app code. */
  _sync?: SyncMeta;
  date_key: string;
  total_sales: number;
  total_expenses: number;
  protected_capital: number;
  net_profit: number;
}

export interface Customer {
  /** Sync bookkeeping, set by the outbox middleware, never by app code. */
  _sync?: SyncMeta;
  customer_id: string;
  name: string;
  saved_addresses: string[];
  preferences: string[];
  /** Optional WhatsApp number, international digits only. Not indexed. */
  phone?: string;
}

export interface Order {
  /** Sync bookkeeping, set by the outbox middleware, never by app code. */
  _sync?: SyncMeta;
  order_id: string;
  customer_name: string;
  items: OrderLine[];
  delivery_address: string;
  status: OrderStatus;
  ledger_committed: boolean;
  capture_method: CaptureMethod;
  date_key: string;
  seq: number;
  /** ms epoch stamped on pending create. Missing rows use date_key local midnight. */
  created_at?: number;
  /** Original WhatsApp / clipboard body. Empty `items` means still unparsed. */
  raw_text?: string;
  intent_classification?: IntentClassification;
  payment_signal_detected?: boolean;
  suggested_status?: SuggestedConfirmStatus;
  /** Link to the customers store. Optional and not indexed. */
  customer_id?: string;
  /** Phone given when the order was created (as typed). Optional, not indexed. */
  customer_phone?: string;
  /** Total the vendor typed. When set it is the amount of the sale. Optional, not indexed. */
  total_amount?: number | null;
  /** Where the order came from. Missing means the vendor entered it. Not indexed. */
  source?: "shop_link" | "quick_sale";
  /** Makes a quick sale safe to repeat: one basket, one sale, even on a double tap. */
  quick_key?: string;
  /** Ids of lines the vendor removed from this pending order. Lets two phones' edits be merged without bringing a removed line back. */
  removed_line_ids?: string[];
  /** A short note kept when the vendor marked this paid from a bank alert. Never the alert itself. */
  paid_note?: string;
  /** The server's id for a buyer order. Makes the import safe to repeat. */
  link_id?: string;
  /** The short order code the buyer was shown, e.g. A7K2. */
  link_code?: string;
  /** True until the vendor opens the order. */
  link_new?: boolean;
  /** What the buyer typed in the note box. */
  buyer_note?: string;
}

/** Later Supabase jobs can reuse `kind`; Phase 14 only enqueues `parse`. */
export type SyncQueueKind = "parse";

export interface SyncQueueRow {
  id: string;
  kind: SyncQueueKind;
  order_id: string;
  raw_text: string;
  capture_method: CaptureMethod;
  created_at: number;
  attempts: number;
}

export type ParseKind = "order" | "expense" | "restock";

export interface ParseExpenseLine {
  amount: number;
  category: string;
}

/**
 * Structured parse payload. Status and ledger flags are literals so this
 * object cannot be typed as a confirmed / committed sale.
 * `kind` is extraction only — expense/restock never become pending SALE rows.
 */
export interface ParseResult {
  kind: ParseKind;
  order_id?: string;
  capture_method: CaptureMethod;
  customer_name: string;
  delivery_address: string;
  items: OrderLine[];
  intent_classification: IntentClassification;
  payment_signal_detected: boolean;
  suggested_status?: SuggestedConfirmStatus;
  status: "PENDING_INQUIRY";
  ledger_committed: false;
  amount?: number;
  category?: string;
  note?: string;
  qty?: number;
  total_cost?: number;
  sku_hint?: string;
  expenses?: ParseExpenseLine[];
}

export type ConfirmableOrder = Order & {
  status: "PENDING_INQUIRY";
  ledger_committed: false;
  suggested_status?: SuggestedConfirmStatus;
};
