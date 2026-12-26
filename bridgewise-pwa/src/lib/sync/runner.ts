import { authFetch, currentAccount, onAccountChange, rememberBusinessName } from "@/lib/auth/client";
import { db } from "@/lib/db/dexie";
import { loadBusiness, storeBusinessLocal } from "@/lib/business";
import { normalisePay } from "@/lib/pay/accounts";
import { normaliseIdentity } from "@/lib/pay/identity";
import {
  clearLocalData,
  queueEverything,
  SignedOutError,
  syncOnce,
  type CursorStore,
  type SyncTransport,
} from "@/lib/sync/engine";
import { setOutboxListener } from "@/lib/sync/outbox";

/**
 * Runs sync in the app: right after sign-in, when the app opens, when the
 * network comes back, when the app returns to the foreground, a few seconds
 * after local changes, and every few minutes while open. The Background Sync
 * API is not used (iPhone does not support it).
 */
export type SyncPhase = "idle" | "syncing" | "offline" | "error";
export type SyncStatus = {
  phase: SyncPhase;
  lastSyncedAt: number | null;
  /** True for a few seconds after a sync the vendor asked for: "Everything is saved". */
  justSaved: boolean;
};

const lsCursors: CursorStore = {
  get(k) {
    try {
      return window.localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k, v) {
    try {
      window.localStorage.setItem(k, v);
    } catch {
      /* A lost cursor only means re-reading rows, which is harmless. */
    }
  },
  remove(k) {
    try {
      window.localStorage.removeItem(k);
    } catch {
      /* ignore */
    }
  },
};

const lastKey = (u: string) => `onrecord_last_sync_${u}`;
const initialKey = (u: string) => `onrecord_initial_sync_${u}`;

let status: SyncStatus = { phase: "idle", lastSyncedAt: null, justSaved: false };
const SERVER_STATUS = status;
const listeners = new Set<() => void>();
function setStatus(p: Partial<SyncStatus>) {
  status = { ...status, ...p };
  for (const l of listeners) l();
}
export const subscribeSync = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn));
export const getSyncStatus = () => status;
export const getServerSyncStatus = () => SERVER_STATUS;

class HttpError extends Error {}

const http: SyncTransport = {
  async push(deviceId, changes) {
    const res = await authFetch("/api/sync/push", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceId, changes }),
      signal: AbortSignal.timeout(45_000),
    });
    if (res.status === 401) throw new SignedOutError();
    if (!res.ok) throw new HttpError(`push_${res.status}`);
    return (await res.json()).results;
  },
  async pull(store, cursor) {
    const q = new URLSearchParams({ store, ...(cursor ? { cursor } : {}) });
    const res = await authFetch(`/api/sync/pull?${q}`, { cache: "no-store", signal: AbortSignal.timeout(45_000) });
    if (res.status === 401) throw new SignedOutError();
    if (!res.ok) throw new HttpError(`pull_${res.status}`);
    return res.json();
  },
};

/** The first sync after the app opens also checks the cloud for records this phone is missing. */
const reconciled = new Set<string>();

let running: Promise<void> | null = null;
let again = false;
let debounce: ReturnType<typeof setTimeout> | null = null;
let savedTimer: ReturnType<typeof setTimeout> | null = null;

function readLast(userId: string): number | null {
  const v = Number(lsCursors.get(lastKey(userId)));
  return Number.isFinite(v) && v > 0 ? v : null;
}

