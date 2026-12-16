import { keptQty, lineKey, newLineId, returnableQty, sameProduct } from "@/lib/orders/lines";
import { matchParsedLines } from "@/lib/ai/skuMatch";
import type {
  LedgerEntry,
  CaptureMethod,
  IntentClassification,
  Order,
  OrderLine,
  OrderStatus,
  ParseResult,
  Sku,
  SuggestedConfirmStatus,
} from "@/types/bridgewise";
import {
  preferResolvedAddress,
  preferResolvedName,
  resolveCustomerIdentity,
  walkInName,
} from "@/lib/ai/identity";
import { upsertCustomer } from "@/lib/db/customers";
import { retryOnAbort } from "@/lib/db/retry";
import { nextLedgerSeq, recalculateDailyPocketStatement } from "@/lib/db/ledgerCore";
import { checkRefund, loadOrderPay, PAYMENT_TABLES, recordPaymentInTx, refundInTx, writePaymentLedger } from "@/lib/db/payments";
import { allocateReceived, orderMoney, paidOf, receivedDelta } from "@/lib/payments/model";
export { recalculateDailyPocketStatement };
import {
  effectiveLowStockThreshold,
  isActive,
  isCounted,
  isMenu,
  isMoney,
  lineValue,
  orderAmount,
  orderCost,
  safeQty,
  stockColorFor,
  stockColorForSku,
} from "@/lib/stock/model";
import {
  db,
  nextOrderId,
  nextTxnId,
  todayDateKey,
} from "@/lib/db/dexie";

/**
 * One line when creating or editing an order. Every field is optional.
 * No product id means the line is recorded by name and price only.
 */
export type OrderLineInput = {
  /** Keeps a line's identity when an order is edited, so two phones' edits can be merged. */
  line_id?: string;
  product_id?: string;
  product_name?: string;
  /** The line came from reading a chat and no product matched it. Cleared when a product is picked. */
  unmatched?: boolean;
  quantity?: number | null;
  /** Price typed on the order. `undefined` uses the product's price; `null` is "not set". */
  unit_price?: number | null;
};

export type CreatePendingOrderInput = {
  customer_name?: string;
  items?: OrderLineInput[];
  /** A total typed by the vendor. When set it is the amount of the sale. */
  total_amount?: number | null;
  delivery_address?: string;
  /** Optional phone as typed; used to match or save the customer. */
  customer_phone?: string;
  capture_method?: CaptureMethod;
  date_key?: string;
  created_at?: number;
  intent_classification?: IntentClassification;
  payment_signal_detected?: boolean;
  suggested_status?: SuggestedConfirmStatus;
  raw_text?: string;
};

/** Ghost pending older than this become EXPIRED. No stock or ledger writes. */
export const PENDING_TTL_MS = 72 * 60 * 60 * 1000;

/** Workspace remount plus this interval call `expireStalePendingOrders`. */
export const EXPIRE_CHECK_INTERVAL_MS = 15 * 60 * 1000;

export type CommitAbortReason = "out_of_stock" | "missing_sku" | "empty_items" | "amount_needed";

export type CommitOrderResult =
  | { ok: true; outcome: "committed"; order_id: string }
  | {
      ok: true;
      outcome: "noop";
      reason: "missing_order" | "already_committed" | "not_pending";
    }
  | {
      ok: false;
      outcome: "aborted";
      reason: CommitAbortReason;
      sku_id?: string;
    };

export type CreatePendingDraftInput = {
  raw_text: string;
  capture_method: Extract<CaptureMethod, "clipboard" | "whatsapp_share_sheet">;
  date_key?: string;
};

export type CancelOrderResult =
  | { ok: true; outcome: "cancelled"; order_id: string }
  | {
      ok: true;
      outcome: "noop";
      reason: "missing_order" | "not_pending" | "already_committed";
    }
  /** The refund typed was not a whole number from 0 up to what was paid. */
  | { ok: false; outcome: "aborted"; reason: "bad_refund" };

export type ReturnOrderResult =
  | { ok: true; outcome: "refunded"; order_id: string }
  /** Some lines or units went back; the order is still a sold order. */
  | { ok: true; outcome: "part_returned"; order_id: string }
  | {
      ok: true;
      outcome: "noop";
      reason: "missing_order" | "not_committed" | "already_refunded";
    }
  | {
      ok: false;
      outcome: "aborted";
      reason: "missing_sku" | "bad_quantity" | "bad_refund";
      sku_id?: string;
    };

export class ConfirmAbortedError extends Error {
  readonly reason: CommitAbortReason;
  readonly sku_id?: string;

  constructor(reason: CommitAbortReason, sku_id?: string) {
    super(
      reason === "missing_sku"
        ? "We could not find that product."
        : reason === "amount_needed"
          ? "Add the amount first."
          : reason === "empty_items"
            ? "We could not find a product in this chat yet."
            : "Not enough in stock.",
    );
    this.name = "ConfirmAbortedError";
    this.reason = reason;
    this.sku_id = sku_id;
  }
}

/** Header, then in-text self-ID, then Walk-in / Inquiry #NNN. */
export function customerNameFromRawText(raw: string, seq: number): string {
  return resolveCustomerIdentity(raw, seq).name;
}

export { stockColorFor, effectiveLowStockThreshold, stockColorForSku };

/** Local midnight of `YYYY-MM-DD`, or the stamped `created_at`. */
export function orderCreatedAt(order: Pick<Order, "date_key" | "created_at">): number {
  if (typeof order.created_at === "number" && Number.isFinite(order.created_at)) {
    return order.created_at;
  }
  const [year, month, day] = order.date_key.split("-").map(Number);
  if (!year || !month || !day) return 0;
  return new Date(year, month - 1, day).getTime();
}

/**
 * PENDING_INQUIRY + uncommitted + age > 72h → EXPIRED.
 * Never touches inventory, ledger, or pocket. Skips committed / cancelled.
 */
