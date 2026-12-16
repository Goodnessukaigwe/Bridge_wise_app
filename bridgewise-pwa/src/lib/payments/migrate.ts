import type { LedgerEntry, Order, Payment } from "@/types/bridgewise";

/**
 * Before payments existed, a sold order meant the customer had paid in full.
 * This gives every such sale one payment for its full amount, dated the day it
 * was sold, and gives every return the matching refund, so each order reads
 * 'Paid' and the Pocket Statement keeps exactly the numbers it had.
 *
 * The ids come from the ledger row they stand for, so running this twice (or
 * on two phones) makes the same rows and never doubles them. Pending orders
 * get nothing.
 */

/** Same on every phone, so the same row from two phones is one row, not a clash. */
export const MIGRATION_SYNC = { v: 1, origin: "migration", dev: "migration" } as const;

export type MigrationRows = { payments: Payment[]; ledger: LedgerEntry[] };

function tail(txnId: string): string {
  // TXN_2026-11-12_SALE_009 -> SALE-009
  const parts = txnId.split("_");
  return `${parts[parts.length - 2] ?? "X"}-${parts[parts.length - 1] ?? "0"}`;
}

export function migrationPaymentId(sale: Pick<LedgerEntry, "txn_id" | "date_key">): string {
  return `PAY_${sale.date_key}_MIG-${tail(sale.txn_id)}`;
}

export function migrationLedgerId(sale: Pick<LedgerEntry, "txn_id" | "date_key">): string {
  return `TXN_${sale.date_key}_PAYMENT_MIG-${tail(sale.txn_id)}`;
}

/** Rows to add. `haveP` and `haveL` are the ids already there; those are left alone. */
export function buildMigrationRows(orders: Order[], ledger: LedgerEntry[], haveP: ReadonlySet<string>, haveL: ReadonlySet<string>): MigrationRows {
  const known = new Set(orders.map((o) => o.order_id));
  const out: MigrationRows = { payments: [], ledger: [] };
  const created = Date.now();
  for (const e of ledger) {
    if ((e.entry_type !== "SALE" && e.entry_type !== "RETURN") || !e.ref_order_id) continue;
    // Only sales and returns of orders this phone knows about were ever paid through the app.
    if (!known.has(e.ref_order_id)) continue;
    const sale = e.entry_type === "SALE";
    const pid = migrationPaymentId(e);
    const lid = migrationLedgerId(e);
    // A sale's money comes in; a return's goes back out and gives back what the return gave back.
    if (!haveP.has(pid)) {
      out.payments.push({
        id: pid,
        order_id: e.ref_order_id,
        amount: sale ? e.gross_amount : -e.gross_amount,
        method: "other",
        paid_at: e.date_key,
        note: sale ? "Paid before payments were tracked" : "Returned before payments were tracked",
        created_at: e.created_at ?? Date.parse(`${e.date_key}T12:00:00`) ?? created,
        voided_at: null,
        void_reason: null,
        source: "migration",
        _sync: { ...MIGRATION_SYNC },
      });
    }
    if (!haveL.has(lid)) {
      out.ledger.push({
        txn_id: lid,
        date_key: e.date_key,
        ref_order_id: e.ref_order_id,
        entry_type: "PAYMENT",
        gross_amount: sale ? e.gross_amount : -e.gross_amount,
        capital_portion: sale ? e.capital_portion : -e.capital_portion,
        net_profit_portion: sale ? e.net_profit_portion : -e.net_profit_portion,
        note: sale ? "Paid before payments were tracked" : "Returned before payments were tracked",
        created_at: e.created_at ?? created,
        _sync: { ...MIGRATION_SYNC },
      });
    }
  }
  return out;
}
