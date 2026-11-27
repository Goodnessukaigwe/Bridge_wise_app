import type { Session } from "@supabase/supabase-js";
import { db } from "@/lib/db/dexie";
import { syncOnce } from "@/lib/sync/cloudSync";
import { observeStamp, setLocalWriteListener, SYNCED_TABLES } from "@/lib/sync/stamps";
import { cloudConfigured, getSupabase, supabaseRemote } from "@/lib/sync/supabase";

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

let status: CloudStatus = {
  configured: cloudConfigured,
  phase: cloudConfigured ? "signed_out" : "off",
  email: null,
  lastSyncedAt: null,
  error: null,
};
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
const SERVER_STATUS: CloudStatus = { ...status };
export function getServerCloudStatus(): CloudStatus {
  return SERVER_STATUS;
}

let session: Session | null = null;
let running: Promise<void> | null = null;
let again = false;
let debounce: ReturnType<typeof setTimeout> | null = null;

function friendly(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (/42P01|relation .* does not exist|PGRST205/i.test(msg)) return "Backup is not set up on the server yet.";
  if (/JWT|401|403|42501/i.test(msg)) return "Please sign in again.";
  return "Could not reach backup. We will try again.";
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
  const sb = getSupabase();
  if (!sb || !session) return Promise.resolve();
  if (typeof navigator !== "undefined" && navigator.onLine === false) return Promise.resolve();

  const remote = supabaseRemote(sb, session.user.id);
  setStatus({ phase: "syncing" });
  running = syncOnce(remote)
    .then(() => setStatus({ phase: "idle", lastSyncedAt: Date.now(), error: null }))
    .catch((e) => {
      console.error("cloud_sync_failed", e instanceof Error ? e.message.slice(0, 120) : "");
      setStatus({ phase: "error", error: friendly(e) });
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

/** Call once on app start. Does nothing when Supabase is not configured. */
export function startCloudSync(): () => void {
  const sb = getSupabase();
  if (!sb || started) return () => {};
  started = true;

  const applySession = (s: Session | null) => {
    const wasSignedIn = !!session;
    session = s;
    if (!s) {
      setStatus({ phase: "signed_out", email: null, error: null });
      return;
    }
    setStatus({ email: s.user.email ?? null, phase: status.phase === "syncing" ? "syncing" : "idle" });
    if (!wasSignedIn) void syncNow();
  };

  void seedStampClock().catch(() => {});
  void sb.auth.getSession().then(({ data }) => applySession(data.session));
  const { data: sub } = sb.auth.onAuthStateChange((_event, s) => applySession(s));

  setLocalWriteListener(() => scheduleSync());
  const onOnline = () => void syncNow();
  const onVisible = () => document.visibilityState === "visible" && void syncNow();
  window.addEventListener("online", onOnline);
  document.addEventListener("visibilitychange", onVisible);
  // Picks up other devices' changes while the app stays open.
  const timer = setInterval(() => void syncNow(), 2 * 60_000);

  return () => {
    started = false;
    sub.subscription.unsubscribe();
    setLocalWriteListener(null);
    window.removeEventListener("online", onOnline);
    document.removeEventListener("visibilitychange", onVisible);
    clearInterval(timer);
    if (debounce) clearTimeout(debounce);
  };
}

export type AuthResult = { ok: true } | { ok: false; message: string };

function authMessage(e: { message?: string; status?: number; code?: string } | null): string {
  const m = `${e?.code ?? ""} ${e?.message ?? ""}`.toLowerCase();
  if (m.includes("rate") || e?.status === 429) return "Too many tries. Please wait a minute and try again.";
  if (m.includes("expired") || m.includes("invalid") || m.includes("otp")) return "That code is wrong or has expired. Check the email or send a new code.";
  if (m.includes("email")) return "Please check the email address.";
  return "Something went wrong. Please try again.";
}

/** Emails a 6-digit sign-in code. Creates the account on first use. */
export async function sendSignInCode(email: string): Promise<AuthResult> {
  const sb = getSupabase();
  if (!sb) return { ok: false, message: "Backup is not available in this version." };
  const { error } = await sb.auth.signInWithOtp({ email: email.trim(), options: { shouldCreateUser: true } });
  return error ? { ok: false, message: authMessage(error) } : { ok: true };
}

export async function verifySignInCode(email: string, code: string): Promise<AuthResult> {
  const sb = getSupabase();
  if (!sb) return { ok: false, message: "Backup is not available in this version." };
  const { error } = await sb.auth.verifyOtp({ email: email.trim(), token: code.replace(/\D/g, ""), type: "email" });
  return error ? { ok: false, message: authMessage(error) } : { ok: true };
}

/** Stops backup on this phone. Local data stays. */
export async function signOutOfBackup(): Promise<void> {
  const sb = getSupabase();
  if (!sb) return;
  await syncNow().catch(() => {});
  await sb.auth.signOut({ scope: "local" });
}
