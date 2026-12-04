import { fail, ok, serverReady, verifyAuth } from "@/lib/server/http";
import { shopStatus } from "@/lib/server/shopService";
import { getStore } from "@/lib/server/store";

export const runtime = "nodejs";

/** The vendor's own link settings and how many orders have arrived. */
export async function GET(request: Request) {
  const who = await verifyAuth(request);
  if (!who) return fail("auth_required", 401);
  if (!serverReady()) return fail("unavailable", 503);
  try {
    return ok({ ok: true, ...(await shopStatus(await getStore(), who.userId)) });
  } catch (e) {
    console.error("shop_status_failed", e instanceof Error ? e.message.slice(0, 40) : "unknown");
    return fail("unavailable", 503);
  }
}
