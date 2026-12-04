import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as agentRoute } from "@/app/api/agent/route";
import { POST as alertRoute } from "@/app/api/alert/route";
import { POST as confirmRoute } from "@/app/api/auth/confirm/route";
import { POST as deleteRoute } from "@/app/api/auth/delete/route";
import { POST as forgotRoute } from "@/app/api/auth/forgot/route";
import { POST as loginRoute } from "@/app/api/auth/login/route";
import { POST as refreshRoute } from "@/app/api/auth/refresh/route";
import { POST as resendRoute } from "@/app/api/auth/resend/route";
import { POST as resetRoute } from "@/app/api/auth/reset/route";
import { POST as signupRoute } from "@/app/api/auth/signup/route";
import { POST as verifyRoute } from "@/app/api/auth/verify/route";
import { POST as parseRoute } from "@/app/api/parse/route";
import { GET as pullRoute } from "@/app/api/sync/pull/route";
import { checkCode, CODE_TTL_MS, hashCode } from "@/lib/server/codes";
import { setMailerForTests, type Mail } from "@/lib/server/mailer";
import { hashPassword, verifyPassword } from "@/lib/server/passwords";
import { memoryStore } from "@/lib/server/storeMemory";
import { setStoreForTests } from "@/lib/server/store";
import { REFRESH_COOKIE } from "@/lib/server/tokens";

beforeAll(() => {
  process.env.AUTH_JWT_SECRET = "test-secret-for-auth-tests-0123456789abcdef";
});

let mem: ReturnType<typeof memoryStore>;
let mails: Mail[];
let ip = 0;
beforeEach(() => {
  mem = memoryStore();
  setStoreForTests(mem.store);
  mails = [];
  setMailerForTests((m) => mails.push(m));
  ip++;
});
afterEach(() => {
  setStoreForTests(null);
  setMailerForTests(null);
  vi.useRealTimers();
});

const DEVICE = "0f1e2d3c-4b5a-4968-8776-655443322110";

function call(route: (r: Request) => Promise<Response>, body: unknown, headers: Record<string, string> = {}) {
  return route(
    new Request("http://x/api", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": `10.0.0.${ip}`, ...headers },
      body: JSON.stringify(body),
    }),
  );
}

function cookieOf(res: Response): string | null {
  const m = /onrecord_rt=([^;]*)/.exec(res.headers.get("set-cookie") ?? "");
  return m && m[1] ? decodeURIComponent(m[1]) : null;
}
const asCookie = (v: string) => ({ cookie: `${REFRESH_COOKIE}=${encodeURIComponent(v)}` });

async function signUpAndVerify(email = "ada@shop.test", password = "correct horse") {
  expect((await call(signupRoute, { email, password, consent: true })).status).toBe(200);
  const code = mails.filter((m) => m.kind === "verify").pop()!.code!;
  const res = await call(verifyRoute, { email, code, deviceId: DEVICE });
  expect(res.status).toBe(200);
  const body = await res.json();
  return { token: body.accessToken as string, cookie: cookieOf(res)!, body };
}

describe("passwords", () => {
  it("hash with a random salt and check in constant time", async () => {
    const a = await hashPassword("correct horse");
    const b = await hashPassword("correct horse");
    expect(a).not.toBe(b);
    expect(a.startsWith("scrypt$")).toBe(true);
    expect(a).not.toContain("correct horse");
    expect(await verifyPassword("correct horse", a)).toBe(true);
    expect(await verifyPassword("correct horsE", a)).toBe(false);
    expect(await verifyPassword("x", "garbage")).toBe(false);
  });
});

