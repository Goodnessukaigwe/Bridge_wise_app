import { createHmac, randomBytes } from "node:crypto";
import { nigerianMobile, normaliseLink } from "@/lib/pay/identity";
import { REPORT_REASONS, SHOP } from "@/lib/shop/config";
import type {
  BuyerLine,
  InboxOrder,
  OrderRequest,
  PublicAbout,
  PublicAccount,
  PublicItem,
  ShopInfo,
  PublicShop,
  Storefront,
  StoredItem,
  StoredType,
} from "@/lib/shop/types";
import { cleanPhotoUrls } from "@/lib/server/photoService";
import type { ServerStore } from "@/lib/server/store";
import { normalisePhone } from "@/lib/whatsapp";

/**
 * The shop link, on the server. Every function takes the store, so tests run
 * it against the in-memory copy. Buyers are anonymous: nothing here trusts a
 * price, a total or an id from a buyer, and nothing here logs what they typed.
 */

function secret(): string {
  const s = process.env.AUTH_JWT_SECRET?.trim();
  if (!s) throw new Error("secret_missing");
  return s;
}

/** A long random link name from a secure source. Never the business name. */
export function newSlug(): string {
  return randomBytes(24).toString("base64url"); // 32 characters
}

/** An opaque id a buyer can send back. It cannot be turned into the product id. */
export function refFor(userId: string, key: string): string {
  return createHmac("sha256", secret()).update(`ref|${userId}|${key}`).digest("base64url").slice(0, 12);
}

/** A hash of the IP address. The address itself is never stored. */
export function hashIp(ip: string): string {
  return createHmac("sha256", secret()).update(`ip|${ip}`).digest("hex").slice(0, 32);
}

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0, O, 1, I

function randomCode(): string {
  const b = randomBytes(4);
  return Array.from(b, (x) => CODE_ALPHABET[x % CODE_ALPHABET.length]).join("");
}

// ── Cleaning what people type ────────────────────────────────────────────────

const CONTROL = new RegExp("[\\u0000-\\u001F\\u007F-\\u009F\\u2028\\u2029\\u200B-\\u200F\\u202A-\\u202E\\u2066-\\u2069]", "g");

/** One short line: no control characters, no line breaks, no angle brackets, trimmed. */
export function oneLine(raw: unknown, max: number): string {
  if (typeof raw !== "string") return "";
  return raw.normalize("NFKC").replace(CONTROL, " ").replace(/[<>]/g, "").replace(/\s+/g, " ").trim().slice(0, max);
}

const money = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1e9 ? Math.round(v) : null;

// ── Publishing (vendor) ──────────────────────────────────────────────────────

export type PublishInput = {
  enabled?: unknown;
  business_name?: unknown;
  whatsapp_number?: unknown;
  email_backup?: unknown;
  items?: unknown;
  /** The accounts to show buyers. The phone only sends the ones switched on. */
  pay_accounts?: unknown;
  /** Shop details for buyers: { show, area, landmark, link }. */
  shop_info?: unknown;
};

export type PublishResult =
  | { ok: true; slug: string; enabled: boolean; updated_at: string }
  | { ok: false; error: "whatsapp_needed" | "bad_items" };

function cleanItems(store: ServerStore, userId: string, raw: unknown): StoredItem[] | null {
  if (!Array.isArray(raw) || raw.length > SHOP.maxItems) return null;
  const out: StoredItem[] = [];
  const seen = new Set<string>();
  for (const r of raw as Record<string, unknown>[]) {
    if (!r || typeof r !== "object") return null;
    const sku = typeof r.sku_id === "string" ? r.sku_id.slice(0, 200) : "";
    const name = oneLine(r.name, SHOP.itemNameMax);
    if (!sku || !name || seen.has(sku)) continue;
    seen.add(sku);
    const typesRaw = Array.isArray(r.types) ? (r.types as Record<string, unknown>[]).slice(0, SHOP.maxTypes) : [];
    const types = typesRaw
      .map((t) => {
        const tsku = typeof t?.sku_id === "string" ? t.sku_id.slice(0, 200) : "";
        const label = oneLine(t?.label, SHOP.itemNameMax);
        if (!tsku || !label) return null;
        return { ref: refFor(userId, `sku|${tsku}`), sku_id: tsku, label, price: money(t.price), sold_out: t.sold_out === true };
      })
      .filter((t): t is NonNullable<typeof t> => t !== null);
    const photos = cleanPhotoUrls(store, userId, r.photos);
    out.push({
      ref: refFor(userId, `item|${sku}`),
      sku_id: sku,
      name,
      price: money(r.price),
      sold_out: r.sold_out === true,
      ...(types.length > 0 ? { types } : {}),
      ...(photos.length > 0 ? { photos } : {}),
    });
  }
  return out;
}