export async function expireStalePendingOrders(
  now = Date.now(),
): Promise<number> {
  return db.transaction("rw", [db.orders, db.payments], async () => {
    const pending = await db.orders
      .where("status")
      .equals("PENDING_INQUIRY")
      .filter((order) => order.ledger_committed === false)
      .toArray();

    let expired = 0;
    for (const order of pending) {
      if (now - orderCreatedAt(order) <= PENDING_TTL_MS) continue;
      // An order that holds a deposit is never dropped quietly: the money has to be given back or the sale made.
      if (paidOf(await db.payments.where("order_id").equals(order.order_id).toArray()) !== 0) continue;
      await db.orders.update(order.order_id, { status: "EXPIRED" });
      expired += 1;
    }
    return expired;
  });
}

function lastNDateKeys(n: number, now = new Date()): string[] {
  const keys: string[] = [];
  for (let i = 0; i < n; i += 1) {
    keys.push(
      todayDateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)),
    );
  }
  return keys;
}

function confirmedQtyForSku(
  sku_id: string,
  orders: Order[],
  dateKeys: Set<string>,
): number {
  let qty = 0;
  for (const order of orders) {
    if (!dateKeys.has(order.date_key)) continue;
    if (!order.ledger_committed || order.status !== "CONFIRMED_SALE") continue;
    for (const line of order.items) {
      if (line.product_id === sku_id) qty += keptQty(line);
    }
  }
  return qty;
}

/** Confirmed (non-refunded) line qty over the last 7 local date_keys, / 7, rounded up. */
export function sevenDayVelocityFromOrders(
  sku_id: string,
  orders: Order[],
  now = new Date(),
): number {
  const keys = lastNDateKeys(7, now);
  return Math.ceil(confirmedQtyForSku(sku_id, orders, new Set(keys)) / 7);
}

export async function sevenDayVelocity(
  sku_id: string,
  now = new Date(),
): Promise<number> {
  const keys = lastNDateKeys(7, now);
  const orders = await db.orders.where("date_key").anyOf(keys).toArray();
  return sevenDayVelocityFromOrders(sku_id, orders, now);
}

export { createSku, createProduct, updateSku } from "@/lib/db/products";
export type { CreateSkuInput, CreateProductInput, UpdateSkuInput } from "@/lib/db/products";

async function nextOrderSeq(dateKey: string): Promise<number> {
  const rows = await db.orders.where("date_key").equals(dateKey).toArray();
  return rows.reduce((max, row) => Math.max(max, row.seq), 0) + 1;
}

export type CommitExpenseInput = {
  amount: number;
  category?: string;
  note?: string;
  date_key?: string;
};

/**
 * Cash-out that is not inventory. Writes EXPENSE, recalculates the pocket.
 * Never touches SKU qty and never inserts SALE.
 */
export async function commitExpense(
  input: CommitExpenseInput,
): Promise<{ txn_id: string; date_key: string }> {
  // The amount may be left blank (saved as ₦0 and shown as 'Amount not set'); only a bad number is refused.
  if (!Number.isFinite(input.amount) || input.amount < 0) {
    throw new Error("The amount must be 0 or more");
  }
  const dateKey = input.date_key ?? todayDateKey();
  const category = input.category?.trim() ?? "";
  const note = input.note?.trim() ?? "";

  return db.transaction(
    "rw",
    [db.ledger_entries, db.daily_statements],
    async () => {
      const txnSeq = await nextLedgerSeq(dateKey, "EXPENSE");
      const txn_id = nextTxnId(dateKey, "EXPENSE", txnSeq);
      await db.ledger_entries.add({
        txn_id,
        date_key: dateKey,
        entry_type: "EXPENSE",
        gross_amount: input.amount,
        capital_portion: 0,
        net_profit_portion: 0,
        ...(category ? { category } : {}),
        ...(note ? { note } : {}),
      });
      await recalculateDailyPocketStatement(dateKey);
      return { txn_id, date_key: dateKey };
    },
  );
}

export type CommitRestockInput = {
  sku_id: string;
  /** Blank or 0: no stock added (only the money is recorded). */
  qty?: number | null;
  total_cost?: number | null;
  date_key?: string;
  batch_cost?: number;
  batch_qty?: number;
};

/**
 * Supplier delivery for one product or type. Adds qty, records the last cost
 * and a RESTOCK ledger row. A product that was not counted starts counting from
 * the quantity. Menu items never need restocking. Never inserts SALE.
 */
export async function commitRestock(
  input: CommitRestockInput,
): Promise<{ txn_id: string; sku_id: string; qty: number }> {
  const qty = input.qty ?? 0;
  if (!Number.isInteger(qty) || qty < 0) {
    throw new Error("How many came in: use a whole number, 1 or more.");
  }
  const totalCost = input.total_cost ?? 0;
  if (!Number.isFinite(totalCost) || totalCost < 0) {
    throw new Error("Total you paid: use numbers only, 0 or more.");
  }
  const dateKey = input.date_key ?? todayDateKey();

  return retryOnAbort(() => db.transaction(
    "rw",
    [db.inventory, db.ledger_entries, db.daily_statements],
    async () => {
      const sku = await db.inventory.get(input.sku_id);
      if (!sku || !isActive(sku)) {
        throw new Error("We could not find that product");
      }
      if (isMenu(sku)) {
        throw new Error("Menu items are always available, so they do not need new stock.");
      }
      if (qty === 0 && totalCost === 0) {
        return { txn_id: "", sku_id: sku.sku_id, qty: 0 };
      }

      if (qty > 0) {
        const nextQty = isCounted(sku) ? sku.stock_qty + qty : qty;
        const unitCost = totalCost > 0 ? totalCost / qty : null;
        const lastCostValid =
          unitCost !== null && Number.isFinite(unitCost) && unitCost > 0;
        await db.inventory.update(sku.sku_id, {
          stock_qty: nextQty,
          last_restock_qty: qty,
          status_color: stockColorForSku({
            stock_qty: nextQty,
            low_stock_threshold: sku.low_stock_threshold,
            last_restock_qty: qty,
          }),
          ...(lastCostValid ? { unit_cost_price: unitCost } : {}),
          ...(input.batch_cost != null ? { batch_cost: input.batch_cost } : {}),
          ...(input.batch_qty != null ? { batch_qty: input.batch_qty } : {}),
        });
      }

      const txnSeq = await nextLedgerSeq(dateKey, "RESTOCK");
      const txn_id = nextTxnId(dateKey, "RESTOCK", txnSeq);
      await db.ledger_entries.add({
        txn_id,
        date_key: dateKey,
        entry_type: "RESTOCK",
        gross_amount: totalCost,
        capital_portion: 0,
        net_profit_portion: 0,
        ref_sku_id: sku.sku_id,
        created_at: Date.now(),
      });
      await recalculateDailyPocketStatement(dateKey);
      return { txn_id, sku_id: sku.sku_id, qty };
    },
  ));
}

