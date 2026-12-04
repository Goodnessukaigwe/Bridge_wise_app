import { deviceId } from "@/lib/device";

/**
 * The phone's side of signing in.
 *
 * - A small local record of who is signed in (id, email, time) lives in
 *   localStorage, so the app opens and works offline.
 * - The access token (15 min) is only ever in memory. The refresh token is an
 *   httpOnly cookie the page cannot read.
 * - Being offline, or a refresh failing because of the network, never signs
 *   the vendor out. Only the server saying the session is over does, and then
 *   we ask for the password again and keep every local record.
 */
export type LocalAccount = {
  userId: string;
  email: string;
  businessName: string | null;
  signedInAt: number;
};

export type AuthSnapshot = {
  /** False until localStorage has been read in the browser. */
  ready: boolean;
  account: LocalAccount | null;
  /** The server ended the session: ask for the password again. */
  sessionEnded: boolean;
  /** Show the short setup after the first verification. */
  onboarding: boolean;
};

const ACCOUNT_KEY = "onrecord_account";
const ONBOARDING_KEY = "onrecord_onboarding";

let snapshot: AuthSnapshot = { ready: false, account: null, sessionEnded: false, onboarding: false };
const SERVER_SNAPSHOT = snapshot;
const listeners = new Set<() => void>();
let access: { token: string; exp: number } | null = null;
let refreshing: Promise<string | null> | null = null;
const accountListeners = new Set<(a: LocalAccount | null, previous: LocalAccount | null) => void>();

function emit(patch: Partial<AuthSnapshot>) {
  snapshot = { ...snapshot, ...patch };
  for (const l of listeners) l();
}

function readLocal() {
  if (snapshot.ready || typeof window === "undefined") return;
  let account: LocalAccount | null = null;
  let onboarding = false;
  try {
    const a = JSON.parse(window.localStorage.getItem(ACCOUNT_KEY) ?? "null") as LocalAccount | null;
    if (a && typeof a.userId === "string" && typeof a.email === "string") account = a;
    onboarding = window.localStorage.getItem(ONBOARDING_KEY) === "1";
  } catch {
    /* Private mode: behaves as signed out. */
  }
  snapshot = { ready: true, account, sessionEnded: false, onboarding: !!account && onboarding };
}

export function subscribeAuth(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
export function getAuthSnapshot(): AuthSnapshot {
  readLocal();
  return snapshot;
}
export function getServerAuthSnapshot(): AuthSnapshot {
  return SERVER_SNAPSHOT;
}
export function currentAccount(): LocalAccount | null {
  readLocal();
  return snapshot.account;
}

/** The sync engine listens so it can upload and pull when someone signs in. */
export function onAccountChange(fn: (a: LocalAccount | null, previous: LocalAccount | null) => void): () => void {
  accountListeners.add(fn);
  return () => accountListeners.delete(fn);
}

function setAccount(account: LocalAccount | null) {
  const previous = snapshot.account;
  try {
    if (account) window.localStorage.setItem(ACCOUNT_KEY, JSON.stringify(account));
    else window.localStorage.removeItem(ACCOUNT_KEY);
  } catch {
    /* ignore */
  }
  emit({ account, sessionEnded: false });
  if (account?.userId !== previous?.userId) for (const l of accountListeners) l(account, previous);
}

export function finishOnboarding() {
  try {
    window.localStorage.removeItem(ONBOARDING_KEY);
  } catch {
    /* ignore */
  }
  emit({ onboarding: false });
}

export function rememberBusinessName(name: string | null) {
  if (snapshot.account) setAccount({ ...snapshot.account, businessName: name });
}

type SessionBody = {
  accessToken: string;
  expiresIn: number;
  user: { id: string; email: string; businessName: string | null };
};

function applySession(s: SessionBody, firstTime = false) {
  access = { token: s.accessToken, exp: Date.now() + s.expiresIn * 1000 };
  if (firstTime) {
    try {
      window.localStorage.setItem(ONBOARDING_KEY, "1");
    } catch {
      /* ignore */
    }
    emit({ onboarding: true });
  }
  const prev = snapshot.account;
  setAccount({
    userId: s.user.id,
    email: s.user.email,
    businessName: s.user.businessName ?? (prev?.userId === s.user.id ? prev.businessName : null),
    signedInAt: prev?.userId === s.user.id ? prev.signedInAt : Date.now(),
  });
}

async function doRefresh(): Promise<string | null> {
  try {
    const res = await fetch("/api/auth/refresh", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceId: deviceId() }),
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 401) {
      access = null;
      emit({ sessionEnded: true });
      return null;
    }
    if (!res.ok) return null;
    applySession((await res.json()) as SessionBody);
    return access?.token ?? null;
  } catch {
    // Offline or the network dropped: keep the vendor signed in.
    return null;
  }
}

/**
 * A valid access token, refreshing if needed, or null (offline, or the
 * session has ended). One refresh at a time, across tabs too, so a rotated
 * cookie is never presented twice.
 */