describe("codes", () => {
  it("expire after 15 minutes and allow 5 attempts", () => {
    const row = {
      id: "c",
      user_id: "u",
      purpose: "verify" as const,
      code_hash: hashCode("u", "verify", "123456"),
      expires_at: new Date(Date.now() + CODE_TTL_MS).toISOString(),
      used_at: null,
      attempts: 0,
      created_at: new Date().toISOString(),
    };
    expect(checkCode(row, "u", "123456")).toBe("ok");
    expect(checkCode(row, "u", "654321")).toBe("wrong");
    expect(checkCode(row, "u", "123456", Date.now() + CODE_TTL_MS + 1)).toBe("expired");
    expect(checkCode({ ...row, attempts: 5 }, "u", "123456")).toBe("too_many");
    expect(checkCode({ ...row, used_at: row.created_at }, "u", "123456")).toBe("expired");
  });

  it("sign-up stores only a hash, and a 6th guess is refused even with the right code", async () => {
    await call(signupRoute, { email: "ada@shop.test", password: "correct horse", consent: true });
    const code = mails[0].code!;
    expect([...mem.codes.values()][0].code_hash).not.toContain(code);
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 4; i++) {
      expect((await (await call(verifyRoute, { email: "ada@shop.test", code: wrong })).json()).error).toBe("code_wrong");
    }
    expect((await (await call(verifyRoute, { email: "ada@shop.test", code: wrong })).json()).error).toBe("code_too_many");
    expect((await (await call(verifyRoute, { email: "ada@shop.test", code })).json()).error).toBe("code_too_many");
  });

  it("a new code needs a 60-second wait", async () => {
    await call(signupRoute, { email: "ada@shop.test", password: "correct horse", consent: true });
    const again = await call(resendRoute, { email: "ada@shop.test", purpose: "verify" });
    expect(again.status).toBe(429);
    expect((await again.json()).error).toBe("cooldown");
    expect(mails).toHaveLength(1);
  });
});

describe("sign up, verify, log in", () => {
  it("needs consent and an 8-character password", async () => {
    expect((await (await call(signupRoute, { email: "a@b.co", password: "correct horse", consent: false })).json()).error).toBe("consent_required");
    expect((await (await call(signupRoute, { email: "a@b.co", password: "short", consent: true })).json()).error).toBe("weak_password");
  });

  it("verifying logs in and sets an httpOnly, SameSite refresh cookie", async () => {
    expect((await call(signupRoute, { email: "Ada@Shop.test", password: "correct horse", consent: true })).status).toBe(200);
    const res = await call(verifyRoute, { email: "ada@shop.test", code: mails[0].code, deviceId: DEVICE });
    const body = await res.json();
    expect(body.firstTime).toBe(true);
    expect(body.user.email).toBe("ada@shop.test");
    const set = res.headers.get("set-cookie")!;
    expect(set).toContain("HttpOnly");
    expect(set).toContain("SameSite=Strict");
    expect(set).toContain("Path=/api/auth");
    expect(JSON.stringify(body)).not.toContain(cookieOf(res)!);
  });

  it("signing up with an email that already has an account looks the same", async () => {
    await signUpAndVerify();
    const res = await call(signupRoute, { email: "ada@shop.test", password: "another one", consent: true });
    expect(res.status).toBe(200);
    expect(mails.pop()!.kind).toBe("already_registered");
  });

  it("an unknown email and a wrong password get the same answer", async () => {
    await signUpAndVerify();
    const wrong = await call(loginRoute, { email: "ada@shop.test", password: "wrong password" });
    const unknown = await call(loginRoute, { email: "nobody@shop.test", password: "wrong password" });
    expect(wrong.status).toBe(unknown.status);
    expect(await wrong.json()).toEqual(await unknown.json());
  });

  it("locks for 15 minutes after 5 failures, for known and unknown emails alike", async () => {
    await signUpAndVerify();
    const known: string[] = [];
    const unknown: string[] = [];
    for (let i = 0; i < 5; i++) {
      known.push((await (await call(loginRoute, { email: "ada@shop.test", password: "nope nope" })).json()).error);
      unknown.push((await (await call(loginRoute, { email: "ghost@shop.test", password: "nope nope" })).json()).error);
    }
    expect(known).toEqual(["invalid_login", "invalid_login", "invalid_login", "invalid_login", "locked"]);
    expect(unknown).toEqual(known);
    // Even the right password waits out the lock.
    expect((await (await call(loginRoute, { email: "ada@shop.test", password: "correct horse" })).json()).error).toBe("locked");
    const u = [...mem.users.values()][0];
    mem.users.set(u.id, { ...u, locked_until: new Date(Date.now() - 1).toISOString() });
    expect((await call(loginRoute, { email: "ada@shop.test", password: "correct horse" })).status).toBe(200);
  });

  it("rate-limits log-in attempts by IP", async () => {
    let last = 0;
    for (let i = 0; i < 31; i++) last = (await call(loginRoute, { email: `x${i}@shop.test`, password: "whatever1" })).status;
    expect(last).toBe(429);
  });
});