/**
 * Order lines from vendor input. A line with no usable product keeps its name and price only.
 * The same product (and type) at the same price twice becomes one line with the quantities added.
 */
async function buildLines(items: OrderLineInput[]): Promise<OrderLine[]> {
  const lines: OrderLine[] = [];
  for (const item of items) {
    const quantity = item.quantity ?? 1;
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new Error("How many: use a whole number, 1 or more.");
    }
    if (item.unit_price != null && (!Number.isFinite(item.unit_price) || item.unit_price < 0)) {
      throw new Error("Price: use numbers only, 0 or more.");
    }
    const sku = item.product_id ? await db.inventory.get(item.product_id) : undefined;
    let line: OrderLine;
    if (sku) {
      line = {
        line_id: item.line_id ?? newLineId(),
        // A removed product is still named, but no longer linked to stock.
        product_id: isActive(sku) ? sku.sku_id : "",
        product_name: sku.display_name,
        ...(sku.type_label?.trim() ? { type_label: sku.type_label.trim() } : {}),
        quantity,
        unit_cost_price: isMoney(sku.unit_cost_price) ? sku.unit_cost_price : null,
        unit_selling_price:
          item.unit_price !== undefined
            ? item.unit_price
            : isMoney(sku.unit_selling_price)
              ? sku.unit_selling_price
              : null,
      };
    } else {
      line = {
        line_id: item.line_id ?? newLineId(),
        product_id: "",
        product_name: (item.product_name ?? "").trim() || "Item",
        quantity,
        unit_cost_price: null,
        unit_selling_price: item.unit_price ?? null,
        ...(item.unmatched ? { unmatched: true } : {}),
      };
    }
    const same = lines.find((l) => sameProduct(l, line) && l.unit_selling_price === line.unit_selling_price && !!l.unmatched === !!line.unmatched);
    if (same) same.quantity += line.quantity;
    else lines.push(line);
  }
  return lines;
}

function checkTotal(total: number | null | undefined): void {
  if (total != null && (!Number.isFinite(total) || total < 0)) {
    throw new Error("Total: use numbers only, 0 or more.");
  }
}

/**
 * Pending create only. Copies SKU prices onto lines. Never writes inventory or ledger.
 */
export async function createPendingOrder(
  input: CreatePendingOrderInput,
): Promise<Order> {
  checkTotal(input.total_amount);
  const dateKey = input.date_key ?? todayDateKey();
  const lines = await buildLines(input.items ?? []);

  return db.transaction("rw", [db.orders, db.customers], async () => {
    const seq = await nextOrderSeq(dateKey);
    const { customer_name, delivery_address } = resolveOrderIdentity(
      seq,
      input.customer_name ?? "",
      input.delivery_address ?? "",
      input.raw_text,
    );
    const customer = await upsertCustomer({
      name: customer_name,
      address: delivery_address,
      phone: input.customer_phone,
    });
    const order: Order = {
      order_id: nextOrderId(customer_name, dateKey, seq),
      customer_name,
      ...(customer ? { customer_id: customer.customer_id } : {}),
      ...(input.customer_phone?.trim()
        ? { customer_phone: input.customer_phone.trim() }
        : {}),
      items: lines,
      ...(input.total_amount != null ? { total_amount: input.total_amount } : {}),
      delivery_address,
      status: "PENDING_INQUIRY",
      ledger_committed: false,
      capture_method: input.capture_method ?? "manual",
      date_key: dateKey,
      seq,
      created_at: input.created_at ?? Date.now(),
      ...(input.intent_classification
        ? { intent_classification: input.intent_classification }
        : {}),
      ...(input.payment_signal_detected !== undefined
        ? { payment_signal_detected: input.payment_signal_detected }
        : {}),
      ...(input.suggested_status
        ? { suggested_status: input.suggested_status }
        : {}),
      ...(input.raw_text?.trim() ? { raw_text: input.raw_text.trim() } : {}),
    };
    await db.orders.add(order);
    return order;
  });
}

export type LinkOrderInput = {
  /** The server's id for the buyer order. Importing the same one twice does nothing. */
  link_id: string;
  code: string;
  buyer_name: string;
  buyer_phone: string;
  note: string;
  lines: Array<{ product_id: string; name: string; type: string | null; quantity: number; unit_price: number | null }>;
  date_key?: string;
};

/**
 * An order a buyer sent through the shop link. It is only ever a pending
 * inquiry: no stock or money changes until the vendor confirms the sale. One
 * Dexie transaction, and safe to repeat (the server id is stored on the order),
 * so a failed acknowledgement can never make a duplicate.
 */
