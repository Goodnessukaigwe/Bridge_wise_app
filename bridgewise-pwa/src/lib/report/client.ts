import { authFetch } from "@/lib/auth/client";
import { deviceId } from "@/lib/device";
import { db, todayDateKey } from "@/lib/db/dexie";
import {
  computeReport,
  periodRanges,
  readiness,
  type DateRange,
  type ReportNumbers,
  type ReportPeriod,
  type Readiness,
} from "@/lib/report/compute";
import { buildSummary, coerceAdvice, type ReportAdvice, type ReportSummary } from "@/lib/report/summary";

/** The last AI text for each period, kept on this phone with its date. */
export type SavedReport = {
  period: ReportPeriod;
  savedAt: number;
  /** Fingerprint of the figures the text was written from. */
  fingerprint: string;
  range: DateRange;
  advice: ReportAdvice;
};

const KEY = (p: ReportPeriod) => `onrecord_report_${p}`;

export function loadSaved(period: ReportPeriod): SavedReport | null {
  try {
    const raw = window.localStorage.getItem(KEY(period));
    if (!raw) return null;
    const s = JSON.parse(raw) as SavedReport;
    const advice = coerceAdvice({
      headline: s?.advice?.headline,
      goingWell: s?.advice?.goingWell,
      needsAttention: s?.advice?.needsAttention,
      advice: s?.advice?.advice,
      doFirst: s?.advice?.doFirst,
    });
    if (!advice || typeof s.savedAt !== "number" || typeof s.fingerprint !== "string") return null;
    return { period, savedAt: s.savedAt, fingerprint: s.fingerprint, range: s.range, advice };
  } catch {
    return null;
  }
}

function save(r: SavedReport): void {
  try {
    window.localStorage.setItem(KEY(r.period), JSON.stringify(r));
  } catch {
    /* Private mode or full: the report still shows, it just is not kept. */
  }
}

/** Small stable hash of the figures. Same figures, same text: no new AI call. */
export function fingerprint(summary: ReportSummary): string {
  const s = JSON.stringify(summary);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export type Gathered = { numbers: ReportNumbers; readiness: Readiness };

/** Reads everything recorded on this phone and works the report out locally. */
export async function gather(period: ReportPeriod, today = todayDateKey()): Promise<Gathered> {
  const [ledger, orders, skus, customers] = await Promise.all([
    db.ledger_entries.toArray(),
    db.orders.toArray(),
    db.inventory.toArray(),
    db.customers.toArray(),
  ]);
  return {
    numbers: computeReport({ today, period, ledger, orders, skus, customers }),
    readiness: readiness(ledger, orders),
  };
}

export type AdviceResult =
  | { ok: true; advice: ReportAdvice; savedAt: number; fromSaved: boolean; outOfDate: boolean }
  | { ok: false; code: "offline" | "auth" | "busy" | "failed"; saved: SavedReport | null };

/**
 * The AI words for these figures. Uses the saved text when the figures have
 * not changed, or when offline. Only an aggregated summary leaves the phone.
 */
export async function fetchAdvice(numbers: ReportNumbers, force = false): Promise<AdviceResult> {
  const summary = buildSummary(numbers);
  const fp = fingerprint(summary);
  const saved = loadSaved(numbers.period);

  if (saved && saved.fingerprint === fp && !force) {
    return { ok: true, advice: saved.advice, savedAt: saved.savedAt, fromSaved: true, outOfDate: false };
  }
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return saved
      ? { ok: true, advice: saved.advice, savedAt: saved.savedAt, fromSaved: true, outOfDate: saved.fingerprint !== fp }
      : { ok: false, code: "offline", saved: null };
  }
  try {
    const res = await authFetch("/api/report", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-onrecord-device": deviceId() },
      body: JSON.stringify({ summary }),
    });
    if (res.status === 401) return { ok: false, code: "auth", saved };
    if (res.status === 429) return { ok: false, code: "busy", saved };
    if (!res.ok) return { ok: false, code: "failed", saved };
    const data = (await res.json()) as { advice?: unknown };
    const advice = coerceAdvice({
      headline: (data.advice as ReportAdvice | undefined)?.headline,
      goingWell: (data.advice as ReportAdvice | undefined)?.goingWell,
      needsAttention: (data.advice as ReportAdvice | undefined)?.needsAttention,
      advice: (data.advice as ReportAdvice | undefined)?.advice,
      doFirst: (data.advice as ReportAdvice | undefined)?.doFirst,
    });
    if (!advice) return { ok: false, code: "failed", saved };
    const now = Date.now();
    save({ period: numbers.period, savedAt: now, fingerprint: fp, range: numbers.range, advice });
    return { ok: true, advice, savedAt: now, fromSaved: false, outOfDate: false };
  } catch {
    return saved
      ? { ok: false, code: "offline", saved }
      : { ok: false, code: typeof navigator !== "undefined" && !navigator.onLine ? "offline" : "failed", saved: null };
  }
}

export { periodRanges };
