/** Limits for the shop link. One place, so they are easy to change. */
export const SHOP = {
  maxItems: 300,
  maxTypes: 30,
  maxLines: 30,
  minQty: 1,
  maxQty: 99,
  nameMax: 80,
  phoneMax: 20,
  noteMax: 300,
  itemNameMax: 80,
  businessNameMax: 120,
  /** Orders from one IP address to one link. */
  ipOrders: { limit: 5, windowSeconds: 10 * 60 },
  /** Orders to one link, all buyers together. */
  linkOrdersPerDay: { limit: 100, windowSeconds: 24 * 60 * 60 },
  /** Page loads and list reads from one IP address. */
  ipReads: { limit: 120, windowSeconds: 10 * 60 },
  /** Largest order body accepted, in characters. */
  maxBodyChars: 8_000,
  /** Largest publish body accepted, in characters. */
  maxPublishChars: 400_000,
  /** Product photo uploads from one vendor. */
  photoUploadsPerHour: 120,
  /** Imported orders are deleted from the server after this many days. */
  keepImportedDays: 30,
  /** At most one email about new orders per vendor in this window (seconds). */
  emailWindowSeconds: 10 * 60,
  /** Reports about a shop: from one IP address, and about one link from everyone. */
  reportIp: { limit: 3, windowSeconds: 60 * 60 },
  reportLink: { limit: 20, windowSeconds: 24 * 60 * 60 },
  reportNoteMax: 500,
  reportContactMax: 80,
  maxReportChars: 4_000,
  /** WhatsApp message length cap. */
  messageMax: 1000,
} as const;

/** The reasons a buyer can pick when reporting a shop. The server accepts only these. */
export const REPORT_REASONS = [
  "I paid and did not get my order",
  "They asked me to pay to a different account",
  "They seem to be pretending to be someone else",
  "The goods or prices were not as listed",
  "Something else",
] as const;