export async function createLinkOrder(input: LinkOrderInput): Promise<{ created: boolean; order_id: string }> {
  const dateKey = input.date_key ?? todayDateKey();
  return db.transaction("rw", [db.orders, db.customers, db.inventory], async () => {
    const existing = await db.orders.filter((o) => o.link_id === input.link_id).first();
    if (existing) return { created: false, order_id: existing.order_id };

    const lines = await buildLines(
      input.lines.map((l) => ({
        product_id: l.product_id,
        product_name: l.type ? `${l.name} (${l.type})` : l.name,
        quantity: l.quantity,
        // A price the shop did not have stays unset, unless the product has one now.
        ...(l.unit_price !== null ? { unit_price: l.unit_price } : {}),
      })),
    );
    const seq = await nextOrderSeq(dateKey);
    const { customer_name, delivery_address } = resolveOrderIdentity(seq, input.buyer_name, input.note);
    const customer = await upsertCustomer({ name: customer_name, address: delivery_address, phone: input.buyer_phone });
    const order: Order = {
      order_id: nextOrderId(customer_name, dateKey, seq),
      customer_name,
      ...(customer ? { customer_id: customer.customer_id } : {}),
      ...(input.buyer_phone.trim() ? { customer_phone: input.buyer_phone.trim() } : {}),
      items: lines,
      delivery_address,
      status: "PENDING_INQUIRY",
      ledger_committed: false,
      capture_method: "manual",
      date_key: dateKey,
      seq,
      // The 72-hour wait starts when the vendor's phone receives it.
      created_at: Date.now(),
      intent_classification: "HIGH_PURCHASE_INTENT",
      source: "shop_link",
      link_id: input.link_id,
      link_code: input.code,
      link_new: true,
      ...(input.note.trim() ? { buyer_note: input.note.trim() } : {}),
    };
    await db.orders.add(order);
    return { created: true, order_id: order.order_id };
  });
}

/**
 * Clipboard / share-target capture. Writes a pending order and upserts the
 * customer directory when a real name is resolved. Empty items, raw_text,
 * PENDING_INQUIRY, ledger_committed false. Never touches inventory or ledger.
 * navigator.onLine does not block — Dexie is local.
 */
export async function createPendingDraft(
  input: CreatePendingDraftInput,
): Promise<Order> {
  const raw = input.raw_text.trim();
  if (!raw) {
    throw new Error("createPendingDraft requires chat text");
  }
  if (
    input.capture_method !== "clipboard" &&
    input.capture_method !== "whatsapp_share_sheet"
  ) {
    throw new Error(
      "createPendingDraft capture_method must be clipboard or whatsapp_share_sheet",
    );
  }

  const dateKey = input.date_key ?? todayDateKey();

  return db.transaction("rw", [db.orders, db.customers], async () => {
    const seq = await nextOrderSeq(dateKey);
    const identity = resolveCustomerIdentity(raw, seq);
    const customer_name = identity.name;
    const delivery_address = identity.address;
    const customer = await upsertCustomer({
      name: customer_name,
      address: delivery_address,
    });
    const order: Order = {
      order_id: nextOrderId(customer_name, dateKey, seq),
      customer_name,
      ...(customer ? { customer_id: customer.customer_id } : {}),
      items: [],
      delivery_address,
      status: "PENDING_INQUIRY",
      ledger_committed: false,
      capture_method: input.capture_method,
      date_key: dateKey,
      seq,
      created_at: Date.now(),
      raw_text: raw,
      intent_classification: "INQUIRY",
    };
    await db.orders.add(order);
    return order;
  });
}

/**
 * Apply a successful /api/parse payload onto an existing pending draft.
 * Same `order_id`. Never confirms, never writes inventory or ledger.
 */
export async function applyParseToPendingOrder(
  orderId: string,
  parsed: ParseResult,
): Promise<void> {
  if (parsed.kind !== "order") return;
  if (parsed.ledger_committed || parsed.status !== "PENDING_INQUIRY") return;

  await db.transaction(
    "rw",
    [db.orders, db.inventory, db.customers],
    async () => {
      const order = await db.orders.get(orderId);
      if (!order) return;
      if (order.ledger_committed) return;
      if (order.status !== "PENDING_INQUIRY") return;

      const skus = (await db.inventory.toArray()).filter(isActive);
      // Every line the chat asked for is kept: unmatched ones stay visible as 'Not matched'.
      const wanted = matchParsedLines(parsed.items, skus);
      if (wanted.length === 0) return;

      const lines = await buildLines(wanted);

      const { customer_name, delivery_address } = resolveOrderIdentity(
        order.seq,
        parsed.customer_name,
        parsed.delivery_address,
        order.raw_text,
      );

      const customer = await upsertCustomer({
        name: customer_name,
        address: delivery_address,
        phone: order.customer_phone,
      });
      await db.orders.update(order.order_id, {
        customer_name,
        ...(customer ? { customer_id: customer.customer_id } : {}),
        delivery_address,
        items: lines,
        intent_classification: parsed.intent_classification,
        payment_signal_detected: parsed.payment_signal_detected,
        ...(parsed.suggested_status
          ? { suggested_status: parsed.suggested_status }
          : {}),
      });
    },
  );
}

function resolveOrderIdentity(
  seq: number,
  fallbackName: string,
  fallbackAddress: string,
  rawText?: string,
): { customer_name: string; delivery_address: string } {
  const raw = rawText?.trim() ?? "";
  if (!raw) {
    const name = fallbackName.trim() || walkInName(seq);
    return { customer_name: name, delivery_address: fallbackAddress.trim() };
  }
  const resolved = resolveCustomerIdentity(raw, seq);
  return {
    customer_name: preferResolvedName(resolved, fallbackName),
    delivery_address: preferResolvedAddress(resolved, fallbackAddress),
  };
}

/**
 * Confirm Sale. The only path that may deduct stock and book ₦.
 * Idempotent: missing order or ledger_committed → no-op.
 * A counted product that does not have enough aborts the whole Dexie
 * transaction (no partial deduct). The sale needs an amount: a typed total or
 * at least one priced line, so a ₦0 sale is never recorded. Lines with no
 * product, a removed product, a menu item or an uncounted product change no stock.
 */
/**
 * The Confirm Sale rules, run inside a transaction the caller already opened.
 * Everything that sells (the order screen, the assistant, a quick sale) goes
 * through this one body: it deducts counted stock only, aborts rather than let
 * a counted product go below zero, writes the ledger entry with the capital and
 * profit split, and does nothing the second time.
 */
