import { authFetch, currentAccount } from "@/lib/auth/client";
import { loadBusiness } from "@/lib/business";
import { publicAccounts } from "@/lib/pay/accounts";
import { mayShowBank, publishedShopInfo } from "@/lib/pay/identity";
import { db } from "@/lib/db/dexie";
import { buildPublishItems, fingerprint } from "@/lib/shop/publish";

/** The vendor's phone side of the shop link: what is published, and talking to the server. */

export type ShopLocal = {
  enabled: boolean;
  slug: string | null;
  publishedAt: number | null;
  publishedFp: string | null;
  orderCount: number;
  emailBackup: boolean;
};

const EMPTY: ShopLocal = { enabled: false, slug: null, publishedAt: null, publishedFp: null, orderCount: 0, emailBackup: false };
const key = (u: string) => `onrecord_shop_${u}`;
export const SHOP_EVENT = "onrecord-shop";

export function loadShopLocal(): ShopLocal {
  const a = currentAccount();
  if (!a) return EMPTY;
  try {
    const raw = window.localStorage.getItem(key(a.userId));
    return raw ? { ...EMPTY, ...(JSON.parse(raw) as Partial<ShopLocal>) } : EMPTY;
  } catch {
    return EMPTY;
  }
}

export function saveShopLocal(patch: Partial<ShopLocal>): ShopLocal {
  const a = currentAccount();
  const next = { ...loadShopLocal(), ...patch };
  if (!a) return next;
  try {
    window.localStorage.setItem(key(a.userId), JSON.stringify(next));
  } catch {
    /* private mode: the screen still works for this visit */
  }
  window.dispatchEvent(new Event(SHOP_EVENT));
  return next;
}

export function shopUrl(slug: string): string {
  return `${window.location.origin}/${slug}`;
}

/** The list and settings as they are on this phone right now, with their fingerprint. */
export async function currentShopData() {
  const skus = await db.inventory.toArray();
  const items = buildPublishItems(skus);
  const b = loadBusiness();
  const business_name = b?.name.trim() ?? "";
  const whatsapp_number = b?.phone.trim() ?? "";
  // Bank details are published only when "Show on my shop link" is on for the accounts AND the
  // shop details are complete and switched on for display. The server checks this again.
  const pay_accounts = mayShowBank(b) ? publicAccounts(b?.pay) : [];
  const shop_info = publishedShopInfo(b);
  return {
    items,
    business_name,
    whatsapp_number,
    pay_accounts,
    shop_info,
    fp: fingerprint(items, `${business_name}|${whatsapp_number}|${JSON.stringify(pay_accounts)}|${JSON.stringify(shop_info)}`),
  };
}

export type PublishOutcome = { ok: true } | { ok: false; code: "whatsapp_needed" | "offline" | "auth" | "failed" };

/** Sends the shop list. `enabled` changes the switch; leave it out to just refresh the list. */
export async function publishShop(enabled?: boolean, extra: { email_backup?: boolean } = {}): Promise<PublishOutcome> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return { ok: false, code: "offline" };
  const data = await currentShopData();
  try {
    const res = await authFetch("/api/store/publish", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(enabled !== undefined ? { enabled } : {}),
        ...extra,
        business_name: data.business_name,
        whatsapp_number: data.whatsapp_number,
        items: data.items,
        pay_accounts: data.pay_accounts,
        shop_info: data.shop_info,
      }),
    });
    if (res.status === 401) return { ok: false, code: "auth" };
    if (res.status === 422) return { ok: false, code: "whatsapp_needed" };
    if (!res.ok) return { ok: false, code: "failed" };
    const j = (await res.json()) as { slug: string; enabled: boolean };
    saveShopLocal({
      enabled: j.enabled,
      slug: j.slug,
      publishedAt: Date.now(),
      publishedFp: data.fp,
      ...(extra.email_backup !== undefined ? { emailBackup: extra.email_backup } : {}),
    });
    return { ok: true };
  } catch {
    return { ok: false, code: "offline" };
  }
}

export async function fetchShopStatus(): Promise<ShopLocal | null> {
  try {
    const res = await authFetch("/api/store/me", { cache: "no-store" });
    if (!res.ok) return null;
    const j = (await res.json()) as { exists: boolean; enabled?: boolean; slug?: string; order_count?: number; email_backup?: boolean; updated_at?: string };
    if (!j.exists) return saveShopLocal({ ...EMPTY });
    const cur = loadShopLocal();
    return saveShopLocal({
      enabled: !!j.enabled,
      slug: j.slug ?? null,
      orderCount: j.order_count ?? 0,
      emailBackup: !!j.email_backup,
      publishedAt: j.updated_at ? Date.parse(j.updated_at) : cur.publishedAt,
    });
  } catch {
    return null;
  }
}

export type NameOutcome = "ok" | "taken" | "bad_name" | "reserved" | "failed";

/** Ask for the link name the vendor typed. "taken" means someone else already has it. */
export async function chooseShopName(name: string): Promise<NameOutcome> {
  try {
    const res = await authFetch("/api/store/name", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (res.ok) {
      const j = (await res.json()) as { slug: string };
      saveShopLocal({ slug: j.slug });
      return "ok";
    }
    const j = (await res.json().catch(() => ({}))) as { error?: string };
    return j.error === "taken" || j.error === "bad_name" || j.error === "reserved" ? j.error : "failed";
  } catch {
    return "failed";
  }
}

export async function rotateShopLink(): Promise<boolean> {
  try {
    const res = await authFetch("/api/store/rotate", { method: "POST" });
    if (!res.ok) return false;
    const j = (await res.json()) as { slug: string };
    saveShopLocal({ slug: j.slug });
    return true;
  } catch {
    return false;
  }
}
