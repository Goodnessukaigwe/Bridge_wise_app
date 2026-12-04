/**
 * A small local list of alerts already used, so the same alert is not used
 * twice by mistake. It holds a hash (never the alert text) and stays for 90 days.
 */
const KEY = "onrecord_alert_used";
const DAYS = 90;

export type UsedAlert = { fp: string; order_id: string; customer: string; at: number };

/** The same alert always gives the same fingerprint. It cannot be turned back into the text. */
export function fingerprintOf(parts: { amount: number | null; at: string | null; reference: string }): string {
  const s = `${parts.amount ?? ""}|${parts.at ?? ""}|${parts.reference.toLowerCase().replace(/[^a-z0-9]/g, "")}`;
  let a = 0x811c9dc5;
  let b = 0xcbf29ce4;
  for (let i = 0; i < s.length; i += 1) {
    a ^= s.charCodeAt(i);
    a = Math.imul(a, 0x01000193) >>> 0;
    b ^= s.charCodeAt(i) + i;
    b = Math.imul(b, 0x85ebca6b) >>> 0;
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

/**
 * A fingerprint that does not depend on which reader (AI or basic) was used:
 * built from the alert text itself with simple rules, then hashed. The text is not kept.
 */
export function fingerprintFromText(text: string, amount: number | null): string {
  const digits = (text.match(/\d{6,}/g) ?? []).join(",");
  const clock = (text.match(/\b\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?\b/gi) ?? []).join(",").toLowerCase();
  const dates = (text.match(/\b\d{1,4}[-/][A-Za-z0-9]{1,9}[-/]\d{1,4}\b/g) ?? []).join(",");
  return fingerprintOf({ amount, at: `${dates}~${clock}`, reference: digits });
}

function load(now: number): UsedAlert[] {
  try {
    const raw = window.localStorage.getItem(KEY);
    const list = raw ? (JSON.parse(raw) as UsedAlert[]) : [];
    return list.filter((u) => u && typeof u.fp === "string" && now - u.at < DAYS * 86_400_000);
  } catch {
    return [];
  }
}

export function findUsed(fp: string, now: number = Date.now()): UsedAlert | undefined {
  return load(now).find((u) => u.fp === fp);
}

export function rememberUsed(entry: UsedAlert): void {
  try {
    const list = load(entry.at).filter((u) => u.fp !== entry.fp);
    list.push(entry);
    window.localStorage.setItem(KEY, JSON.stringify(list.slice(-300)));
  } catch {
    /* private mode: the warning just will not show */
  }
}

/** 'You already used this alert for Amanda's order on 3 December.' */
export function usedWarning(u: UsedAlert): string {
  const day = new Date(u.at).toLocaleDateString("en-GB", { day: "numeric", month: "long" });
  return `You already used this alert for ${u.customer}'s order on ${day}.`;
}