async function confirmInTx(orderId: string, saleDay: string): Promise<CommitOrderResult> {
  const order = await db.orders.get(orderId);
  if (!order) {
    return { ok: true, outcome: "noop", reason: "missing_order" };
  }
  if (order.ledger_committed) {
    return { ok: true, outcome: "noop", reason: "already_committed" };
  }
  if (order.status !== "PENDING_INQUIRY") {
    return { ok: true, outcome: "noop", reason: "not_pending" };
  }
  const gross = orderAmount(order);
  if (gross === null) {
    throw new ConfirmAbortedError("amount_needed");
  }

  const needed = new Map<string, { sku: Sku & { stock_qty: number }; quantity: number }>();
  const takesStock: boolean[] = [];

  for (const line of order.items) {
    const sku = line.product_id ? await db.inventory.get(line.product_id) : undefined;
    if (!sku || !isActive(sku) || !isCounted(sku)) {
      takesStock.push(false);
      continue;
    }
    takesStock.push(true);
    const quantity = safeQty(line.quantity);
    const current = needed.get(sku.sku_id);
    if (current) {
      current.quantity += quantity;
    } else {
      needed.set(sku.sku_id, { sku, quantity });
    }
  }

  for (const { sku, quantity } of needed.values()) {
    if (sku.stock_qty < quantity) {
      throw new ConfirmAbortedError("out_of_stock", sku.sku_id);
    }
  }

  for (const { sku, quantity } of needed.values()) {
    const nextQty = sku.stock_qty - quantity;
    await db.inventory.update(sku.sku_id, {
      stock_qty: nextQty,
      status_color: stockColorForSku({
        ...sku,
        stock_qty: nextQty,
      }),
    });
  }

  const capital = orderCost(order);
  const txnSeq = await nextLedgerSeq(saleDay, "SALE");
  await db.ledger_entries.add({
    txn_id: nextTxnId(saleDay, "SALE", txnSeq),
    date_key: saleDay,
    ref_order_id: order.order_id,
    entry_type: "SALE",
    gross_amount: gross,
    capital_portion: capital,
    net_profit_portion: gross - capital,
    created_at: Date.now(),
  });

  await db.orders.update(order.order_id, {
    status: "CONFIRMED_SALE",
    ledger_committed: true,
    // Remember which lines really took stock, so a return gives back exactly that.
    items: order.items.map((l, i) => ({ ...l, stock_taken: takesStock[i] })),
  });

  // A deposit taken before the sale counts as received from now on, capital first.
  const deposit = paidOf(await db.payments.where("order_id").equals(order.order_id).toArray());
  if (deposit > 0) {
    await writePaymentLedger({
      order_id: order.order_id,
      date_key: saleDay,
      amount: 0,
      moved: allocateReceived(deposit, capital, gross - capital),
      note: "Deposit counted as received",
    });
  }

  await recalculateDailyPocketStatement(saleDay);

  return { ok: true, outcome: "committed", order_id: order.order_id };
}

export async function commitConfirmedOrder(
  orderId: string,
  /** The day the money came in. Defaults to today, not the day the order was started. */
  opts: { date_key?: string } = {},
): Promise<CommitOrderResult> {
  const saleDay = opts.date_key ?? todayDateKey();
  try {
    return await retryOnAbort(() => db.transaction(
      "rw",
      [db.orders, db.inventory, db.ledger_entries, db.daily_statements, db.payments],
      () => confirmInTx(orderId, saleDay),
    ));
  } catch (error) {
    const aborted = asConfirmAborted(error);
    if (aborted) {
      return {
        ok: false,
        outcome: "aborted",
        reason: aborted.reason,
        sku_id: aborted.sku_id,
      };
    }
    throw error;
  }
}

function asConfirmAborted(error: unknown): ConfirmAbortedError | null {
  if (error instanceof ConfirmAbortedError) return error;
  if (
    typeof error === "object" &&
    error !== null &&
    (error as { name?: string }).name === "ConfirmAbortedError"
  ) {
    return error as ConfirmAbortedError;
  }
  return null;
}

/**
 * Pending + uncommitted → CANCELLED. No stock or ledger sale rows. If the order holds
 * a deposit, it is given back: `refund` is how much (0 to what was paid; it defaults
 * to everything paid), written as a negative payment so no money goes unaccounted for.
 */
export async function cancelOrArchiveOrder(
  orderId: string,
  opts: { refund?: number; date_key?: string } = {},
): Promise<CancelOrderResult> {
  const day = opts.date_key ?? todayDateKey();
  return db.transaction("rw", PAYMENT_TABLES(), async (): Promise<CancelOrderResult> => {
    const state = await loadOrderPay(orderId);
    if (!state) {
      return { ok: true, outcome: "noop", reason: "missing_order" };
    }
    const order = state.order;
    if (order.ledger_committed) {
      return { ok: true, outcome: "noop", reason: "already_committed" };
    }
    if (order.status !== "PENDING_INQUIRY") {
      return { ok: true, outcome: "noop", reason: "not_pending" };
    }
    const refund = checkRefund(opts.refund, state.paid);
    if (!refund.ok) return { ok: false, outcome: "aborted", reason: "bad_refund" };
    await db.orders.update(order.order_id, { status: "CANCELLED" });
    if (refund.amount > 0) {
      await refundInTx({ order, paid: state.paid, refund: refund.amount, day, moved: { capital: 0, profit: 0 }, note: "Order cancelled, money given back" });
    }
    return { ok: true, outcome: "cancelled", order_id: order.order_id };
  });
}

type ReturnPlan =
  | { ok: true; take: Map<number, number>; completes: boolean; gross: number; capital: number; earlierCount: number }
  | { ok: false; reason: "bad_quantity" | "already_refunded" };

