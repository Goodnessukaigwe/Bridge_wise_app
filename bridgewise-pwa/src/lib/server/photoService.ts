import { createHash } from "node:crypto";
import { MAX_PHOTOS, PHOTO_ID_RE, PHOTO_MAX_BYTES } from "@/lib/photos/model";
import { SHOP } from "@/lib/shop/config";
import type { ServerStore } from "@/lib/server/store";

/** Product photos online. Each vendor has one folder; the user id always comes from the login token. */

export function photoFolder(userId: string): string {
  return createHash("sha256").update(`photos|${userId}`).digest("hex").slice(0, 32);
}

const pathFor = (userId: string, id: string) => `${photoFolder(userId)}/${id}.jpg`;

export type PhotoResult = { ok: true; url: string } | { ok: false; error: "bad_photo" | "photo_too_big" | "photos_full" | "throttled"; status: number };

export async function savePhoto(store: ServerStore, userId: string, id: string, bytes: Uint8Array): Promise<PhotoResult> {
  if (!PHOTO_ID_RE.test(id)) return { ok: false, error: "bad_photo", status: 400 };
  if (bytes.length > PHOTO_MAX_BYTES) return { ok: false, error: "photo_too_big", status: 413 };
  // A JPEG starts with these three bytes. Nothing else is stored.
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return { ok: false, error: "bad_photo", status: 400 };
  if (!(await store.hitRateLimit(`shop:photo:${userId}`, SHOP.photoUploadsPerHour, 3600))) return { ok: false, error: "throttled", status: 429 };
  if ((await store.photos.count(photoFolder(userId))) >= SHOP.maxItems * MAX_PHOTOS) return { ok: false, error: "photos_full", status: 409 };
  const path = pathFor(userId, id);
  await store.photos.put(path, bytes);
  return { ok: true, url: store.photos.url(path) };
}

export async function deletePhoto(store: ServerStore, userId: string, id: string): Promise<boolean> {
  if (!PHOTO_ID_RE.test(id)) return false;
  await store.photos.remove([pathFor(userId, id)]);
  return true;
}

/** Keeps only addresses of this vendor's own photos, so a link can never show a picture from elsewhere. */
export function cleanPhotoUrls(store: ServerStore, userId: string, raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const prefix = store.photos.url(`${photoFolder(userId)}/`);
  return raw
    .filter((u): u is string => typeof u === "string" && u.startsWith(prefix) && /^[A-Za-z0-9_-]{16,40}\.jpg$/.test(u.slice(prefix.length)))
    .slice(0, MAX_PHOTOS);
}
