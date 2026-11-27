import { beforeAll, describe, expect, it } from "vitest";
import {
  codeMatches,
  hashCode,
  newCode,
  normalizeEmail,
  SESSION_TTL_MS,
  signSession,
  verifySession,
} from "@/lib/server/authToken";

beforeAll(() => {
  process.env.AUTH_SECRET = "test-secret-test-secret-test-secret-123";
});

describe("session token", () => {
  it("round-trips and expires", () => {
    const now = 1_800_000_000_000;
    const { token, exp } = signSession({ sub: "acc-1", email: "a@b.co" }, now);
    expect(exp).toBe(now + SESSION_TTL_MS);
    expect(verifySession(token, now + 1000)).toMatchObject({ sub: "acc-1", email: "a@b.co" });
    expect(verifySession(token, exp + 1)).toBeNull();
  });

  it("rejects a tampered account id or a token signed with another secret", () => {
    const { token } = signSession({ sub: "acc-1", email: "a@b.co" });
    const [v, body, sig] = token.split(".");
    const forged = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url").toString()), sub: "acc-2" }),
    ).toString("base64url");
    expect(verifySession(`${v}.${forged}.${sig}`)).toBeNull();

    process.env.AUTH_SECRET = "another-secret-another-secret-another-1";
    expect(verifySession(token)).toBeNull();
    process.env.AUTH_SECRET = "test-secret-test-secret-test-secret-123";
    expect(verifySession(token)).not.toBeNull();
    expect(verifySession("garbage")).toBeNull();
    expect(verifySession(null)).toBeNull();
  });
});

describe("codes", () => {
  it("are 6 digits and checked against the stored hash only", () => {
    for (let i = 0; i < 50; i++) expect(newCode()).toMatch(/^\d{6}$/);
    const stored = hashCode("a@b.co", "012345");
    expect(stored).not.toContain("012345");
    expect(codeMatches("a@b.co", "012345", stored)).toBe(true);
    expect(codeMatches("a@b.co", "012346", stored)).toBe(false);
    expect(codeMatches("x@b.co", "012345", stored)).toBe(false);
  });

  it("normalizes email", () => {
    expect(normalizeEmail("  Ada@Example.COM ")).toBe("ada@example.com");
    expect(normalizeEmail("not-an-email")).toBeNull();
    expect(normalizeEmail(42)).toBeNull();
  });
});