/** Up to three accounts, each field one short line. Numbers keep digits only. */
export function cleanPayAccounts(raw: unknown): PublicAccount[] | null {
  if (!Array.isArray(raw) || raw.length > 10) return null;
  const out: PublicAccount[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    if (!r || typeof r !== "object") continue;
    const number = typeof r.number === "string" ? r.number.replace(/\D/g, "").slice(0, 20) : "";
    const name = oneLine(r.name, 60);
    const bank = oneLine(r.bank, 40);
    if (!number && !name) continue;
    out.push({ bank, number, name });
    if (out.length === 3) break;
  }
  return out;
}

/** The shop details a vendor chose to show. The link must be a plain web address. */
export function cleanShopInfo(raw: unknown): ShopInfo | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  return {
    show: r.show === true,
    area: oneLine(r.area, 80),
    landmark: oneLine(r.landmark, 80),
    link: normaliseLink(typeof r.link === "string" ? r.link : "") ?? "",
  };
}

export async function publishShop(store: ServerStore, userId: string, input: PublishInput): Promise<PublishResult> {
  const existing = await store.shop.get(userId);
  const whatsapp =
    input.whatsapp_number !== undefined
      ? normalisePhone(typeof input.whatsapp_number === "string" ? input.whatsapp_number : "") ?? ""
      : (existing?.whatsapp_number ?? "");
  const enabled = typeof input.enabled === "boolean" ? input.enabled : (existing?.enabled ?? false);
  // The WhatsApp number is the only required thing, and only to turn the link on.
  if (enabled && !whatsapp) return { ok: false, error: "whatsapp_needed" };

  const patch: Parameters<ServerStore["shop"]["save"]>[2] = { enabled, whatsapp_number: whatsapp };
  if (input.business_name !== undefined) patch.business_name = oneLine(input.business_name, SHOP.businessNameMax);
  if (typeof input.email_backup === "boolean") patch.email_backup = input.email_backup;
  if (input.items !== undefined) {
    const items = cleanItems(store, userId, input.items);
    if (!items) return { ok: false, error: "bad_items" };
    patch.items = items;
  }
  if (input.pay_accounts !== undefined) {
    const pay = cleanPayAccounts(input.pay_accounts);
    if (!pay) return { ok: false, error: "bad_items" };
    patch.pay_accounts = pay;
  }
  if (input.shop_info !== undefined) {
    const info = cleanShopInfo(input.shop_info);
    if (!info) return { ok: false, error: "bad_items" };
    patch.shop_info = info;
  }
  const row = await store.shop.save(userId, existing?.slug ?? newSlug(), patch);
  return { ok: true, slug: row.slug, enabled: row.enabled, updated_at: row.updated_at };
}

/** Names that would clash with a page of the app, or that look official. */
const RESERVED = new Set([
  "api", "s", "privacy", "terms", "share-target", "admin", "support", "help", "login", "signup", "app", "shop", "store",
  "onrecord", "bridgewise", "www", "mail", "static", "assets", "icons", "fonts", "manifest", "sw", "workbox", "favicon",
]);

export type NameResult = { ok: true; slug: string } | { ok: false; error: "bad_name" | "reserved" | "taken" | "no_link" };