/** What a return would hand back, without changing anything. */
function planReturn(order: Order, entries: LedgerEntry[], lines?: Array<{ index: number; quantity: number }>): ReturnPlan {
  // What goes back: every line's remaining units, or just the chosen lines and quantities.
  const take = new Map<number, number>();
  if (lines) {
    for (const l of lines) {
      const line = order.items[l.index];
      if (!line || !Number.isInteger(l.quantity) || l.quantity < 1 || l.quantity > returnableQty(line)) {
        return { ok: false, reason: "bad_quantity" };
      }
      take.set(l.index, (take.get(l.index) ?? 0) + l.quantity);
    }
    for (const [i, q] of take) {
      if (q > returnableQty(order.items[i])) return { ok: false, reason: "bad_quantity" };
    }
  } else {
    order.items.forEach((line, i) => {
      const q = returnableQty(line);
      if (q > 0) take.set(i, q);
    });
  }
  // An order with only a typed total (no lines) is returned whole; there is nothing to pick.
  if (take.size === 0 && (order.items.length > 0 || lines)) {
    return { ok: false, reason: "already_refunded" };
  }
  const completes = order.items.every((line, i) => returnableQty(line) - (take.get(i) ?? 0) === 0);

  // Reverse what the sale itself booked (it may have used a typed total), less anything already returned.
  const sale = entries.find((e) => e.entry_type === "SALE");
  const saleGross = sale?.gross_amount ?? orderAmount(order) ?? 0;
  const saleCapital = sale?.capital_portion ?? orderCost(order);
  const earlier = entries.filter((e) => e.entry_type === "RETURN");
  const gross0 = earlier.reduce((n, e) => n + e.gross_amount, 0);
  const capital0 = earlier.reduce((n, e) => n + e.capital_portion, 0);

  let gross: number;
  let capital: number;
  if (completes) {
    gross = Math.max(0, saleGross - gross0);
    capital = Math.max(0, saleCapital - capital0);
  } else {
    // The money for a share of the sale: each line's share of the total, by its value (or by quantity if no line has a price).
    const values = order.items.map((l) => lineValue(l) ?? 0);
    const all = values.reduce((n, v) => n + v, 0);
    let share = 0;
    let cost = 0;
    for (const [i, q] of take) {
      const line = order.items[i];
      const whole = safeQty(line.quantity);
      share += all > 0 ? (values[i] * q) / whole / all : q / order.items.reduce((n, l) => n + safeQty(l.quantity), 0);
      cost += isMoney(line.unit_cost_price) ? line.unit_cost_price * q : 0;
    }
    gross = Math.round(saleGross * share * 100) / 100;
    capital = Math.round(cost * 100) / 100;
  }
  return { ok: true, take, completes, gross, capital, earlierCount: earlier.length };
}

/**
 * What the vendor is asked to refund when taking a return: the money paid that is now
 * more than the sale is worth. A whole return suggests everything paid. Changes nothing.
 */
export async function suggestedReturnRefund(
  orderId: string,
  lines?: Array<{ index: number; quantity: number }>,
): Promise<{ paid: number; refund: number } | null> {
  const state = await loadOrderPay(orderId);
  if (!state || !state.committed) return null;
  const plan = planReturn(state.order, state.ledger, lines);
  if (!plan.ok) return null;
  const left = Math.max(0, (state.money.total ?? 0) - plan.gross);
  return { paid: state.paid, refund: Math.max(0, Math.floor(state.paid - left)) };
}

/**
 * Give back what a sale took and reverse its money. With no `lines` the whole
 * sale is returned (everything not already given back). With `lines` only
 * those lines and quantities go back: a part return. Stock goes back only for
 * lines that took stock, and each return writes its own RETURN ledger row, so
 * the ledger stays append-only. The order stays a sold order (CONFIRMED_SALE)
 * with each line's `returned_qty`, until everything has been given back, and
 * then it becomes REFUNDED. Nothing is returned twice: a line can only go back
 * as many times as it was sold.
 *
 * Money paid for the order is given back as a refund (a negative payment).
 * `refund` is the amount: 0 up to what was paid, defaulting to what is now
 * more than the sale is worth. The pocket gives back only what was received.
 */
export async function processReturn(
  orderId: string,
  /** The day the money goes back (today by default), and which lines to return. Leave `lines` out for all. */
  opts: { date_key?: string; lines?: Array<{ index: number; quantity: number }>; refund?: number } = {},
): Promise<ReturnOrderResult> {
  const returnDay = opts.date_key ?? todayDateKey();
  return db.transaction(
    "rw",
    [db.orders, db.inventory, db.ledger_entries, db.daily_statements, db.payments],
    async (): Promise<ReturnOrderResult> => {
      const state = await loadOrderPay(orderId);
      if (!state) {
        return { ok: true, outcome: "noop", reason: "missing_order" };
      }
      const order = state.order;
      if (order.status === "REFUNDED") {
        return { ok: true, outcome: "noop", reason: "already_refunded" };
      }
      if (!order.ledger_committed || order.status !== "CONFIRMED_SALE") {
        return { ok: true, outcome: "noop", reason: "not_committed" };
      }

      const plan = planReturn(order, state.ledger, opts.lines);
      if (!plan.ok) {
        return plan.reason === "bad_quantity"
          ? { ok: false, outcome: "aborted", reason: "bad_quantity" }
          : { ok: true, outcome: "noop", reason: "already_refunded" };
      }
      const { take, completes, gross, capital } = plan;

      // The refund the vendor chose, checked before anything is written.
      const left = Math.max(0, (state.money.total ?? 0) - gross);
      const defaultRefund = Math.max(0, Math.floor(state.paid - left));
      const refund = checkRefund(opts.refund ?? defaultRefund, state.paid);
      if (!refund.ok) return { ok: false, outcome: "aborted", reason: "bad_refund" };

      const restore = new Map<string, { sku: Sku & { stock_qty: number }; quantity: number }>();
      for (const [i, q] of take) {
        const line = order.items[i];
        // Lines from before this field existed all took stock.
        if (line.stock_taken === false || !line.product_id) continue;
        const sku = await db.inventory.get(line.product_id);
        if (!sku || !isActive(sku) || !isCounted(sku)) continue;
        const current = restore.get(sku.sku_id);
        if (current) current.quantity += q;
        else restore.set(sku.sku_id, { sku, quantity: q });
      }

      for (const { sku, quantity } of restore.values()) {
        const nextQty = sku.stock_qty + quantity;
        await db.inventory.update(sku.sku_id, {
          stock_qty: nextQty,
          status_color: stockColorForSku({
            ...sku,
            stock_qty: nextQty,
          }),
        });
      }

      const txnSeq = await nextLedgerSeq(returnDay, "RETURN");
      const returnRow: LedgerEntry = {
        txn_id: nextTxnId(returnDay, "RETURN", txnSeq),
        date_key: returnDay,
        ref_order_id: order.order_id,
        entry_type: "RETURN",
        gross_amount: gross,
        capital_portion: capital,
        net_profit_portion: gross - capital,
        ...(completes && plan.earlierCount === 0 ? {} : { note: completes ? "Last part returned" : "Part return" }),
        created_at: Date.now(),
      };
      await db.ledger_entries.add(returnRow);

      await db.orders.update(order.order_id, {
        status: completes ? "REFUNDED" : "CONFIRMED_SALE",
        items: order.items.map((l, i) => (take.has(i) ? { ...l, returned_qty: (l.returned_qty ?? 0) + (take.get(i) ?? 0) } : l)),
      });

      // What the pocket gives back: only money that was actually received, capital first.
      const after = orderMoney({ ...order }, [...state.ledger, returnRow]);
      const moved = receivedDelta(
        { paid: state.paid, capital: state.money.capital, profit: state.money.profit },
        { paid: state.paid - refund.amount, capital: after.capital, profit: after.profit },
      );
      await refundInTx({
        order,
        paid: state.paid,
        refund: refund.amount,
        day: returnDay,
        moved,
        note: completes ? "Returned, money given back" : "Part return, money given back",
      });
      await recalculateDailyPocketStatement(returnDay);

      return completes
        ? { ok: true, outcome: "refunded", order_id: order.order_id }
        : { ok: true, outcome: "part_returned", order_id: order.order_id };
    },
  );
}

