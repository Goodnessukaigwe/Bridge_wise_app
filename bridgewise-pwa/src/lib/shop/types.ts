/**
 * The shop link: what the phone publishes, what the server keeps, what a
 * buyer sees. Cost prices, stock counts, profit and product ids that belong to
 * the vendor's phone never appear in the buyer shapes.
 */

/** Phone to server: the public part of each product. */
export type PublishType = { sku_id: string; label: string; price: number | null; sold_out: boolean };
export type PublishItem = {
  sku_id: string;
  name: string;
  price: number | null;
  sold_out: boolean;
  /** Products with types list the types; the product itself is then not ordered. */
  types?: PublishType[];
  /** Web addresses of the vendor's uploaded photos, cover first. */
  photos?: string[];
};

/** Kept on the server (storefronts.items). `sku_id` is private. */
export type StoredType = PublishType & { ref: string };
export type StoredItem = {
  ref: string;
  sku_id: string;
  name: string;
  price: number | null;
  sold_out: boolean;
  types?: StoredType[];
  photos?: string[];
};

/** Server to buyer. Opaque refs only. */
export type PublicType = { ref: string; label: string; price: number | null; sold_out: boolean };
export type PublicItem = {
  ref: string;
  name: string;
  price: number | null;
  sold_out: boolean;
  types?: PublicType[];
  photos?: string[];
};
/** Where to pay. Only accounts the vendor switched on for the shop link ever get here. */
export type PublicAccount = { bank: string; number: string; name: string };
/**
 * What the shop gave about itself. These are the shop's own words: OnRecord has not checked them.
 * `email_confirmed` is true only when the vendor's sign-up code was entered. The email address is never sent.
 */
export type PublicAbout = { area: string; landmark: string; link: string; email_confirmed: boolean };
/**
 * The shop page. It says only WHETHER the shop has payment details (`has_pay`).
 * The accounts themselves are not in the page or in this data: the buyer's phone
 * asks for them in a separate call after the 'Before you pay' step.
 */
export type PublicShop = { business_name: string; whatsapp_number: string; items: PublicItem[]; has_pay: boolean; about: PublicAbout | null };

/** What the phone publishes about the shop's details. `show` is the vendor's display switch. */
export type ShopInfo = { show: boolean; area: string; landmark: string; link: string };

/** Buyer to server. */
export type OrderRequest = {
  name: string;
  phone?: string;
  note?: string;
  lines: { ref: string; qty: number }[];
  /** A hidden field real people never fill in. */
  website?: string;
};

/** Kept on the server (buyer_orders.items) and handed to the vendor's app. */
export type BuyerLine = {
  /** The vendor's own product id, so the app can link the line. Empty if unknown. */
  product_id: string;
  name: string;
  type: string | null;
  quantity: number;
  unit_price: number | null;
};

export type BuyerOrder = {
  id: string;
  user_id: string;
  code: string;
  buyer_name: string;
  buyer_phone: string;
  delivery_note: string;
  items: BuyerLine[];
  total: number;
  created_at: string;
  imported_at: string | null;
  ip_hash: string;
};

/** What the vendor's app downloads. */
export type InboxOrder = Pick<BuyerOrder, "id" | "code" | "buyer_name" | "buyer_phone" | "delivery_note" | "items" | "total" | "created_at">;

export type Storefront = {
  user_id: string;
  slug: string;
  enabled: boolean;
  business_name: string;
  whatsapp_number: string;
  items: StoredItem[];
  /** Payment accounts shown to buyers. Missing on rows made before this feature. */
  pay_accounts?: PublicAccount[];
  shop_info?: ShopInfo;
  email_backup: boolean;
  updated_at: string;
  rotated_at: string;
  created_at: string;
};

/** A buyer's report about a shop. Only stored; there is no admin screen. */
export type ShopReport = {
  id: string;
  /** The vendor whose link was reported. */
  user_id: string;
  reason: string;
  note: string;
  /** Optional: how the buyer can be reached. */
  contact: string;
  ip_hash: string;
  created_at: string;
};

export type PushSub = {
  id?: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  device_id: string | null;
  created_at?: string;
  last_success_at?: string | null;
};
