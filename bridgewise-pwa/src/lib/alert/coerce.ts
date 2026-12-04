import { EMPTY_ALERT, type AlertFields } from "@/lib/alert/types";

const clean = (v: unknown, max: number): string =>
  typeof v === "string" ? v.normalize("NFKC").replace(/[\u0000-\u001F\u007F<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";

/** Whatever the AI returned, turned into safe alert fields. Never throws. */
export function coerceAlert(raw: unknown): AlertFields {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const d = r.direction;
  const amount = typeof r.amount === "number" && Number.isFinite(r.amount) && r.amount > 0 && r.amount < 1e10 ? Math.round(r.amount * 100) / 100 : null;
  const at = typeof r.at === "string" && /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?/.test(r.at.trim()) ? r.at.trim().slice(0, 16) : null;
  return {
    ...EMPTY_ALERT,
    direction: d === "credit" || d === "debit" ? d : "unknown",
    amount,
    sender: clean(r.sender, 60),
    reference: clean(r.reference, 80),
    bank: clean(r.bank, 40),
    at,
  };
}
