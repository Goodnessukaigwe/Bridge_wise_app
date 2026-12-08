import type { ProductPhoto, Sku } from "@/types/bridgewise";

/**
 * Product photos. A product keeps up to three, shared by all its types: the
 * same list is written to every record of the product. `photos_at` says which
 * copy is newest, so a type added or moved in later never brings back old ones.
 */
export const MAX_PHOTOS = 3;
/** Longest side after shrinking, and the largest file the server accepts. */
export const PHOTO_MAX_SIDE = 1080;
export const PHOTO_MAX_BYTES = 600_000;
export const PHOTO_ID_RE = /^[A-Za-z0-9_-]{16,40}$/;

export function groupPhotos(items: Pick<Sku, "photos" | "photos_at">[]): ProductPhoto[] {
  let best: ProductPhoto[] = [];
  let at = -1;
  for (const s of items) {
    if (s.photos && (s.photos_at ?? 0) > at) {
      best = s.photos;
      at = s.photos_at ?? 0;
    }
  }
  return best.slice(0, MAX_PHOTOS);
}
