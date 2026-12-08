import { PHOTO_MAX_BYTES } from "@/lib/photos/model";
import { fail, ok, serverReady, verifyAuth } from "@/lib/server/http";
import { deletePhoto, savePhoto } from "@/lib/server/photoService";
import { getStore } from "@/lib/server/store";

export const runtime = "nodejs";

const idOf = (request: Request) => new URL(request.url).searchParams.get("id") ?? "";

/** POST ?id=… with a JPEG as the body → { url }. */
export async function POST(request: Request) {
  const who = await verifyAuth(request);
  if (!who) return fail("auth_required", 401);
  if (!serverReady()) return fail("unavailable", 503);
  if (Number(request.headers.get("content-length") ?? 0) > PHOTO_MAX_BYTES) return fail("photo_too_big", 413);
  try {
    const bytes = new Uint8Array(await request.arrayBuffer());
    const r = await savePhoto(await getStore(), who.userId, idOf(request), bytes);
    return r.ok ? ok({ ok: true, url: r.url }) : fail(r.error, r.status);
  } catch (e) {
    console.error("photo_save_failed", e instanceof Error ? e.message.slice(0, 40) : "unknown");
    return fail("unavailable", 503);
  }
}

/** DELETE ?id=… → removes one of this vendor's photos. */
export async function DELETE(request: Request) {
  const who = await verifyAuth(request);
  if (!who) return fail("auth_required", 401);
  if (!serverReady()) return fail("unavailable", 503);
  try {
    return (await deletePhoto(await getStore(), who.userId, idOf(request))) ? ok() : fail("bad_photo", 400);
  } catch (e) {
    console.error("photo_delete_failed", e instanceof Error ? e.message.slice(0, 40) : "unknown");
    return fail("unavailable", 503);
  }
}
