"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { useEffect, useState, useSyncExternalStore } from "react";
import { REAUTH_EVENT, useAuth } from "@/components/auth/AuthGate";
import { BUSINESS_EVENT, loadBusiness } from "@/lib/business";
import { db } from "@/lib/db/dexie";
import { useSyncQueueCount } from "@/lib/db/hooks";
import { getServerSyncStatus, getSyncStatus, subscribeSync, syncNow } from "@/lib/sync/runner";
import { flushParseQueue } from "@/lib/sync/syncQueue";

export function useSyncStatus() {
  return useSyncExternalStore(subscribeSync, getSyncStatus, getServerSyncStatus);
}

/** Changes on this phone not yet confirmed by the server. */
export function usePendingChanges() {
  return useLiveQuery(() => (typeof indexedDB === "undefined" ? 0 : db.sync_outbox.count()), []) ?? 0;
}

export function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

/** The shop name and logo from business details, kept fresh when they change. */
export function useShop(): { name: string; logo?: string } {
  const [shop, setShop] = useState<{ name: string; logo?: string }>({ name: "" });
  useEffect(() => {
    const read = () => {
      const b = loadBusiness();
      setShop({ name: b?.name.trim() ?? "", logo: b?.logo });
    };
    read();
    window.addEventListener(BUSINESS_EVENT, read);
    return () => window.removeEventListener(BUSINESS_EVENT, read);
  }, []);
  return shop;
}

type Tone = "ok" | "busy" | "wait" | "bad";

/**
 * The saving status as one short line. `needsAction` is true when the vendor
 * should see it (waiting for network, sign in again, could not sync).
 */
export function useSyncLine(): { text: string; tone: Tone; needsAction: boolean; onTap: (() => void) | null } {
  const [online, setOnline] = useState(true);
  const parseQueue = useSyncQueueCount() ?? 0;
  const pending = usePendingChanges();
  const sync = useSyncStatus();
  const auth = useAuth();

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    const onOnline = () => {
      update();
      void flushParseQueue();
    };
    update();
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", update);
    if (navigator.onLine) void flushParseQueue();
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", update);
    };
  }, []);

  const waiting = pending + parseQueue;
  let text: string;
  let tone: Tone;
  let onTap: (() => void) | null = null;
  if (auth.sessionEnded) {
    text = "Log in again to sync";
    tone = "wait";
    onTap = () => window.dispatchEvent(new Event(REAUTH_EVENT));
  } else if (!online) {
    text = waiting > 0 ? "Waiting for network" : "Saved";
    tone = waiting > 0 ? "wait" : "ok";
  } else if (sync.phase === "syncing") {
    text = "Syncing...";
    tone = "busy";
  } else if (sync.phase === "error") {
    text = "Could not sync, tap to retry";
    tone = "bad";
    onTap = () => void syncNow(true);
  } else {
    text = "Saved";
    tone = "ok";
  }
  const countNote = waiting > 0 && tone !== "busy" ? ` · ${waiting} waiting` : "";
  return { text: text + countNote, tone, needsAction: tone === "wait" || tone === "bad", onTap };
}
