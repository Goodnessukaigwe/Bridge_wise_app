import { bankInText } from "@/lib/pay/banks";
import { maskAlert } from "@/lib/alert/mask";
import { EMPTY_ALERT, type AlertDirection, type AlertFields } from "@/lib/alert/types";

/**
 * A basic reader that works with no connection: it finds the amount, the
 * credit or debit words, a sender if one is easy to see, a reference and a
 * time. It does simple matching only, so the AI reading is better when online.
 */

const CREDIT_WORDS = /\b(credit(?:ed)?|cr|received|receive|deposit(?:ed)?|inflow|you have received|transfer from|credit alert|money in)\b/gi;
const DEBIT_WORDS = /\b(debit(?:ed)?|dr|withdraw(?:al|n)?|purchase|transfer to|sent to|payment to|pos|outflow|money out|you (?:have )?sent)\b/gi;

export function amountFrom(text: string): number | null {
  // Balances are not the amount, so they are taken out first.
  const t = maskAlert(text);
  const m =
    t.match(/(?:NGN|₦|\bN)\s*([\d][\d,]*(?:\.\d{1,2})?)/i) ??
    t.match(/\b(?:amt|amount|sum)\b\.?\s*(?:of)?\s*[:\-]?\s*(?:NGN|₦|N)?\s*([\d][\d,]*(?:\.\d{1,2})?)/i);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ""));
  return Number.isFinite(n) && n > 0 && n < 1e10 ? Math.round(n * 100) / 100 : null;
}

function directionFrom(text: string): AlertDirection {
  const c = (text.match(CREDIT_WORDS) ?? []).length;
  const d = (text.match(DEBIT_WORDS) ?? []).length;
  if (c > d) return "credit";
  if (d > c) return "debit";
  return "unknown";
}

const WORD = "(?:[A-Za-z]\\.|[A-Za-z][A-Za-z'’\\-]+)";
const NAME = `(${WORD}(?:\\s+${WORD}){0,3})`;
/** Words that end a name in an alert ('CHIOMA OKAFOR Date:04...'). */
const STOP = /\s+(?:to|on|at|ref|via|for|your|you|acct|account|avail|available|bal|balance|date|desc|narration|transaction|txn|time|session)\b.*$/i;

function senderFrom(text: string): string {
  const pats = [new RegExp(`(?:sender|from|by|originator)\\s*[:\\-]\\s*${NAME}`, "i"), new RegExp(`\\bfrom\\s+${NAME}`, "i")];
  for (const p of pats) {
    const m = text.match(p);
    const v = m?.[1]?.replace(STOP, "").trim();
    if (v && !/^(?:acct|account|your|the|my|a|an)\b/i.test(v)) return v.slice(0, 60);
  }
  return "";
}

function referenceFrom(text: string): string {
  const m =
    text.match(/\b(?:ref(?:erence)?|narration|desc(?:ription)?|remark|note)\b\.?\s*[:\-]\s*([^\n|]{2,80})/i) ??
    text.match(/\b(?:for|being)\s+([A-Za-z0-9 ]{3,60})$/im);
  return m ? m[1].trim().replace(/[.,;]+$/, "") : "";
}

/** Date and time if easy to see: 4/12/2026 2:14 PM, 04-Dec-2026 14:14, 2026-12-04 14:14. */
function atFrom(text: string, now: Date): string | null {
  const time = text.match(/\b(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?\b/i);
  let h = time ? Number(time[1]) : null;
  const min = time ? Number(time[2]) : null;
  if (h !== null && time![3]) {
    const pm = time![3].toLowerCase() === "pm";
    h = (h % 12) + (pm ? 12 : 0);
  }
  let y: number | null = null;
  let mo: number | null = null;
  let d: number | null = null;
  const iso = text.match(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/);
  const dmy = text.match(/\b(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})\b/);
  const named = text.match(/\b(\d{1,2})[-\s/]([A-Za-z]{3,9})[-\s/,]*(\d{2,4})\b/);
  const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  if (iso) [y, mo, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (named && MONTHS.includes(named[2].slice(0, 3).toLowerCase())) {
    d = Number(named[1]);
    mo = MONTHS.indexOf(named[2].slice(0, 3).toLowerCase()) + 1;
    y = Number(named[3]);
  } else if (dmy) {
    d = Number(dmy[1]);
    mo = Number(dmy[2]);
    y = Number(dmy[3]);
  }
  if (y !== null && y < 100) y += 2000;
  if (h === null && y === null) return null;
  const yy = y ?? now.getFullYear();
  const mm = mo ?? now.getMonth() + 1;
  const dd = d ?? now.getDate();
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31 || (h !== null && (h > 23 || (min ?? 0) > 59))) return null;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${yy}-${p(mm)}-${p(dd)}T${p(h ?? 12)}:${p(min ?? 0)}`;
}

export function readAlertOffline(text: string, now: Date = new Date()): AlertFields {
  if (!text.trim()) return { ...EMPTY_ALERT };
  return {
    direction: directionFrom(text),
    amount: amountFrom(text),
    sender: senderFrom(text),
    reference: referenceFrom(maskAlert(text)),
    bank: bankInText(text) ?? "",
    at: atFrom(text, now),
  };
}

/** A quick look: does this text read like a bank or wallet alert? Used by the Share Target. */
export function looksLikeBankAlert(text: string): boolean {
  if (text.length > 1500 || text.length < 15) return false;
  const hasMoney = /(?:NGN|₦|\bN)\s?\d[\d,]*(?:\.\d{1,2})?/i.test(text) || /\bamt\b\.?\s*[:\-]?\s*\d/i.test(text);
  if (!hasMoney) return false;
  const words = /\b(credit(?:ed)?|debit(?:ed)?|alert|acct|account|transfer|txn|transaction|bal(?:ance)?|trf|nip)\b/i.test(text);
  return words || !!bankInText(text);
}