/** The shop's own link name, such as goodyshop. 3 to 30 letters, numbers or single dashes. Not case sensitive. */
export async function setShopName(store: ServerStore, userId: string, raw: unknown): Promise<NameResult> {
  if (typeof raw !== "string") return { ok: false, error: "bad_name" };
  const name = raw.trim().toLowerCase();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || name.length < 3 || name.length > 30) return { ok: false, error: "bad_name" };
  if (RESERVED.has(name)) return { ok: false, error: "reserved" };
  const mine = await store.shop.get(userId);
  if (!mine) return { ok: false, error: "no_link" };
  if (mine.slug === name) return { ok: true, slug: name };
  if (await store.shop.bySlug(name)) return { ok: false, error: "taken" };
  try {
    const row = await store.shop.rotate(userId, name);
    return row ? { ok: true, slug: row.slug } : { ok: false, error: "no_link" };
  } catch (e) {
    // Someone took it between the check and the save: the database refuses a second copy.
    if (e instanceof Error && /_23505$/.test(e.message)) return { ok: false, error: "taken" };
    throw e;
  }
}

export async function rotateSlug(store: ServerStore, userId: string): Promise<{ slug: string } | null> {
  const row = await store.shop.rotate(userId, newSlug());
  return row ? { slug: row.slug } : null;
}

export async function shopStatus(store: ServerStore, userId: string) {
  const row = await store.shop.get(userId);
  if (!row) return { exists: false as const };
  return {
    exists: true as const,
    slug: row.slug,
    enabled: row.enabled,
    whatsapp_number: row.whatsapp_number,
    email_backup: row.email_backup,
    updated_at: row.updated_at,
    rotated_at: row.rotated_at,
    item_count: row.items.length,
    order_count: await store.buyerOrders.count(userId),
  };
}

// ── The public view (buyer) ──────────────────────────────────────────────────

const SLUG_OK = /^[A-Za-z0-9_-]{3,64}$/;

function toPublic(items: StoredItem[]): PublicItem[] {
  return items.map((i) => ({
    ref: i.ref,
    name: i.name,
    price: i.price,
    ...(i.photos ? { photos: i.photos } : {}),
    sold_out: i.sold_out || (!!i.types && i.types.every((t) => t.sold_out)),
    ...(i.types
      ? { types: i.types.map((t) => ({ ref: t.ref, label: t.label, price: t.price, sold_out: t.sold_out })) }
      : {}),
  }));
}

/** An unknown, paused or replaced link all give the same answer: null. */
export async function publicShop(store: ServerStore, slug: string): Promise<PublicShop | null> {
  if (!SLUG_OK.test(slug)) return null;
  const row = await store.shop.bySlug(slug);
  if (!row || !row.enabled) return null;
  // The shop's own words, shown only when the vendor switched display on and filled in the basics.
  // Bank details are held back unless that is so, even if a phone sent them. The email address is never included.
  const info = row.shop_info;
  const complete = !!info && info.show && !!row.business_name.trim() && !!nigerianMobile(row.whatsapp_number) && !!info.area.trim();
  let about: PublicAbout | null = null;
  if (complete && info) {
    const owner = await store.users.byId(row.user_id).catch(() => null);
    about = { area: info.area, landmark: info.landmark, link: info.link, email_confirmed: !!owner?.email_verified_at };
  }
  return {
    business_name: row.business_name,
    whatsapp_number: row.whatsapp_number,
    items: toPublic(row.items),
    has_pay: !!about && (row.pay_accounts ?? []).length > 0,
    about,
  };
}

/**
 * The shop's bank details, handed out only when asked for (after the buyer's
 * 'Before you pay' step), so they are not in the page itself. They are still
 * public to anyone who has the link and asks: this is a prompt, not a lock.
 * Held back unless the shop details are complete and switched on for display.
 */
export async function publicPay(store: ServerStore, slug: string): Promise<PublicAccount[] | null> {
  if (!SLUG_OK.test(slug)) return null;
  const row = await store.shop.bySlug(slug);
  if (!row || !row.enabled) return null;
  const info = row.shop_info;
  const complete = !!info && info.show && !!row.business_name.trim() && !!nigerianMobile(row.whatsapp_number) && !!info.area.trim();
  if (!complete) return [];
  return (row.pay_accounts ?? []).map((a) => ({ bank: a.bank, number: a.number, name: a.name }));
}

