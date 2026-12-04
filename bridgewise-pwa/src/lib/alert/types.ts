/** What we keep from a bank alert. Never the alert text itself. */
export type AlertDirection = "credit" | "debit" | "unknown";

export type AlertFields = {
  direction: AlertDirection;
  /** Naira, or null when no amount could be found. */
  amount: number | null;
  /** Who sent the money, as the alert says. Empty if it does not say. */
  sender: string;
  /** The reference or narration. Empty if none. */
  reference: string;
  /** Bank or wallet that sent the alert. Empty if unknown. */
  bank: string;
  /** When it happened, as an ISO date and time without a zone, or null. */
  at: string | null;
};

export const EMPTY_ALERT: AlertFields = { direction: "unknown", amount: null, sender: "", reference: "", bank: "", at: null };
