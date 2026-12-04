import { sendNotification, setVapidDetails } from "web-push";
import { SHOP } from "@/lib/shop/config";
import { sendMail } from "@/lib/server/mailer";
import type { Notifier } from "@/lib/server/shopService";
import type { ServerStore } from "@/lib/server/store";
import type { PushSub } from "@/lib/shop/types";

/**
 * Telling the vendor about a new order: a push notification to every phone that
 * asked for one, and an optional email. Neither can ever stop an order from
 * being saved: the caller wraps this in its own catch as well.
 */

export function pushConfigured(): boolean {
  return !!process.env.VAPID_PUBLIC_KEY?.trim() && !!process.env.VAPID_PRIVATE_KEY?.trim() && !!process.env.VAPID_SUBJECT?.trim();
}

export type PushSender = (
  sub: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
) => Promise<void>;

let testSender: PushSender | null = null;
/** Tests only. */
export function setPushSenderForTests(fn: PushSender | null) {
  testSender = fn;
}

let vapidSet = false;
const realSender: PushSender = async (sub, payload) => {
  if (!vapidSet) {
    setVapidDetails(process.env.VAPID_SUBJECT!.trim(), process.env.VAPID_PUBLIC_KEY!.trim(), process.env.VAPID_PRIVATE_KEY!.trim());
    vapidSet = true;
  }
  await sendNotification(sub, payload, { TTL: 24 * 60 * 60, urgency: "high" });
};

/** 404 and 410 mean the phone has removed the subscription for good. */
function isGone(e: unknown): boolean {
  const code = (e as { statusCode?: number })?.statusCode;
  return code === 404 || code === 410;
}

export type PushPayload = { title: string; body: string; url?: string };

/** Sends to all of this vendor's phones. Dead subscriptions are removed. Returns how many arrived. */
export async function sendPushToUser(store: ServerStore, userId: string, payload: PushPayload): Promise<{ sent: number; removed: number; subscriptions: number }> {
  if (!testSender && !pushConfigured()) return { sent: 0, removed: 0, subscriptions: 0 };
  const send = testSender ?? realSender;
  const subs: PushSub[] = await store.push.list(userId);
  let sent = 0;
  let removed = 0;
  const body = JSON.stringify({ title: payload.title, body: payload.body, url: payload.url ?? "/?open=orders" });
  await Promise.all(
    subs.map(async (s) => {
      try {
        await send({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body);
        sent += 1;
        await store.push.touch(s.endpoint).catch(() => {});
      } catch (e) {
        if (isGone(e)) {
          removed += 1;
          await store.push.remove(s.endpoint).catch(() => {});
        } else {
          console.error("push_failed", String((e as { statusCode?: number })?.statusCode ?? "error"));
        }
      }
    }),
  );
  return { sent, removed, subscriptions: subs.length };
}

/** The notifier the order route uses: push, then at most one email per window. */
export function makeNotifier(store: ServerStore): Notifier {
  return async (userId, summary) => {
    const shop = await store.shop.get(userId);
    // Never put a note or phone in a notification: they show on a locked screen.
    await sendPushToUser(store, userId, { title: `New order from ${summary.buyer_name}`, body: "Tap to open your orders." }).catch(() => {});
    if (shop?.email_backup) {
      const user = await store.users.byId(userId);
      if (user && (await store.hitRateLimit(`shop:mail:${userId}`, 1, SHOP.emailWindowSeconds))) {
        const waiting = (await store.buyerOrders.pending(userId, 50)).length;
        await sendMail(store, {
          to: user.email,
          kind: "shop_orders",
          body: `You have ${waiting} new order${waiting === 1 ? "" : "s"} from your shop link. Open OnRecord to see ${waiting === 1 ? "it" : "them"}.`,
        }).catch(() => {});
      }
    }
  };
}
