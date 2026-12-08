import { CODE_TTL_MS, checkCode, hashCode, newCode, RESEND_COOLDOWN_MS } from "@/lib/server/codes";
import { sendMail } from "@/lib/server/mailer";
import { photoFolder } from "@/lib/server/photoService";
import { burnPasswordCheck, hashPassword, passwordProblem, verifyPassword } from "@/lib/server/passwords";
import type { AppUser, CodePurpose, ServerStore } from "@/lib/server/store";
import { ACCESS_TTL_S, newRefresh, rotateRefresh, signAccess } from "@/lib/server/tokens";

/**
 * Sign up, verify, log in, forgot / reset password, refresh, delete account.
 * Results carry a stable `error` code; the app turns it into plain words.
 */
export const MAX_LOGIN_FAILURES = 5;
export const LOCK_MS = 15 * 60_000;

export type PublicUser = { id: string; email: string; businessName: string | null };
export type Session = { accessToken: string; expiresIn: number; user: PublicUser };

export type AuthResult<T extends object = object> =
  | ({ ok: true } & T)
  | { ok: false; error: string; status: number; retryAfter?: number };

const bad = (error: string, status = 400, retryAfter?: number) =>
  ({ ok: false, error, status, ...(retryAfter ? { retryAfter } : {}) }) as const;

export function publicUser(u: AppUser): PublicUser {
  return { id: u.id, email: u.email, businessName: u.business_name };
}

export async function issueSession(
  store: ServerStore,
  user: AppUser,
  deviceId: string | null,
): Promise<{ session: Session; cookie: string }> {
  const accessToken = await signAccess(user.id, user.email);
  const cookie = await newRefresh(store, user.id, deviceId);
  return { session: { accessToken, expiresIn: ACCESS_TTL_S, user: publicUser(user) }, cookie };
}

/** Emails a fresh code unless one went out in the last 60 seconds. */
export async function sendCode(
  store: ServerStore,
  user: AppUser,
  purpose: CodePurpose,
): Promise<{ ok: true } | { ok: false; error: "cooldown"; retryAfter: number } | { ok: false; error: "email_failed" | "email_limit" }> {
  const last = await store.codes.latest(user.id, purpose);
  if (last) {
    const wait = Date.parse(last.created_at) + RESEND_COOLDOWN_MS - Date.now();
    if (wait > 0) return { ok: false, error: "cooldown", retryAfter: Math.ceil(wait / 1000) };
  }
  const code = newCode();
  const row = await store.codes.create({
    user_id: user.id,
    purpose,
    code_hash: hashCode(user.id, purpose, code),
    expires_at: new Date(Date.now() + CODE_TTL_MS).toISOString(),
  });
  const sent = await sendMail(store, { to: user.email, kind: purpose, code });
  if (!sent.ok) {
    // A code nobody received must not block a retry with the cooldown.
    await store.codes.update(row.id, { used_at: new Date().toISOString() });
    return { ok: false, error: sent.reason === "limit" ? "email_limit" : "email_failed" };
  }
  return { ok: true };
}

export async function signUp(
  store: ServerStore,
  input: { email: string; password: unknown; consent: unknown; ip: string },
): Promise<AuthResult> {
  if (input.consent !== true) return bad("consent_required");
  if (passwordProblem(input.password)) return bad("weak_password");
  if (!(await store.hitRateLimit(`signup:ip:${input.ip}`, 10, 3600))) return bad("throttled", 429);

  const existing = await store.users.byEmail(input.email);
  if (existing?.email_verified_at) {
    // Same answer as a new account, so nobody can find out who has one.
    await sendMail(store, { to: existing.email, kind: "already_registered" });
    return { ok: true };
  }
  const password_hash = await hashPassword(input.password as string);
  let user = existing;
  if (user) {
    await store.users.update(user.id, { password_hash });
  } else {
    try {
      user = await store.users.create({ email: input.email, password_hash });
    } catch {
      user = await store.users.byEmail(input.email);
      if (!user) return bad("unavailable", 503);
      if (user.email_verified_at) return { ok: true };
      await store.users.update(user.id, { password_hash });
    }
  }
  const sent = await sendCode(store, user, "verify");
  if (!sent.ok && sent.error !== "cooldown") return bad(sent.error, 502);
  return { ok: true };
}

