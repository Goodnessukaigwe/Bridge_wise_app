import { formatPhoneDisplay } from "@/lib/whatsapp";

/**
 * 'Shop details for buyers'. OnRecord cannot prove who a vendor is, so these are
 * only what the vendor typed. Nothing here is ever described as verified.
 */
export type ShopIdentity = {
  /** Area and city, for example 'Wuse 2, Abuja'. */
  area: string;
  /** Optional street or landmark. */
  landmark: string;
  /** Optional Instagram, Facebook or website link, as a full https address. */
  link: string;
  /** 'Show these details on my shop link'. Bank details can only show while this is on. */
  showOnLink: boolean;
};

export const EMPTY_IDENTITY: ShopIdentity = { area: "", landmark: "", link: "", showOnLink: true };

/*
 * FUTURE: phone verification.
 * Today the phone number is only checked for its FORMAT (a Nigerian mobile
 * number). Checking that the vendor really owns it needs a code sent by SMS or
 * WhatsApp, which costs money for every message, so it is not built yet.
 * When it is, add it here: send the code, check the reply, and store a
 * 'phone_confirmed' flag next to `showOnLink`. Until then no screen may say the
 * number is verified or confirmed.
 */
export const PHONE_CHECK = "format_only" as const;

/** A Nigerian mobile number in one format (234 and ten digits), or null. Format only: it does not prove the number is the vendor's. */
export function nigerianMobile(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let d = raw.replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("2340")) d = `234${d.slice(4)}`;
  if (/^0[789]\d{9}$/.test(d)) d = `234${d.slice(1)}`;
  else if (/^[789]\d{9}$/.test(d)) d = `234${d}`;
  return /^234[789]\d{9}$/.test(d) ? d : null;
}

/** A gentle hint about the number's format. Null when there is nothing to say. */
export function phoneProblem(raw: string): string | null {
  if (!raw.trim()) return null;
  return nigerianMobile(raw) ? null : "Use a Nigerian mobile number, like 0803 123 4567 or +234 803 123 4567.";
}

/** The number in one tidy format for saving: 0803 123 4567. Unchanged if it is not a Nigerian mobile number. */
export function tidyPhone(raw: string): string {
  const n = nigerianMobile(raw);
  return n ? formatPhoneDisplay(n) : raw.trim();
}

/** A full web address from what a vendor typed, or null if it does not look like one. Only http and https are ever allowed. */
export function normaliseLink(raw: string | null | undefined): string | null {
  let t = (raw ?? "").trim();
  if (!t) return null;
  if (/\s/.test(t) || t.length > 200) return null;
  if (t.startsWith("@")) t = `instagram.com/${t.slice(1)}`;
  if (/^[a-z][a-z0-9+.-]*:/i.test(t) && !/^https?:\/\//i.test(t)) return null; // javascript:, data:, mailto: and the like
  const withScheme = /^https?:\/\//i.test(t) ? t : `https://${t}`;
  try {
    const u = new URL(withScheme);
    if (!/^https?:$/.test(u.protocol) || !/^[^.]+(\.[^.]+)+$/.test(u.hostname)) return null;
    return u.toString();
  } catch {
    return null;
  }
}

export function normaliseIdentity(raw: unknown): ShopIdentity {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<ShopIdentity>;
  const line = (v: unknown, n: number) => (typeof v === "string" ? v.replace(/[<>]/g, "").replace(/\s+/g, " ").trim().slice(0, n) : "");
  return {
    area: line(r.area, 80),
    landmark: line(r.landmark, 80),
    link: normaliseLink(typeof r.link === "string" ? r.link : "") ?? "",
    showOnLink: r.showOnLink !== false,
  };
}

export type Missing = "name" | "phone" | "area";

/** What is still needed before a bank account can be saved. */
export function identityMissing(b: { name?: string; phone?: string; shop?: Partial<ShopIdentity> } | null | undefined): Missing[] {
  const out: Missing[] = [];
  if (!b?.name?.trim()) out.push("name");
  if (!nigerianMobile(b?.phone)) out.push("phone");
  if (!b?.shop?.area?.trim()) out.push("area");
  return out;
}

export const MISSING_WORDS: Record<Missing, string> = { name: "shop name", phone: "phone number", area: "area and city" };

/** Bank details may only appear on the shop link when the shop details are complete and switched on for display. */
export function mayShowBank(b: { name?: string; phone?: string; shop?: Partial<ShopIdentity> } | null | undefined): boolean {
  return identityMissing(b).length === 0 && b?.shop?.showOnLink !== false;
}

/** The part of the identity that goes on the shop link. Null when the vendor has display switched off. */
export type PublishedShopInfo = { show: boolean; area: string; landmark: string; link: string };
export function publishedShopInfo(b: { shop?: Partial<ShopIdentity> } | null | undefined): PublishedShopInfo {
  const s = normaliseIdentity(b?.shop);
  if (b?.shop?.showOnLink === false) return { show: false, area: "", landmark: "", link: "" };
  return { show: true, area: s.area, landmark: s.landmark, link: s.link };
}
