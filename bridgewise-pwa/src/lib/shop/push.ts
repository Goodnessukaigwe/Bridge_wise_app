import { authFetch } from "@/lib/auth/client";
import { deviceId } from "@/lib/device";

/** Push notifications on this phone. Permission is only ever asked from a tap. */

export type PushState = "unsupported" | "needs_install" | "blocked" | "off" | "on";

export function isIphone(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod/.test(ua) || (ua.includes("Mac") && "ontouchend" in document);
}

/** True when the app was opened from the Home Screen icon. */
export function isInstalled(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia?.("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export async function pushState(): Promise<PushState> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    // iPhone only gets these once the app is on the Home Screen.
    return isIphone() && !isInstalled() ? "needs_install" : "unsupported";
  }
  if (isIphone() && !isInstalled()) return "needs_install";
  if (Notification.permission === "denied") return "blocked";
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    return sub && Notification.permission === "granted" ? "on" : "off";
  } catch {
    return "off";
  }
}

function keyBytes(b64: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

export type EnableResult = { ok: true } | { ok: false; reason: "denied" | "not_set_up" | "failed" | "unsupported" };

/** Call this from a tap. It asks the phone for permission, then saves this phone's address on the server. */
export async function enablePush(): Promise<EnableResult> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return { ok: false, reason: "unsupported" };
  try {
    const permission = await Notification.requestPermission();
    if (permission !== "granted") return { ok: false, reason: "denied" };
    const keyRes = await fetch("/api/push/key", { cache: "no-store" });
    if (!keyRes.ok) return { ok: false, reason: "not_set_up" };
    const { key } = (await keyRes.json()) as { key: string };
    const reg = await navigator.serviceWorker.ready;
    const sub =
      (await reg.pushManager.getSubscription()) ??
      (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) }));
    const json = sub.toJSON();
    const res = await authFetch("/api/push/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: json.endpoint, keys: json.keys, deviceId: deviceId() }),
    });
    return res.ok ? { ok: true } : { ok: false, reason: "failed" };
  } catch {
    return { ok: false, reason: "failed" };
  }
}

export async function disablePush(): Promise<void> {
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (sub) {
      await authFetch("/api/push/unsubscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: sub.endpoint }),
      }).catch(() => {});
      await sub.unsubscribe();
    }
  } catch {
    /* nothing to undo */
  }
}

export async function sendTest(): Promise<"sent" | "none" | "not_set_up" | "failed"> {
  try {
    const res = await authFetch("/api/push/test", { method: "POST" });
    if (res.status === 503) return "not_set_up";
    if (!res.ok) return "failed";
    const j = (await res.json()) as { sent: number };
    return j.sent > 0 ? "sent" : "none";
  } catch {
    return "failed";
  }
}
