import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import type { CodePurpose, EmailCode } from "@/lib/server/store";
import { jwtSecret } from "@/lib/server/tokens";

export const CODE_TTL_MS = 15 * 60_000;
export const CODE_MAX_ATTEMPTS = 5;
export const RESEND_COOLDOWN_MS = 60_000;

export function newCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

/** Only this HMAC is stored; it is useless without AUTH_JWT_SECRET. */
export function hashCode(userId: string, purpose: CodePurpose, code: string): string {
  return createHmac("sha256", jwtSecret()).update(`code:${userId}:${purpose}:${code}`).digest("base64url");
}

export type CodeCheck = "ok" | "wrong" | "expired" | "too_many";

/** Pure check of one stored code; the caller records attempts and use. */
export function checkCode(row: EmailCode | null, userId: string, code: string, now = Date.now()): CodeCheck {
  if (!row || row.used_at || Date.parse(row.expires_at) <= now) return "expired";
  if (row.attempts >= CODE_MAX_ATTEMPTS) return "too_many";
  const a = Buffer.from(hashCode(userId, row.purpose, code));
  const b = Buffer.from(row.code_hash);
  return a.length === b.length && timingSafeEqual(a, b) ? "ok" : "wrong";
}
