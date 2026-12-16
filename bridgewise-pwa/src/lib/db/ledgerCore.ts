import { db, type BridgeWiseDB } from "@/lib/db/dexie";
import type { LedgerEntryType } from "@/types/bridgewise";

/** The next free number for a ledger row of this type on this day. */
export async function nextLedgerSeq(dateKey: string, type: LedgerEntryType): Promise<number> {
  const rows = await db.ledger_entries
    .where("date_key")
    .equals(dateKey)
    .filter((entry) => entry.entry_type === type)
    .toArray();
  let max = 0;
  for (const row of rows) {
    const parts = row.txn_id.split("_");
    const parsed = Number(parts[parts.length - 1]);
    if (Number.isFinite(parsed)) max = Math.max(max, parsed);
  }
  return max + 1;
}

/**
 * Sum the day's ledger rows into the Pocket Statement.
 *
 * - Total sales: SALE rows minus RETURN rows (the value of confirmed sales).
 * - Protected restock capital and safe net profit come from money actually
 *   received: each PAYMENT row carries the capital and profit that payment (or
 *   refund, or undo) moved, capital first. So money that has not been paid yet
 *   is never counted as profit the vendor can spend.
 * - EXPENSE and RESTOCK cash-out are both expenses (goods bought is never a SALE).
 * - `net_profit = profit received - expenses`.
 */
export async function recalculateDailyPocketStatement(
  dateKey: string,
  database: BridgeWiseDB = db,
): Promise<void> {
  const entries = await database.ledger_entries.where("date_key").equals(dateKey).toArray();

  let total_sales = 0;
  let total_expenses = 0;
  let protected_capital = 0;
  let profit_received = 0;

  for (const entry of entries) {
    switch (entry.entry_type) {
      case "SALE":
        total_sales += entry.gross_amount;
        break;
      case "RETURN":
        total_sales -= entry.gross_amount;
        break;
      case "PAYMENT":
        protected_capital += entry.capital_portion;
        profit_received += entry.net_profit_portion;
        break;
      case "EXPENSE":
      case "RESTOCK":
        total_expenses += entry.gross_amount;
        break;
    }
  }

  await database.daily_statements.put({
    date_key: dateKey,
    total_sales,
    total_expenses,
    protected_capital,
    net_profit: profit_received - total_expenses,
  });
}