export type QuickSaleLine =
  | { kind: "product"; product_id: string; quantity: number; /** For this sale only. Leave out to use the product's price. */ unit_price?: number | null }
  | { kind: "other"; amount: number; note?: string };

export type QuickSaleResult =
  | { ok: true; order_id: string; created: boolean; total: number }
  | { ok: false; reason: "empty" | "bad_input" | "amount_needed" | "out_of_stock"; sku_id?: string };

export const QUICK_SALE_NAME = "Walk-in sale";

/**
 * A customer who walks in and pays on the spot. One order is created and then
 * confirmed with the same Confirm Sale rules as every other sale, all in one
 * transaction: if any counted product runs short, nothing at all is saved. No
 * customer record is created. `key` makes a double tap harmless.
 */
export async function recordQuickSale(
  lines: QuickSaleLine[],
  opts: { key?: string; date_key?: string } = {},
): Promise<QuickSaleResult> {
  if (lines.length === 0) return { ok: false, reason: "empty" };
  const dateKey = opts.date_key ?? todayDateKey();
  const input = lines.map((l) => {
    if (l.kind === "other") {
      const ok = Number.isFinite(l.amount) && l.amount > 0 && l.amount <= 1e9;
      return ok ? l : null;
    }
    const ok = Number.isInteger(l.quantity) && l.quantity >= 1 && l.quantity <= 999 && (l.unit_price == null || (Number.isFinite(l.unit_price) && l.unit_price >= 0));
    return ok ? l : null;
  });
  if (input.some((l) => l === null)) return { ok: false, reason: "bad_input" };

  try {
    return await retryOnAbort(() =>
      db.transaction("rw", [db.orders, db.inventory, db.ledger_entries, db.daily_statements, db.payments], async (): Promise<QuickSaleResult> => {
        if (opts.key) {
          const again = await db.orders.filter((o) => o.quick_key === opts.key).first();
          if (again) return { ok: true, order_id: again.order_id, created: false, total: orderAmount(again) ?? 0 };
        }
        const built: OrderLine[] = [];
        for (const l of input as QuickSaleLine[]) {
          if (l.kind === "other") {
            // Not a saved product: no cost, so its profit is treated as unknown like any item with no cost price.
            built.push({
              product_id: "",
              product_name: (l.note ?? "").trim().slice(0, 40) || "Other item",
              quantity: 1,
              unit_cost_price: null,
              unit_selling_price: Math.round(l.amount),
            });
          } else {
            built.push(
              ...(await buildLines([{ product_id: l.product_id, quantity: l.quantity, ...(l.unit_price !== undefined ? { unit_price: l.unit_price } : {}) }])),
            );
          }
        }
        const seq = await nextOrderSeq(dateKey);
        const order: Order = {
          // The usual order id rule, with 'WalkIn' as the customer part.
          order_id: nextOrderId("WalkIn", dateKey, seq),
          customer_name: QUICK_SALE_NAME,
          items: built,
          delivery_address: "",
          status: "PENDING_INQUIRY",
          ledger_committed: false,
          capture_method: "manual",
          date_key: dateKey,
          seq,
          created_at: Date.now(),
          intent_classification: "HIGH_PURCHASE_INTENT",
          source: "quick_sale",
          ...(opts.key ? { quick_key: opts.key } : {}),
        };
        await db.orders.add(order);
        const r = await confirmInTx(order.order_id, dateKey);
        // confirmInTx throws on any refusal, which rolls the whole sale back.
        if (!(r.ok && r.outcome === "committed")) throw new Error("quick_sale_not_committed");
        // The customer pays on the spot: the whole amount is received now, in cash.
        const total = orderAmount(order) ?? 0;
        if (total > 0) {
          const state = await loadOrderPay(order.order_id);
          if (state) {
            await recordPaymentInTx({
              order: state.order,
              paidBefore: state.paid,
              money: state.money,
              committed: state.committed,
              amount: Math.round(total),
              method: "cash",
              paid_at: dateKey,
              source: "manual",
            });
          }
        }
        return { ok: true, order_id: order.order_id, created: true, total: orderAmount(order) ?? 0 };
      }),
    );
  } catch (error) {
    const aborted = asConfirmAborted(error);
    if (aborted) {
      return { ok: false, reason: aborted.reason === "amount_needed" || aborted.reason === "empty_items" ? "amount_needed" : "out_of_stock", sku_id: aborted.sku_id };
    }
    throw error;
  }
}

