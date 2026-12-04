import type { AlertFields } from "@/lib/alert/types";
import { naira, orderAmount } from "@/lib/stock/model";
import type { Order } from "@/types/bridgewise";

/**
 * Suggests which 'Not paid yet' order an alert may pay for. It only ever
 * suggests. A match is never proof of payment: fake alerts are common.
 */

export type Candidate = {
  order: Order;
  /** Higher is stronger. For ordering only. */
  score: number;
  label: "Very likely" | "Possible";
  /** The order total, or null if the order has no amount yet. */
  total: number | null;
  /** The alert amount is not the same as the order total. */
  amountDiffers: boolean;
  byCode: boolean;
};

export type MatchResult = { candidates: Candidate[] };

export const isUnpaid = (o: Order) => o.status === "PENDING_INQUIRY" && !o.ledger_committed;

const norm = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const NOISE = new Set(["mr", "mrs", "miss", "ms", "dr", "chief", "alhaji", "alhaja", "mallam", "pastor", "engr", "sir", "madam", "ltd", "limited", "enterprises", "stores", "store", "and", "co"]);
const tokens = (s: string) => norm(s).split(" ").filter((t) => t && !NOISE.has(t));

/** 0 to 1: do these two names look like the same person? Any word order, initials and part names allowed. */
export function nameSimilarity(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.length === 0 || tb.length === 0) return 0;
  const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  let hits = 0;
  const used = new Set<number>();
  for (const w of short) {
    let found = -1;
    for (let i = 0; i < long.length; i += 1) {
      if (used.has(i)) continue;
      const x = long[i];
      // An initial matches a name that starts with it; otherwise the words must be the same (one small slip allowed on longer words).
      const same = w === x || (w.length === 1 && x.startsWith(w)) || (x.length === 1 && w.startsWith(x)) || (w.length >= 5 && x.length >= 5 && editDistanceAtMostOne(w, x));
      if (same) {
        found = i;
        break;
      }
    }
    if (found >= 0) {
      used.add(found);
      hits += w.length === 1 ? 0.6 : 1;
    }
  }
  return Math.min(1, hits / short.length) * (short.length === 1 && long.length > 1 ? 0.75 : 1);
}

function editDistanceAtMostOne(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
    } else {
      edits += 1;
      if (edits > 1) return false;
      if (a.length > b.length) i += 1;
      else if (b.length > a.length) j += 1;
      else {
        i += 1;
        j += 1;
      }
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

const CODE_RE = /[A-Z2-9]{4}/g;
/** Does the reference hold this order's code (letters and digits, any case, spaces ignored)? */
export function referenceHasCode(reference: string, code: string | undefined): boolean {
  if (!code || code.length < 4) return false;
  const squashed = reference.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (squashed.includes(code.toUpperCase())) return true;
  const found: string[] = reference.toUpperCase().match(CODE_RE) ?? [];
  return found.includes(code.toUpperCase());
}

export function matchAlert(fields: AlertFields, orders: Order[], now: number = Date.now()): MatchResult {
  if (fields.direction === "debit") return { candidates: [] };
  const scored: Candidate[] = [];
  for (const o of orders.filter(isUnpaid)) {
    const total = orderAmount(o);
    const byCode = referenceHasCode(fields.reference, o.link_code);
    const amountSame = fields.amount !== null && total !== null && Math.abs(total - fields.amount) < 0.5;
    const sim = fields.sender ? nameSimilarity(fields.sender, o.customer_name) : 0;
    const ageDays = Math.max(0, (now - (o.created_at ?? now)) / 86_400_000);
    const recency = ageDays <= 1 ? 10 : ageDays <= 3 ? 6 : ageDays <= 7 ? 3 : 0;

    let score = 0;
    if (byCode) score += 100;
    if (amountSame) score += 50;
    score += Math.round(40 * sim);
    // Recency only breaks ties between orders that already match on something.
    if (byCode || amountSame || sim >= 0.5) score += recency;

    // An amount alone, or a clear name or code, makes an order worth showing.
    const worth = byCode || amountSame || sim >= 0.5;
    if (!worth) continue;
    scored.push({
      order: o,
      score,
      label: "Possible",
      total,
      amountDiffers: fields.amount !== null && !amountSame,
      byCode,
    });
  }
  scored.sort((a, b) => b.score - a.score || (b.order.created_at ?? 0) - (a.order.created_at ?? 0));
  const top = scored.slice(0, 3);
  if (top.length > 0) {
    const gap = top.length > 1 ? top[0].score - top[1].score : 100;
    const strong = top[0].byCode || (!top[0].amountDiffers && top[0].score >= 90) || (!top[0].amountDiffers && top[0].score >= 60 && top.length === 1);
    // Two orders that look equally good are never 'Very likely'.
    if (strong && gap >= 15) top[0].label = "Very likely";
  }
  return { candidates: top };
}

/** 'Chioma sent ₦30,000.' / 'Someone sent ₦30,000.' */
export function sentLine(fields: AlertFields): string {
  const who = fields.sender.trim() || "Someone";
  return `${who} sent ${fields.amount !== null ? naira(fields.amount) : "an amount"}.`;
}
