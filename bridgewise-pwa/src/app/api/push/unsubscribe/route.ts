import { fail, ok, readJson, serverReady, verifyAuth } from "@/lib/server/http";
import { getStore } from "@/lib/server/store";

export const runtime = "nodejs";

/** Removes this phone's push address. Only the vendor's own can be removed. */
export async function POST(request: Request) {
  const who = await verifyAuth(request);
  if (!who) return fail("auth_required", 401);
  if (!serverReady()) return fail("unavailable", 503);
  const body = await readJson<{ endpoint?: unknown }>(request, 2_000);
  if (typeof body?.endpoint !== "string") return fail("bad_request", 400);
  try {
    await (await getStore()).push.remove(body.endpoint, who.userId);
    return ok();
  } catch {
    return fail("unavailable", 503);
  }
}