export async function getAccessToken(force = false): Promise<string | null> {
  readLocal();
  if (!snapshot.account || snapshot.sessionEnded) return null;
  if (!force && access && access.exp - 60_000 > Date.now()) return access.token;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return null;
  refreshing ??= (async () => {
    try {
      const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
      return locks ? await locks.request("onrecord-refresh", doRefresh) : await doRefresh();
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/** fetch with the access token; on a 401 it refreshes once and tries again. */
export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const send = (token: string | null) => {
    const headers = new Headers(init.headers);
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return fetch(input, { ...init, headers });
  };
  const token = await getAccessToken();
  const res = await send(token);
  if (res.status !== 401 || !snapshot.account) return res;
  const again = await getAccessToken(true);
  return again ? send(again) : res;
}

// ── Sign-up, log-in and password flows ─────────────────────────────────────

export type FlowResult<T = object> = ({ ok: true } & T) | { ok: false; message: string; retryAfter?: number; code: string };

const MESSAGES: Record<string, string> = {
  bad_email: "Please check your email address.",
  weak_password: "Your password needs at least 8 characters.",
  consent_required: "Please tick the box to agree before you continue.",
  invalid_login: "That email and password do not match. Check them and try again.",
  locked: "Too many tries. Please wait 15 minutes, or reset your password.",
  throttled: "Too many tries. Please wait a few minutes and try again.",
  cooldown: "Please wait a moment before asking for another code.",
  email_failed: "We could not send the email. Try again in a minute.",
  email_limit: "We could not send the email. Try again in a minute.",
  code_wrong: "That code is not right. Check the email and try again.",
  code_expired: "That code has expired. Tap “Send a new code”.",
  code_too_many: "Too many wrong tries. Tap “Send a new code”.",
  wrong_password: "That password is not right.",
  session_ended: "Please log in again.",
  auth_required: "Please log in again.",
  unavailable: "Signing in is not available right now. Please try again later.",
};

async function post<T>(path: string, body: unknown, token?: string | null): Promise<FlowResult<T>> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return { ok: false, code: "offline", message: "You are offline. Connect to the internet and try again." };
  }
  try {
    const res = await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string; retryAfter?: number } & T;
    if (!res.ok) {
      const code = data.error ?? "unavailable";
      return { ok: false, code, message: MESSAGES[code] ?? "Something went wrong. Please try again.", retryAfter: data.retryAfter };
    }
    return { ok: true, ...data };
  } catch {
    return { ok: false, code: "network", message: "We could not connect. Check your internet and try again." };
  }
}

export function signUp(email: string, password: string, consent: boolean) {
  return post("/api/auth/signup", { email, password, consent });
}

export function resendCode(email: string, purpose: "verify" | "reset") {
  return post("/api/auth/resend", { email, purpose });
}

export async function verifyEmail(email: string, code: string): Promise<FlowResult> {
  const r = await post<SessionBody & { firstTime: boolean }>("/api/auth/verify", { email, code, deviceId: deviceId() });
  if (r.ok) applySession(r, r.firstTime);
  return r.ok ? { ok: true } : r;
}

export async function logIn(email: string, password: string): Promise<FlowResult<{ needsVerification?: boolean }>> {
  const r = await post<Partial<SessionBody> & { needsVerification?: boolean }>("/api/auth/login", {
    email,
    password,
    deviceId: deviceId(),
  });
  if (!r.ok) return r;
  if (r.needsVerification) return { ok: true, needsVerification: true };
  applySession(r as SessionBody);
  return { ok: true };
}

export function forgotPassword(email: string) {
  return post("/api/auth/forgot", { email });
}

export async function resetPassword(email: string, code: string, password: string): Promise<FlowResult> {
  const r = await post<SessionBody>("/api/auth/reset", { email, code, password, deviceId: deviceId() });
  if (r.ok) applySession(r);
  return r.ok ? { ok: true } : r;
}

/** Ends the session on the server (best effort) and on this phone. Local records are untouched here. */
export async function logOut(): Promise<void> {
  try {
    await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin", signal: AbortSignal.timeout(15_000) });
  } catch {
    /* Offline: the cookie stays until it expires, but this phone forgets the session. */
  }
  access = null;
  setAccount(null);
}

export async function deleteAccount(password: string): Promise<FlowResult> {
  const token = await getAccessToken();
  if (!token) return { ok: false, code: "auth_required", message: "Please connect to the internet and try again." };
  const r = await post("/api/auth/delete", { password }, token);
  if (r.ok) {
    access = null;
    setAccount(null);
  }
  return r;
}

/** Checks the password without changing anything. Used before bank details are changed. */
export async function confirmPassword(password: string): Promise<FlowResult> {
  const token = await getAccessToken();
  if (!token) return { ok: false, code: "auth_required", message: "Please connect to the internet and try again." };
  return post("/api/auth/confirm", { password }, token);
}

/** Tests only. */
export function resetAuthForTests() {
  snapshot = { ready: false, account: null, sessionEnded: false, onboarding: false };
  access = null;
  refreshing = null;
}
