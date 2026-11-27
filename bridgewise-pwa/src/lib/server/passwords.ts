import { randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from "node:crypto";

/**
 * Passwords use Node's built-in scrypt (no native dependency on Vercel).
 * Stored as `scrypt$N$r$p$salt$hash`, so the cost can be raised later.
 */
const N = 16_384;
const R = 8;
const P = 1;
const KEYLEN = 64;

export const MIN_PASSWORD = 8;
export const MAX_PASSWORD = 200;

function scrypt(password: string, salt: Buffer, n: number, r: number, p: number): Promise<Buffer> {
  const opts: ScryptOptions = { N: n, r, p, maxmem: 64 * 1024 * 1024 };
  return new Promise((resolve, reject) =>
    scryptCb(password.normalize("NFKC"), salt, KEYLEN, opts, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

export function passwordProblem(pw: unknown): string | null {
  if (typeof pw !== "string" || pw.length < MIN_PASSWORD) return "weak_password";
  if (pw.length > MAX_PASSWORD) return "weak_password";
  return null;
}

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(pw, salt, N, R, P);
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, salt, hash] = stored.split("$");
  if (alg !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const key = await scrypt(pw, Buffer.from(salt, "base64"), Number(n), Number(r), Number(p));
  return key.length === expected.length && timingSafeEqual(key, expected);
}

let dummy: Promise<string> | null = null;

/** Same work as a real check, so an unknown email takes as long as a wrong password. */
export async function burnPasswordCheck(pw: string): Promise<void> {
  dummy ??= hashPassword("not-a-real-password");
  await verifyPassword(typeof pw === "string" ? pw : "", await dummy);
}