/** Same answer whether or not the address has an account. */
export async function resendCode(
  store: ServerStore,
  input: { email: string; purpose: CodePurpose; ip: string },
): Promise<AuthResult> {
  if (!(await store.hitRateLimit(`resend:ip:${input.ip}`, 20, 3600))) return bad("throttled", 429);
  const user = await store.users.byEmail(input.email);
  if (!user) return { ok: true };
  if (input.purpose === "verify" && user.email_verified_at) return { ok: true };
  const sent = await sendCode(store, user, input.purpose);
  if (!sent.ok) return sent.error === "cooldown" ? bad("cooldown", 429, sent.retryAfter) : bad(sent.error, 502);
  return { ok: true };
}

async function consumeCode(
  store: ServerStore,
  user: AppUser | null,
  purpose: CodePurpose,
  code: string,
): Promise<AuthResult> {
  if (!user) return bad("code_wrong");
  const row = await store.codes.latest(user.id, purpose);
  const r = checkCode(row, user.id, code);
  if (r === "expired") return bad("code_expired");
  if (r === "too_many") return bad("code_too_many");
  if (r === "wrong") {
    const attempts = row!.attempts + 1;
    await store.codes.update(row!.id, { attempts });
    return bad(attempts >= 5 ? "code_too_many" : "code_wrong");
  }
  await store.codes.update(row!.id, { used_at: new Date().toISOString() });
  return { ok: true };
}

export async function verifyEmail(
  store: ServerStore,
  input: { email: string; code: string; ip: string; deviceId: string | null },
): Promise<AuthResult<{ session: Session; cookie: string; firstTime: boolean }>> {
  if (!(await store.hitRateLimit(`verify:ip:${input.ip}`, 30, 900))) return bad("throttled", 429);
  const user = await store.users.byEmail(input.email);
  const used = await consumeCode(store, user, "verify", input.code);
  if (!used.ok) return used;
  const firstTime = !user!.email_verified_at;
  const verified = { ...user!, email_verified_at: user!.email_verified_at ?? new Date().toISOString() };
  if (firstTime) await store.users.update(user!.id, { email_verified_at: verified.email_verified_at });
  const { session, cookie } = await issueSession(store, verified, input.deviceId);
  return { ok: true, session, cookie, firstTime };
}

export async function logIn(
  store: ServerStore,
  input: { email: string; password: unknown; ip: string; deviceId: string | null },
): Promise<AuthResult<{ session?: Session; cookie?: string; needsVerification?: boolean }>> {
  if (!(await store.hitRateLimit(`login:ip:${input.ip}`, 30, 900))) return bad("throttled", 429);
  const password = typeof input.password === "string" ? input.password : "";
  const user = await store.users.byEmail(input.email);

  if (!user) {
    // Unknown emails lock the same way known ones do, so the answers match.
    await burnPasswordCheck(password);
    const allowed = await store.hitRateLimit(`login:unknown:${input.email}`, MAX_LOGIN_FAILURES - 1, LOCK_MS / 1000);
    return allowed ? bad("invalid_login", 401) : bad("locked", 429, LOCK_MS / 1000);
  }
  if (user.locked_until && Date.parse(user.locked_until) > Date.now()) {
    await burnPasswordCheck(password);
    return bad("locked", 429, Math.ceil((Date.parse(user.locked_until) - Date.now()) / 1000));
  }
  if (!password || !(await verifyPassword(password, user.password_hash))) {
    const failures = user.failed_attempts + 1;
    if (failures >= MAX_LOGIN_FAILURES) {
      await store.users.update(user.id, { failed_attempts: 0, locked_until: new Date(Date.now() + LOCK_MS).toISOString() });
      return bad("locked", 429, LOCK_MS / 1000);
    }
    await store.users.update(user.id, { failed_attempts: failures });
    return bad("invalid_login", 401);
  }
  if (user.failed_attempts || user.locked_until) await store.users.update(user.id, { failed_attempts: 0, locked_until: null });

  if (!user.email_verified_at) {
    const sent = await sendCode(store, user, "verify");
    if (!sent.ok && sent.error !== "cooldown") return bad(sent.error, 502);
    return { ok: true, needsVerification: true };
  }
  const { session, cookie } = await issueSession(store, user, input.deviceId);
  return { ok: true, session, cookie };
}