describe("refresh tokens", () => {
  it("rotate on every use, and reusing an old one ends the whole family", async () => {
    const { cookie: first } = await signUpAndVerify();
    const r1 = await call(refreshRoute, { deviceId: DEVICE }, asCookie(first));
    expect(r1.status).toBe(200);
    const second = cookieOf(r1)!;
    expect(second).not.toBe(first);
    expect((await r1.json()).accessToken).toBeTruthy();

    // Someone replays the first (already rotated) token.
    const replay = await call(refreshRoute, {}, asCookie(first));
    expect(replay.status).toBe(401);
    expect((await replay.json()).error).toBe("session_ended");
    // …which also kills the legitimate newer token.
    expect((await call(refreshRoute, {}, asCookie(second))).status).toBe(401);
  });

  it("resetting the password revokes every refresh token", async () => {
    const { cookie } = await signUpAndVerify();
    await call(forgotRoute, { email: "ada@shop.test" });
    const code = mails.filter((m) => m.kind === "reset").pop()!.code!;
    const res = await call(resetRoute, { email: "ada@shop.test", code, password: "a new password", deviceId: DEVICE });
    expect(res.status).toBe(200);
    expect((await call(refreshRoute, {}, asCookie(cookie))).status).toBe(401);
    expect((await call(loginRoute, { email: "ada@shop.test", password: "a new password" })).status).toBe(200);
  });

  it("forgot password answers the same for unknown emails", async () => {
    const res = await call(forgotRoute, { email: "ghost@shop.test" });
    expect(res.status).toBe(200);
    expect(mails).toHaveLength(0);
  });
});

describe("protected routes", () => {
  it("refuse a missing or bad token", async () => {
    for (const route of [agentRoute, parseRoute, alertRoute]) {
      expect((await call(route, { text: "hi" })).status).toBe(401);
      expect((await call(route, { text: "hi" }, { authorization: "Bearer not-a-token" })).status).toBe(401);
    }
    expect((await pullRoute(new Request("http://x/api/sync/pull?store=orders"))).status).toBe(401);
    expect((await call(deleteRoute, { password: "x" })).status).toBe(401);
  });

  it("confirming the password changes nothing and needs a sign-in", async () => {
    expect((await call(confirmRoute, { password: "x" })).status).toBe(401);
    const { token } = await signUpAndVerify();
    const auth = { authorization: `Bearer ${token}` };
    expect((await (await call(confirmRoute, { password: "wrong one" }, auth)).json()).error).toBe("wrong_password");
    expect((await call(confirmRoute, { password: "" }, auth)).status).toBe(401);
    expect((await call(confirmRoute, { password: "correct horse" }, auth)).status).toBe(200);
    expect(mem.users.size).toBe(1); // nothing was removed or changed
  });

  it("delete my account needs the password and removes everything", async () => {
    const { token } = await signUpAndVerify();
    const userId = [...mem.users.values()][0].id;
    mem.sync.set(`${userId}|orders|X`, { id: "X", data: {}, version: 1, device_id: null, updated_at: "", deleted_at: null });
    const auth = { authorization: `Bearer ${token}` };
    expect((await (await call(deleteRoute, { password: "wrong one" }, auth)).json()).error).toBe("wrong_password");
    expect((await call(deleteRoute, { password: "correct horse" }, auth)).status).toBe(200);
    expect(mem.users.size).toBe(0);
    expect(mem.tokens.size).toBe(0);
    expect(mem.sync.size).toBe(0);
  });
});