// ── Placing an order (buyer) ─────────────────────────────────────────────────

export type OrderResult =
  | { ok: true; code: string; total: number; lines: { name: string; type: string | null; quantity: number; unit_price: number | null }[]; whatsapp_number: string }
  | { ok: false; error: "not_available" | "throttled" | "bad_request" | "sold_out"; sold_out?: string[]; field?: "name" | "lines" };

export type Notifier = (userId: string, summary: { code: string; buyer_name: string; count: number }) => Promise<void>;

/** Finds the line a buyer's ref points at, by the published list only. */
function findLine(items: StoredItem[], ref: string): { item: StoredItem; type: StoredType | null } | null {
  for (const item of items) {
    if (item.types && item.types.length > 0) {
      const t = item.types.find((x) => x.ref === ref);
      if (t) return { item, type: t };
    } else if (item.ref === ref) {
      return { item, type: null };
    }
  }
  return null;
}

export async function placeOrder(
  store: ServerStore,
  slug: string,
  body: unknown,
  ip: string,
  notify?: Notifier,
): Promise<OrderResult> {
  if (!SLUG_OK.test(slug)) return { ok: false, error: "not_available" };
  const ipKey = hashIp(ip);
  // Count the attempt first, so rejected requests also use up the allowance.
  if (!(await store.hitRateLimit(`shop:ip:${ipKey}:${slug.slice(0, 12)}`, SHOP.ipOrders.limit, SHOP.ipOrders.windowSeconds))) {
    return { ok: false, error: "throttled" };
  }
  const shop = await store.shop.bySlug(slug);
  if (!shop || !shop.enabled) return { ok: false, error: "not_available" };
  if (!(await store.hitRateLimit(`shop:link:${shop.user_id}`, SHOP.linkOrdersPerDay.limit, SHOP.linkOrdersPerDay.windowSeconds))) {
    return { ok: false, error: "throttled" };
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "bad_request" };
  const b = body as Partial<OrderRequest>;

  // The hidden field. A real person never fills it in. Pretend it worked.
  if (typeof b.website === "string" && b.website.trim() !== "") {
    return { ok: true, code: randomCode(), total: 0, lines: [], whatsapp_number: shop.whatsapp_number };
  }

  const name = oneLine(b.name, SHOP.nameMax);
  if (!name) return { ok: false, error: "bad_request", field: "name" };
  const phoneRaw = oneLine(b.phone, SHOP.phoneMax);
  const phone = phoneRaw ? (normalisePhone(phoneRaw) ?? phoneRaw.replace(/[^\d+]/g, "").slice(0, SHOP.phoneMax)) : "";
  const note = oneLine(b.note, SHOP.noteMax);

  if (!Array.isArray(b.lines) || b.lines.length === 0 || b.lines.length > SHOP.maxLines) {
    return { ok: false, error: "bad_request", field: "lines" };
  }
  const lines: BuyerLine[] = [];
  const soldOut: string[] = [];
  const merged = new Map<string, number>();
  for (const l of b.lines as Record<string, unknown>[]) {
    const ref = typeof l?.ref === "string" ? l.ref.slice(0, 40) : "";
    const qty = l?.qty;
    if (!ref || typeof qty !== "number" || !Number.isInteger(qty) || qty < SHOP.minQty || qty > SHOP.maxQty) {
      return { ok: false, error: "bad_request", field: "lines" };
    }
    merged.set(ref, Math.min(SHOP.maxQty, (merged.get(ref) ?? 0) + qty));
  }
  for (const [ref, quantity] of merged) {
    // Name, type and price come from the published list. Anything the buyer sent is ignored.
    const hit = findLine(shop.items, ref);
    if (!hit) return { ok: false, error: "bad_request", field: "lines" };
    const { item, type } = hit;
    const price = type ? type.price : item.price;
    const soldOutNow = type ? type.sold_out : item.sold_out;
    if (soldOutNow) {
      soldOut.push(type ? `${item.name} (${type.label})` : item.name);
      continue;
    }
    lines.push({
      product_id: type ? type.sku_id : item.sku_id,
      name: item.name,
      type: type ? type.label : null,
      quantity,
      unit_price: price,
    });
  }
  if (soldOut.length > 0) return { ok: false, error: "sold_out", sold_out: soldOut };

  const total = lines.reduce((s, l) => s + (l.unit_price ?? 0) * l.quantity, 0);

  let code = randomCode();
  for (let i = 0; i < 5 && (await store.buyerOrders.codeTaken(shop.user_id, code)); i += 1) code = randomCode();

  await store.buyerOrders.create({
    user_id: shop.user_id,
    code,
    buyer_name: name,
    buyer_phone: phone,
    delivery_note: note,
    items: lines,
    total,
    ip_hash: ipKey,
  });

  // A failed notification must never stop the order from being saved.
  if (notify) {
    try {
      await notify(shop.user_id, { code, buyer_name: name, count: lines.length });
    } catch {
      /* ignore */
    }
  }
  return {
    ok: true,
    code,
    total,
    lines: lines.map((l) => ({ name: l.name, type: l.type, quantity: l.quantity, unit_price: l.unit_price })),
    whatsapp_number: shop.whatsapp_number,
  };
}