/**
 * After a quick sale, the vendor may add who bought. Uses the existing customer
 * matching (phone, then name). With nothing typed, nothing is created.
 */
export async function addCustomerToSale(
  orderId: string,
  details: { name?: string; phone?: string },
): Promise<{ ok: boolean; customer_id?: string }> {
  const name = (details.name ?? "").trim().replace(/\s+/g, " ").slice(0, 80);
  const phone = (details.phone ?? "").trim().slice(0, 30);
  if (!name && !phone) return { ok: true };
  return db.transaction("rw", [db.orders, db.customers], async () => {
    const order = await db.orders.get(orderId);
    if (!order || order.source !== "quick_sale") return { ok: false };
    const customer = await upsertCustomer({ name, phone });
    const next: Order = {
      ...order,
      ...(customer ? { customer_id: customer.customer_id, customer_name: customer.name } : name ? { customer_name: name } : {}),
      ...(phone ? { customer_phone: phone } : {}),
    };
    await db.orders.put(next);
    return { ok: true, customer_id: customer?.customer_id };
  });
}

/** Statuses that may never be hard-deleted (they carry committed ledger entries). */
const PROTECTED_STATUSES: ReadonlySet<OrderStatus> = new Set([
  "CONFIRMED_SALE",
  "REFUNDED",
]);

export type DeleteOrdersResult =
  | { ok: true; deleted: number }
  | { ok: false; reason: "protected_rows" };

/**
 * Hard-deletes orders by ID in a single transaction.
 * Refuses the entire batch if any order has a protected status.
 * Does NOT touch ledger_entries or inventory — only call for
 * PENDING_INQUIRY / CANCELLED / EXPIRED rows.
 */
export async function deleteOrders(
  orderIds: string[],
): Promise<DeleteOrdersResult> {
  return db.transaction("rw", [db.orders, db.payments], async () => {
    const rows = await db.orders.bulkGet(orderIds);
    for (const row of rows) {
      if (!row) continue;
      if (PROTECTED_STATUSES.has(row.status)) {
        return { ok: false, reason: "protected_rows" };
      }
      // An order that holds money is not deleted: give the money back first.
      if (paidOf(await db.payments.where("order_id").equals(row.order_id).toArray()) !== 0) {
        return { ok: false, reason: "protected_rows" };
      }
    }
    await db.orders.bulkDelete(orderIds);
    return { ok: true, deleted: orderIds.length };
  });
}

export type UpdatePendingOrderInput = {
  order_id: string;
  customer_name?: string;
  delivery_address?: string;
  customer_phone?: string;
  /** Replaces all lines. Prices come from the Stock Room unless typed. May be empty. */
  items?: OrderLineInput[];
  /** A typed total. `null` clears it. */
  total_amount?: number | null;
  payment_signal_detected?: boolean;
  suggested_status?: SuggestedConfirmStatus | null;
};

export type UpdatePendingOrderResult =
  | { ok: true; outcome: "updated"; before: Order; order: Order }
  | {
      ok: true;
      outcome: "noop";
      reason: "missing_order" | "not_pending" | "already_committed";
    };

/**
 * Edit a pending order only. Never touches inventory, the ledger or status.
 * Committed, cancelled, expired and refunded orders are refused.
 */
export async function updatePendingOrder(
  input: UpdatePendingOrderInput,
): Promise<UpdatePendingOrderResult> {
  return db.transaction(
    "rw",
    [db.orders, db.inventory, db.customers],
    async () => {
      const before = await db.orders.get(input.order_id);
      if (!before) return { ok: true, outcome: "noop", reason: "missing_order" };
      if (before.ledger_committed) {
        return { ok: true, outcome: "noop", reason: "already_committed" };
      }
      if (before.status !== "PENDING_INQUIRY") {
        return { ok: true, outcome: "noop", reason: "not_pending" };
      }

      checkTotal(input.total_amount);
      const items = input.items ? await buildLines(input.items) : before.items;

      const name = input.customer_name?.trim() || before.customer_name;
      const address =
        input.delivery_address !== undefined
          ? input.delivery_address.trim()
          : before.delivery_address;
      const phone = input.customer_phone?.trim() || before.customer_phone;
      const customer = await upsertCustomer({ name, address, phone });

      const order: Order = {
        ...before,
        customer_name: name,
        delivery_address: address,
        items,
        ...(customer ? { customer_id: customer.customer_id } : {}),
        ...(phone ? { customer_phone: phone } : {}),
        ...(input.total_amount !== undefined ? { total_amount: input.total_amount } : {}),
        ...(input.payment_signal_detected !== undefined
          ? { payment_signal_detected: input.payment_signal_detected }
          : {}),
      };
      // Remember which lines were taken off, so merging with another phone's copy cannot bring them back.
      if (input.items) {
        const keep = new Set(items.map(lineKey));
        const gone = before.items.map(lineKey).filter((k) => !keep.has(k));
        if (gone.length > 0) order.removed_line_ids = [...new Set([...(before.removed_line_ids ?? []), ...gone])].slice(-200);
      }
      if (input.suggested_status === null) delete order.suggested_status;
      else if (input.suggested_status) {
        order.suggested_status = input.suggested_status;
      }
      await db.orders.put(order);
      return { ok: true, outcome: "updated", before, order };
    },
  );
}

/**
 * Undo for an edit: puts back an earlier copy of an order, but only while the
 * order is still pending and uncommitted. Never touches stock or the ledger.
 */
export async function restorePendingOrder(snapshot: Order): Promise<boolean> {
  if (snapshot.ledger_committed || snapshot.status !== "PENDING_INQUIRY") {
    return false;
  }
  return db.transaction("rw", db.orders, async () => {
    const current = await db.orders.get(snapshot.order_id);
    if (!current || current.ledger_committed) return false;
    if (current.status !== "PENDING_INQUIRY") return false;
    await db.orders.put(snapshot);
    return true;
  });
}
