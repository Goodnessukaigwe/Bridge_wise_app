import { createHmac, randomInt, timingSafeEqual } from "node:crypto";

/**
 * The app's own sign-in session: `v1.<payload>.<signature>`, HMAC-SHA256 with
 * AUTH_SECRET. Server-only. Stateless, so signing out just drops it on the
 * phone; rotating AUTH_SECRET signs every device out.
 */
export type SessionClaims = { sub: string; email: string; exp: number };

/** Sessions last 180 days; vendors should not have to sign in again often. */
export const SESSION_TTL_MS = 180 * 86_400_000;

function secret(): string | null {
  const s = process.env.AUTH_SECRET?.trim();
  return s && s.length >= 32 ? s : null;
}

export function authConfigured(): boolean {
  return secret() !== null;
}

function hmac(data: string): Buffer {
  const s = secret();
  if (!s) throw new Error("AUTH_SECRET missing or shorter than 32 characters");
  return createHmac("sha256", s).update(data).digest();
}

function safeEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

export function signSession(claims: Omit<SessionClaims, "exp">, now = Date.now()): { token: string; exp: number } {
  const exp = now + SESSION_TTL_MS;
  const body = Buffer.from(JSON.stringify({ ...claims, exp })).toString("base64url");
  return { token: `v1.${body}.${hmac(`v1.${body}`).toString("base64url")}`, exp };
}

export function verifySession(token: string | null | undefined, now = Date.now()): SessionClaims | null {
  if (!token || token.length > 2000) return null;
  const [v, body, sig] = token.split(".");
  if (v !== "v1" || !body || !sig) return null;
  try {
    if (!safeEqual(hmac(`v1.${body}`), Buffer.from(sig, "base64url"))) return null;
    const c = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SessionClaims;
    if (typeof c.sub !== "string" || typeof c.email !== "string" || typeof c.exp !== "number") return null;
    return c.exp > now ? c : null;
  } catch {
    return null;
  }
}

/** `Authorization: Bearer <token>` → claims, or null. */
export function sessionFromRequest(request: Request): SessionClaims | null {
  const h = request.headers.get("authorization") ?? "";
  return verifySession(h.startsWith("Bearer ") ? h.slice(7).trim() : null);
}

/** A random 6-digit code, zero-padded. */
export function newCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

/** What is stored instead of the code: useless without AUTH_SECRET. */
export function hashCode(email: string, code: string): string {
  return hmac(`code:${email}:${code}`).toString("base64url");
}

export function codeMatches(email: string, code: string, stored: string): boolean {
  return safeEqual(Buffer.from(hashCode(email, code)), Buffer.from(stored));
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/;

/** Lower-cased, trimmed email, or null if it does not look like one. */
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const e = raw.trim().toLowerCase();
  return e.length <= 254 && EMAIL.test(e) ? e : null;
}
