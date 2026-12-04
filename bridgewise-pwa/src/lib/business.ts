/** Vendor business details for receipts. Kept in localStorage for instant reads and mirrored to the synced business_profile store. */

import { db } from "@/lib/db/dexie";
import { normalisePay, type PaySettings } from "@/lib/pay/accounts";
import { normaliseIdentity, type ShopIdentity } from "@/lib/pay/identity";

const KEY = "onrecord_business";
/** Fired on window when business details change (including from sync). */
export const BUSINESS_EVENT = "onrecord-business";

export type Business = {
  name: string;
  phone: string;
  /** PNG data URL, about 256px on its longest side. */
  logo?: string;
  logoW?: number;
  logoH?: number;
  /** Where customers should pay. Saved with the business details, so it syncs like them. */
  pay?: PaySettings;
  /** Shop details for buyers: area and city, landmark, link and the display switch. */
  shop?: ShopIdentity;
};

export function loadBusiness(): Business | null {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return null;
    const b = JSON.parse(raw) as Partial<Business>;
    if (!b || typeof b !== "object") return null;
    const name = typeof b.name === "string" ? b.name : "";
    const phone = typeof b.phone === "string" ? b.phone : "";
    // Every detail is optional, but an empty record is the same as none.
    const pay = b.pay ? normalisePay(b.pay) : undefined;
    const shop = b.shop ? normaliseIdentity(b.shop) : undefined;
    if (!name.trim() && !phone.trim() && typeof b.logo !== "string" && !(pay && pay.accounts.length > 0) && !shop?.area) return null;
    return {
      name,
      phone: typeof b.phone === "string" ? b.phone : "",
      logo: typeof b.logo === "string" ? b.logo : undefined,
      logoW: b.logoW,
      logoH: b.logoH,
      ...(pay ? { pay } : {}),
      ...(shop ? { shop } : {}),
    };
  } catch {
    return null;
  }
}

/** Writes this phone's copy only (used when business details arrive from sync). */
export function storeBusinessLocal(b: Business): boolean {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(b));
    window.dispatchEvent(new Event(BUSINESS_EVENT));
    return true;
  } catch {
    return false;
  }
}

/** Saves on this phone and queues it for sync to the vendor's other phones. */
export function saveBusiness(b: Business): boolean {
  if (!storeBusinessLocal(b)) return false;
  void db.business_profile
    .put({ id: "business", name: b.name, phone: b.phone, logo: b.logo, logoW: b.logoW, logoH: b.logoH, ...(b.pay ? { pay: b.pay } : {}), ...(b.shop ? { shop: b.shop } : {}) })
    .catch(() => {});
  return true;
}

/** Saves where customers should pay, keeping the rest of the business details as they are. */
export function savePay(pay: PaySettings): boolean {
  const cur = loadBusiness() ?? { name: "", phone: "" };
  return saveBusiness({ ...cur, pay: normalisePay(pay) });
}

/** Resize an image file so its longest side is about 256px. Returns a PNG data URL. */
export async function resizeLogo(
  file: File,
): Promise<{ dataUrl: string; w: number; h: number }> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 256 / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no canvas");
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  return { dataUrl: canvas.toDataURL("image/png"), w, h };
}
