import { fail, ok, readJson, serverReady, verifyAuth } from "@/lib/server/http";
import { ack } from "@/lib/server/shopService";
import { getStore } from "@/lib/server/store";

export const runtime = "nodejs";

/** The app says it has these orders. Safe to send again. */
export async function POST(request: Request) {
  const who = await verifyAuth(request);
  if (!who) return fail("auth_required", 401);
  if (!serverReady()) return fail("unavailable", 503);
  const body = await readJson<{ ids?: unknown }>(request, 8_000);
  if (!body) return fail("bad_request", 400);
  try {
    return ok({ ok: true, acked: await ack(await getStore(), who.userId, body.ids) });
  } catch (e) {
    console.error("shop_ack_failed", e instanceof Error ? e.message.slice(0, 40) : "unknown");
    return fail("unavailable", 503);
  }
}
