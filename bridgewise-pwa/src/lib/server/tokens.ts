import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { jwtVerify, SignJWT } from "jose";
import type { ServerStore } from "@/lib/server/store";

/**
 * Sessions: a 15-minute access token (JWT, HS256, held in memory on the phone
 * and sent as a Bearer header) and a 90-day refresh token in an httpOnly
 * cookie, stored hashed. Every refresh rotates it; presenting an already
 * rotated token revokes its whole family (someone copied it).
 */
export const ACCESS_TTL_S = 15 * 60;
export const REFRESH_TTL_MS = 90 * 86_400_000;
export const REFRESH_COOKIE = "onrecord_rt";
const ISSUER = "onrecord";
const AUDIENCE = "onrecord-app";

export function jwtSecret(): string {
  const s = process.env.AUTH_JWT_SECRET?.trim();
  if (!s || s.length < 32) throw new Error("auth_secret_missing");
  return s;
}

export function authSecretConfigured(): boolean {
  const s = process.env.AUTH_JWT_SECRET?.trim();
  return !!s && s.length >= 32;
}

const key = () => new TextEncoder().encode(jwtSecret());

export type AccessClaims = { userId: string; email: string };

export async function signAccess(userId: string, email: string): Promise<string> {
  return new SignJWT({ email })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${ACCESS_TTL_S}s`)
    .sign(key());
}

export async function verifyAccess(token: string): Promise<AccessClaims | null> {
  try {
    const { payload } = await jwtVerify(token, key(), { issuer: ISSUER, audience: AUDIENCE, algorithms: ["HS256"] });
    if (typeof payload.sub !== "string" || typeof payload.email !== "string") return null;
    return { userId: payload.sub, email: payload.email };
  } catch {
    return null;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sha256 = (s: string) => createHash("sha256").update(s).digest("base64url");

/** Creates a refresh token row and returns the cookie value `${id}.${secret}`. */
export async function newRefresh(
  store: ServerStore,
  userId: string,
  deviceId: string | null,
  familyId: string = randomUUID(),
): Promise<string> {
  const id = randomUUID();
  const secret = randomBytes(32).toString("base64url");
  await store.refresh.create({
    id,
    user_id: userId,
    family_id: familyId,
    token_hash: sha256(secret),
    device_id: deviceId,
    expires_at: new Date(Date.now() + REFRESH_TTL_MS).toISOString(),
  });
  return `${id}.${secret}`;
}

export type RotateResult =
  | { ok: true; userId: string; cookie: string }
  | { ok: false; reason: "missing" | "invalid" | "expired" | "reused" };

/** Swap a refresh token for a new one in the same family. */
export async function rotateRefresh(store: ServerStore, cookie: string | null, deviceId: string | null): Promise<RotateResult> {
  if (!cookie) return { ok: false, reason: "missing" };
  const [id, secret] = cookie.split(".");
  if (!id || !secret || !UUID.test(id) || secret.length > 128) return { ok: false, reason: "invalid" };
  const row = await store.refresh.get(id);
  if (!row) return { ok: false, reason: "invalid" };
  const a = Buffer.from(sha256(secret));
  const b = Buffer.from(row.token_hash);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: "invalid" };
  if (row.revoked_at) {
    await store.refresh.revokeFamily(row.family_id);
    return { ok: false, reason: "reused" };
  }
  if (Date.parse(row.expires_at) <= Date.now()) return { ok: false, reason: "expired" };
  // Only one request can win this; a second one with the same token is reuse.
  if (!(await store.refresh.revokeIfLive(row.id))) {
    await store.refresh.revokeFamily(row.family_id);
    return { ok: false, reason: "reused" };
  }
  const next = await newRefresh(store, row.user_id, deviceId ?? row.device_id, row.family_id);
  return { ok: true, userId: row.user_id, cookie: next };
}

export async function revokeRefreshCookie(store: ServerStore, cookie: string | null): Promise<void> {
  const id = cookie?.split(".")[0];
  if (!id || !UUID.test(id)) return;
  const row = await store.refresh.get(id).catch(() => null);
  if (row) await store.refresh.revokeFamily(row.family_id);
}