// ── The inbox (vendor's app) ─────────────────────────────────────────────────

export async function inbox(store: ServerStore, userId: string): Promise<InboxOrder[]> {
  // Tidy up old received orders each time the app collects.
  await store.buyerOrders.purge(SHOP.keepImportedDays).catch(() => {});
  const rows = await store.buyerOrders.pending(userId, 50);
  return rows.map((r) => ({
    id: r.id,
    code: r.code,
    buyer_name: r.buyer_name,
    buyer_phone: r.buyer_phone,
    delivery_note: r.delivery_note,
    items: r.items,
    total: r.total,
    created_at: r.created_at,
  }));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function ack(store: ServerStore, userId: string, ids: unknown): Promise<number> {
  if (!Array.isArray(ids)) return 0;
  const clean = ids.filter((x): x is string => typeof x === "string" && UUID.test(x)).slice(0, 100);
  await store.buyerOrders.ack(userId, clean);
  return clean.length;
}

// ── Reports (buyer) ──────────────────────────────────────────────────────────

export type ReportResult = { ok: true } | { ok: false; error: "not_available" | "throttled" | "bad_request" };

/**
 * A buyer reports a shop. It is only stored: there is no admin screen. A hidden
 * field catches bots (they are told it worked and nothing is saved), and the
 * limits stop one person filling the table.
 */
export async function reportShop(store: ServerStore, slug: string, body: unknown, ip: string): Promise<ReportResult> {
  if (!SLUG_OK.test(slug)) return { ok: false, error: "not_available" };
  const ipKey = hashIp(ip);
  if (!(await store.hitRateLimit(`shop:report:ip:${ipKey}`, SHOP.reportIp.limit, SHOP.reportIp.windowSeconds))) return { ok: false, error: "throttled" };
  const shop = await store.shop.bySlug(slug);
  if (!shop || !shop.enabled) return { ok: false, error: "not_available" };
  if (!(await store.hitRateLimit(`shop:report:link:${shop.user_id}`, SHOP.reportLink.limit, SHOP.reportLink.windowSeconds))) return { ok: false, error: "throttled" };
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "bad_request" };
  const b = body as Record<string, unknown>;
  if (typeof b.website === "string" && b.website.trim() !== "") return { ok: true }; // a bot: say thanks, save nothing
  const reason = typeof b.reason === "string" ? b.reason : "";
  if (!(REPORT_REASONS as readonly string[]).includes(reason)) return { ok: false, error: "bad_request" };
  await store.reports.create({
    user_id: shop.user_id,
    reason,
    note: oneLine(b.note, SHOP.reportNoteMax),
    contact: oneLine(b.contact, SHOP.reportContactMax),
    ip_hash: ipKey,
  });
  return { ok: true };
}

export type { Storefront };
