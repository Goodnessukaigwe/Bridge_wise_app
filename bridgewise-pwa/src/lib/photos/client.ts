import { authFetch, currentAccount } from "@/lib/auth/client";
import { db } from "@/lib/db/dexie";
import { groupPhotos, MAX_PHOTOS, PHOTO_MAX_BYTES, PHOTO_MAX_SIDE } from "@/lib/photos/model";
import { groupKey, isActive } from "@/lib/stock/model";
import type { ProductPhoto } from "@/types/bridgewise";

/**
 * The vendor's phone side of product photos. A photo is saved on the phone
 * first (so it works offline), then uploaded when there is a network. Only
 * then does it get a web address, which syncs and is published to buyers.
 */

/** Shrinks and re-saves as JPEG. This also drops the location and camera details inside the file. */
export async function shrinkPhoto(file: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const scale = Math.min(1, PHOTO_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no_canvas");
    ctx.fillStyle = "#fff"; // see-through parts become white, not black
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.8, 0.65, 0.5, 0.35]) {
      const out = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", quality));
      if (out && out.size <= PHOTO_MAX_BYTES) return out;
    }
    throw new Error("too_big");
  } finally {
    bitmap.close();
  }
}

export function newPhotoId(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

/** Changes one product's photo list and writes it to every record of the product. */
async function changePhotos(key: string, change: (current: ProductPhoto[]) => ProductPhoto[]): Promise<void> {
  await db.transaction("rw", db.inventory, async () => {
    const items = await db.inventory.filter((s) => isActive(s) && groupKey(s) === key).toArray();
    if (items.length === 0) return;
    const photos = change(groupPhotos(items)).slice(0, MAX_PHOTOS);
    const photos_at = Math.max(Date.now(), ...items.map((s) => (s.photos_at ?? 0) + 1));
    await db.inventory.bulkPut(items.map((s) => ({ ...s, photos, photos_at })));
  });
}

/** Adds already-shrunk photos, up to the limit. Returns how many were added. */
export async function addPhotos(key: string, blobs: Blob[]): Promise<number> {
  const rows = blobs.slice(0, MAX_PHOTOS).map((blob) => ({ id: newPhotoId(), blob, state: "upload" as const }));
  await db.photo_blobs.bulkAdd(rows);
  let added: string[] = [];
  await changePhotos(key, (current) => {
    added = rows.slice(0, MAX_PHOTOS - current.length).map((r) => r.id);
    return [...current, ...added.map((id) => ({ id }))];
  });
  await db.photo_blobs.bulkDelete(rows.map((r) => r.id).filter((id) => !added.includes(id)));
  return added.length;
}

export async function removePhoto(key: string, id: string): Promise<void> {
  await changePhotos(key, (current) => current.filter((p) => p.id !== id));
  const row = await db.photo_blobs.get(id);
  // Never uploaded: nothing to remove online.
  if (row?.state === "upload") await db.photo_blobs.delete(id);
  else await db.photo_blobs.put({ id, state: "delete" });
}

export async function makeCover(key: string, id: string): Promise<void> {
  await changePhotos(key, (current) => [...current.filter((p) => p.id === id), ...current.filter((p) => p.id !== id)]);
}

/** Writes the web address onto every record that lists this photo. False if none does any more. */
async function setPhotoUrl(id: string, url: string): Promise<boolean> {
  return db.transaction("rw", db.inventory, async () => {
    const using = await db.inventory.filter((s) => !!s.photos?.some((p) => p.id === id)).toArray();
    await db.inventory.bulkPut(using.map((s) => ({ ...s, photos: s.photos!.map((p) => (p.id === id ? { id, url } : p)) })));
    return using.length > 0;
  });
}

let running: Promise<void> | null = null;

async function run(): Promise<void> {
  if (!currentAccount() || (typeof navigator !== "undefined" && navigator.onLine === false)) return;
  const waiting = await db.photo_blobs.where("state").anyOf("upload", "delete").toArray();
  for (const row of waiting) {
    const path = `/api/store/photo?id=${encodeURIComponent(row.id)}`;
    if (row.state === "delete") {
      const res = await authFetch(path, { method: "DELETE" });
      if (!res.ok) return;
      await db.photo_blobs.delete(row.id);
      continue;
    }
    if (!row.blob) continue;
    const res = await authFetch(path, { method: "POST", headers: { "Content-Type": "image/jpeg" }, body: row.blob });
    if (res.status === 400 || res.status === 413) continue; // this one is refused; try the others
    if (!res.ok) return; // offline, signed out, busy or full: try again later
    const { url } = (await res.json()) as { url: string };
    // Removed while it was uploading: mark it so the online copy goes too.
    const used = await setPhotoUrl(row.id, url);
    const still = await db.photo_blobs.get(row.id);
    if (!used || !still) await db.photo_blobs.put({ id: row.id, state: "delete" });
    else await db.photo_blobs.put({ ...still, state: "done" });
  }
}

/** Sends waiting photos and removals. Safe to call often; a failure is tried again later. */
export function syncPhotos(): Promise<void> {
  running ??= run()
    .catch(() => {})
    .finally(() => {
      running = null;
    });
  return running;
}
