import { db } from "@/lib/db/dexie";
import { syncOnce } from "@/lib/sync/cloudSync";
import { httpRemote, SignedOutError } from "@/lib/sync/httpRemote";
import { observeStamp, setLocalWriteListener, SYNCED_TABLES } from "@/lib/sync/stamps";

/** Set at build time from the server env (next.config.ts): backup is offered only when the server can do it. */
export const cloudConfigured = process.env.NEXT_PUBLIC_BACKUP_ENABLED === "1";

export type CloudPhase = "off" | "signed_out" | "idle" | "syncing" | "error";

export type CloudStatus = {
  configured: boolean;
  phase: CloudPhase;
  email: string | null;
  /** ms epoch of the last sync that finished without error. */
  lastSyncedAt: number | null;
  /** Short, vendor-friendly reason for the last failure. */
  error: string | null;
};

type BackupSession = { token: string; email: string; accountId: string; exp: number };
const SESSION_KEY = "onrecord_backup_session";

function loadSession(): BackupSession | null {
  try {
    const s = JSON.parse(window.localStorage.getItem(SESSION_KEY) ?? "null") as BackupSession | null;
    if (!s || typeof s.token !== "string" || typeof s.accountId !== "string" || !(s.exp > Date.now())) return null;
    return s;
  } catch {
    return null;
  }
}

function storeSession(s: BackupSession | null) {
  try {
    if (s) window.localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else window.localStorage.removeItem(SESSION_KEY);
  } catch {
    /* Private mode: backup lasts until the app is closed. */
  }
}

const INITIAL: CloudStatus = {
  configured: cloudConfigured,
  phase: cloudConfigured ? "signed_out" : "off",
  email: null,
  lastSyncedAt: null,
  error: null,
};
let status: CloudStatus = INITIAL;
const listeners = new Set<() => void>();

function setStatus(patch: Partial<CloudStatus>) {
  status = { ...status, ...patch };
  for (const l of listeners) l();
}

/** For useSyncExternalStore. */
export function subscribeCloud(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
export function getCloudStatus(): CloudStatus {
  return status;
}
export function getServerCloudStatus(): CloudStatus {
  return INITIAL;
}

let session: BackupSession | null = null;
let running: Promise<void> | null = null;
let again = false;
let debounce: ReturnType<typeof setTimeout> | null = null;

function setSession(s: BackupSession | null, error: string | null = null) {
  const wasSignedIn = !!session;
  session = s;
  storeSession(s);
  if (!s) {
    setStatus({ phase: "signed_out", email: null, error });
    return;
  }
  setStatus({ email: s.email, phase: "idle", error: null });
  if (!wasSignedIn) void syncNow();
}

/**
 * Push local changes, then pull other devices' changes. Single-flight: a call
 * while one is running schedules exactly one more run afterwards.
 */
export function syncNow(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  if (!session) return Promise.resolve();
  if (typeof navigator !== "undefined" && navigator.onLine === false) return Promise.resolve();

  const s = session;
  setStatus({ phase: "syncing" });
  running = syncOnce(httpRemote(s.token, s.accountId))
    .then(() => setStatus({ phase: "idle", lastSyncedAt: Date.now(), error: null }))
    .catch((e) => {
      if (e instanceof SignedOutError) {
        setSession(null, "Please sign in again to keep backing up.");
        return;
      }
      console.error("cloud_sync_failed", e instanceof Error ? e.message.slice(0, 120) : "");
      setStatus({ phase: "error", error: "Could not reach backup. We will try again." });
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

/** A few seconds after the last local write, so a burst of edits is one upload. */
function scheduleSync(delay = 3_000) {
  if (!session) return;
  if (debounce) clearTimeout(debounce);
  debounce = setTimeout(() => {
    debounce = null;
    void syncNow();
  }, delay);
}

/** Never earlier than any stamp already on this phone, even after a peer's fast clock. */
async function seedStampClock() {
  for (const t of SYNCED_TABLES) {
    const last = (await db.table(t).orderBy("updated_at").last()) as { updated_at?: number } | undefined;
    if (typeof last?.updated_at === "number") observeStamp(last.updated_at);
  }
}

let started = false;

/** Call once on app start. Does nothing when backup is not configured. */
export function startCloudSync(): () => void {
  if (!cloudConfigured || started || typeof window === "undefined") return () => {};
  started = true;

  void seedStampClock().catch(() => {});
  setSession(loadSession());

  setLocalWriteListener(() => scheduleSync());
  const onOnline = () => void syncNow();
  const onVisible = () => document.visibilityState === "visible" && void syncNow();
  window.addEventListener("online", onOnline);
  document.addEventListener("visibilitychange", onVisible);
  // Picks up other devices' changes while the app stays open.
  const timer = setInterval(() => void syncNow(), 2 * 60_000);

  return () => {
    started = false;
    setLocalWriteListener(null);
    window.removeEventListener("online", onOnline);
    document.removeEventListener("visibilitychange", onVisible);
    clearInterval(timer);
    if (debounce) clearTimeout(debounce);
  };
}

export type AuthResult = { ok: true } | { ok: false; message: string };

const AUTH_MESSAGES: Record<string, string> = {
  bad_email: "Please check the email address.",
  throttled: "Please wait a minute before asking for another code.",
  email_failed: "We could not send the email. Please try again.",
  invalid_code: "That code is wrong or has expired. Check the email or send a new code.",
  too_many_attempts: "Too many wrong tries. Please send a new code.",
  unavailable: "Backup is not available right now. Please try again later.",
};

async function authPost(path: string, body: unknown): Promise<{ ok: true; data: unknown } | { ok: false; message: string }> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return { ok: false, message: "You are offline. Connect to the internet and try again." };
  }
  try {
    const res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) return { ok: false, message: AUTH_MESSAGES[data.error ?? ""] ?? "Something went wrong. Please try again." };
    return { ok: true, data };
  } catch {
    return { ok: false, message: "Could not connect. Please try again." };
  }
}

/** Emails a 6-digit sign-in code (sent by the app's server from its Gmail account). */
export async function sendSignInCode(email: string): Promise<AuthResult> {
  const r = await authPost("/api/auth/send-code", { email: email.trim() });
  return r.ok ? { ok: true } : r;
}

export async function verifySignInCode(email: string, code: string): Promise<AuthResult> {
  const r = await authPost("/api/auth/verify", { email: email.trim(), code: code.replace(/\D/g, "") });
  if (!r.ok) return r;
  const s = r.data as BackupSession;
  if (typeof s?.token !== "string" || typeof s.accountId !== "string") {
    return { ok: false, message: "Something went wrong. Please try again." };
  }
  setSession({ token: s.token, email: s.email, accountId: s.accountId, exp: s.exp });
  return { ok: true };
}

/** Stops backup on this phone after a last upload. Local data stays. */
export async function signOutOfBackup(): Promise<void> {
  await syncNow().catch(() => {});
  setSession(null);
}