/** One sync, single-flight. `manual` ignores retry back-off and shows "Everything is saved". */
export function syncNow(manual = false): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  const account = currentAccount();
  if (!account) return Promise.resolve();
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    setStatus({ phase: "offline" });
    return Promise.resolve();
  }
  const userId = account.userId;
  const initial = lsCursors.get(initialKey(userId)) === "1";
  setStatus({ phase: "syncing", justSaved: false });
  running = syncOnce({
    db,
    t: http,
    userId,
    cursors: lsCursors,
    initial,
    force: manual,
    reconcile: !reconciled.has(userId),
    onBusiness: (b) => {
      storeBusinessLocal({ name: b.name, phone: b.phone, logo: b.logo, logoW: b.logoW, logoH: b.logoH, ...(b.pay ? { pay: normalisePay(b.pay) } : {}), ...(b.shop ? { shop: normaliseIdentity(b.shop) } : {}) });
      rememberBusinessName(b.name);
    },
  })
    .then(() => {
      // New buyer orders from the shop link are collected after every sync.
      void import("@/lib/shop/import").then((m) => m.importBuyerOrders()).catch(() => {});
      reconciled.add(userId);
      if (initial) lsCursors.remove(initialKey(userId));
      const now = Date.now();
      lsCursors.set(lastKey(userId), String(now));
      setStatus({ phase: "idle", lastSyncedAt: now, justSaved: manual });
      if (manual) {
        if (savedTimer) clearTimeout(savedTimer);
        savedTimer = setTimeout(() => setStatus({ justSaved: false }), 4_000);
      }
    })
    .catch((e) => {
      // The session ended: the auth client is already asking for the password.
      if (e instanceof SignedOutError) return setStatus({ phase: "idle" });
      const offline = typeof navigator !== "undefined" && navigator.onLine === false;
      console.error("sync_failed", e instanceof Error ? e.message.slice(0, 40) : "unknown");
      setStatus({ phase: offline ? "offline" : "error" });
    })
    .finally(() => {
      running = null;
      if (again) {
        again = false;
        void syncNow();
      }
    });
  return running;
}

function schedule(ms = 4_000) {
  if (debounce) clearTimeout(debounce);
  debounce = setTimeout(() => {
    debounce = null;
    void syncNow();
  }, ms);
}

let started = false;

/** Call once when the app shell mounts. */
export function startSync(): () => void {
  if (started || typeof window === "undefined") return () => {};
  started = true;

  const account = currentAccount();
  if (account) setStatus({ lastSyncedAt: readLast(account.userId) });
  // Ask the browser to keep this site's records instead of clearing them when space is short.
  try {
    void navigator.storage?.persist?.();
  } catch {
    /* not supported */
  }

  const offAccount = onAccountChange((next) => {
    if (!next) return setStatus({ phase: "idle", lastSyncedAt: null });
    setStatus({ lastSyncedAt: readLast(next.userId) });
    // New sign-in on this phone: everything already here goes into the account.
    lsCursors.set(initialKey(next.userId), "1");
    void queueEverything(db, loadBusiness())
      .catch(() => {})
      .then(() => syncNow());
  });
  setOutboxListener(() => schedule());
  const onOnline = () => void syncNow();
  const onOffline = () => setStatus({ phase: "offline" });
  const onVisible = () => {
    if (document.visibilityState === "visible") void syncNow();
  };
  window.addEventListener("online", onOnline);
  window.addEventListener("offline", onOffline);
  document.addEventListener("visibilitychange", onVisible);
  const timer = setInterval(() => void syncNow(), 3 * 60_000);
  if (navigator.onLine === false) setStatus({ phase: "offline" });
  else if (account) void syncNow();

  return () => {
    started = false;
    offAccount();
    setOutboxListener(null);
    window.removeEventListener("online", onOnline);
    window.removeEventListener("offline", onOffline);
    document.removeEventListener("visibilitychange", onVisible);
    clearInterval(timer);
    if (debounce) clearTimeout(debounce);
  };
}

/** Sign-out option: wipe the synced records from this phone (shared phones). */
export async function removeDataFromPhone(userId: string | null) {
  await clearLocalData(db, userId, lsCursors);
  try {
    window.localStorage.removeItem("onrecord_business");
    if (userId) window.localStorage.removeItem(lastKey(userId));
  } catch {
    /* ignore */
  }
}
