import { authSecretConfigured, REFRESH_COOKIE, REFRESH_TTL_MS, verifyAccess, type AccessClaims } from "@/lib/server/tokens";
import { dbConfigured } from "@/lib/server/storeSupabase";

/** JSON error with a stable code the app turns into friendly words. */
export function fail(error: string, status: number, extra?: Record<string, unknown>) {
  return Response.json({ error, ...extra }, { status, headers: { "Cache-Control": "no-store" } });
}

export function ok(body: Record<string, unknown> = { ok: true }, headers?: HeadersInit) {
  const h = new Headers(headers);
  h.set("Cache-Control", "no-store");
  return Response.json(body, { headers: h });
}

export function clientIp(request: Request): string {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
}

/** Auth and sync need the database and the signing secret. Tests set their own store. */
export function serverReady(): boolean {
  return authSecretConfigured() && (dbConfigured() || process.env.VITEST === "true");
}

export async function readJson<T = Record<string, unknown>>(request: Request, maxBytes = 20_000): Promise<T | null> {
  const text = await request.text().catch(() => "");
  if (!text || text.length > maxBytes) return null;
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as T) : null;
  } catch {
    return null;
  }
}

/**
 * The one check every protected route uses: a valid, unexpired access token
 * in `Authorization: Bearer`. Returns the user, or null.
 */
export async function verifyAuth(request: Request): Promise<AccessClaims | null> {
  if (!authSecretConfigured()) return null;
  const h = request.headers.get("authorization") ?? "";
  if (!h.startsWith("Bearer ")) return null;
  const token = h.slice(7).trim();
  if (!token || token.length > 4000) return null;
  return verifyAccess(token);
}

export function readCookie(request: Request, name: string): string | null {
  const raw = request.headers.get("cookie") ?? "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

/** httpOnly, Secure (in production), SameSite=Strict, only sent to /api/auth. */
export function refreshCookie(value: string | null): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  if (!value) return `${REFRESH_COOKIE}=; Path=/api/auth; HttpOnly; SameSite=Strict; Max-Age=0${secure}`;
  return `${REFRESH_COOKIE}=${encodeURIComponent(value)}; Path=/api/auth; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(REFRESH_TTL_MS / 1000)}${secure}`;
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/;

export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const e = raw.trim().toLowerCase();
  return e.length <= 254 && EMAIL.test(e) ? e : null;
}

export function deviceIdFrom(raw: unknown): string | null {
  return typeof raw === "string" && /^[A-Za-z0-9-]{8,64}$/.test(raw) ? raw : null;
}