export async function forgotPassword(store: ServerStore, input: { email: string; ip: string }): Promise<AuthResult> {
  if (!(await store.hitRateLimit(`forgot:ip:${input.ip}`, 10, 3600))) return bad("throttled", 429);
  const user = await store.users.byEmail(input.email);
  if (!user) return { ok: true };
  const sent = await sendCode(store, user, "reset");
  if (!sent.ok && sent.error !== "cooldown") return bad(sent.error, 502);
  return { ok: true };
}

export async function resetPassword(
  store: ServerStore,
  input: { email: string; code: string; password: unknown; ip: string; deviceId: string | null },
): Promise<AuthResult<{ session: Session; cookie: string }>> {
  if (passwordProblem(input.password)) return bad("weak_password");
  if (!(await store.hitRateLimit(`reset:ip:${input.ip}`, 30, 900))) return bad("throttled", 429);
  const user = await store.users.byEmail(input.email);
  const used = await consumeCode(store, user, "reset", input.code);
  if (!used.ok) return used;
  const patch = {
    password_hash: await hashPassword(input.password as string),
    failed_attempts: 0,
    locked_until: null,
    // The code reached this inbox, which proves the address.
    email_verified_at: user!.email_verified_at ?? new Date().toISOString(),
  };
  await store.users.update(user!.id, patch);
  await store.refresh.revokeAllForUser(user!.id);
  const { session, cookie } = await issueSession(store, { ...user!, ...patch }, input.deviceId);
  return { ok: true, session, cookie };
}

export async function refreshSession(
  store: ServerStore,
  input: { cookie: string | null; deviceId: string | null },
): Promise<AuthResult<{ session: Session; cookie: string }>> {
  const r = await rotateRefresh(store, input.cookie, input.deviceId);
  if (!r.ok) return bad("session_ended", 401);
  const user = await store.users.byId(r.userId);
  if (!user) return bad("session_ended", 401);
  return { ok: true, session: { accessToken: await signAccess(user.id, user.email), expiresIn: ACCESS_TTL_S, user: publicUser(user) }, cookie: r.cookie };
}

export async function deleteAccount(
  store: ServerStore,
  input: { userId: string; password: unknown },
): Promise<AuthResult> {
  if (!(await store.hitRateLimit(`delete:${input.userId}`, 5, 900))) return bad("throttled", 429);
  const user = await store.users.byId(input.userId);
  if (!user) return bad("session_ended", 401);
  const password = typeof input.password === "string" ? input.password : "";
  if (!password || !(await verifyPassword(password, user.password_hash))) return bad("wrong_password", 401);
  await store.refresh.revokeAllForUser(user.id);
  // Photos are files, not rows, so deleting the user does not remove them.
  await store.photos.removeFolder(photoFolder(user.id));
  await store.users.delete(user.id);
  return { ok: true };
}

/**
 * Checks the password of the signed-in vendor and changes nothing. The app asks
 * for it before bank details are changed or removed, so a stranger holding an
 * unlocked phone cannot quietly send customers' money to their own account.
 */
export async function confirmPassword(
  store: ServerStore,
  input: { userId: string; password: unknown },
): Promise<AuthResult> {
  if (!(await store.hitRateLimit(`confirm:${input.userId}`, 8, 900))) return bad("throttled", 429);
  const user = await store.users.byId(input.userId);
  if (!user) return bad("session_ended", 401);
  const password = typeof input.password === "string" ? input.password : "";
  if (!password || !(await verifyPassword(password, user.password_hash))) return bad("wrong_password", 401);
  return { ok: true };
}
