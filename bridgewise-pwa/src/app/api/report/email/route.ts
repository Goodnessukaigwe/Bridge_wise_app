import { getStore } from "@/lib/server/store";
import { emailConfigured, sendMail } from "@/lib/server/mailer";
import { fail, ok, readJson, serverReady, verifyAuth } from "@/lib/server/http";

export const runtime = "nodejs";

const MAX_TEXT = 6000;
/** Three report emails an hour per account. */
const PER_USER_HOURLY = 3;

/**
 * POST { text } → emails the report to the signed-in account only.
 * The address comes from the login token, never from the request.
 */
export async function POST(request: Request) {
  const who = await verifyAuth(request);
  if (!who) return fail("auth_required", 401);
  if (!serverReady()) return fail("unavailable", 503);
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_TEXT + 500) return fail("too_large", 413);
  const body = await readJson<{ text?: unknown }>(request, MAX_TEXT + 500);
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (!text) return fail("bad_request", 400);
  if (text.length > MAX_TEXT) return fail("too_large", 413);
  if (!emailConfigured() && process.env.VITEST !== "true") return fail("unavailable", 503);

  try {
    const store = await getStore();
    if (!(await store.hitRateLimit(`report:email:${who.userId}`, PER_USER_HOURLY, 3600))) {
      return fail("throttled", 429);
    }
    const r = await sendMail(store, { to: who.email, kind: "report", body: text });
    if (!r.ok) return fail(r.reason === "limit" ? "throttled" : "unavailable", r.reason === "limit" ? 429 : 503);
    return ok();
  } catch (e) {
    console.error("report_email_failed", e instanceof Error ? e.message.slice(0, 60) : "unknown");
    return fail("unavailable", 503);
  }
}
