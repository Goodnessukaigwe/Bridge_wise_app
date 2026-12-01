"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { CircleUserRound, RefreshCw, Sparkles, Users } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { BUSINESS_EVENT, loadBusiness } from "@/lib/business";
import { REAUTH_EVENT, useAuth } from "@/components/auth/AuthGate";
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

type Tone = "ok" | "busy" | "wait" | "bad";

function greeting(): string {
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

export function TopBar({
  dark,
  onOpenAssistant,
  onOpenCustomers,
  onOpenBusiness,
  onOpenAccount,
}: {
  /** Green header that runs into the Home summary. */
  dark: boolean;
  onOpenAssistant: () => void;
  onOpenCustomers: () => void;
  onOpenBusiness: () => void;
  onOpenAccount: () => void;
}) {
  const { name: shop, logo } = useShop();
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
  } else if (sync.justSaved && waiting === 0) {
    text = "Everything is saved";
    tone = "ok";
  } else {
    text = "Saved";
    tone = "ok";
  }
  const countNote = waiting > 0 && tone !== "busy" ? ` · ${waiting} waiting` : "";

  const colour: Record<Tone, string> = dark
    ? { ok: "text-[#C8F169]", busy: "text-white/80", wait: "text-[#FCE7A8]", bad: "text-[#FECACA]" }
    : { ok: "text-[#11674A]", busy: "text-[#5D6B63]", wait: "text-[#9A5B00]", bad: "text-[#B91C1C]" };
  const dot: Record<Tone, string> = { ok: dark ? "bg-[#C8F169]" : "bg-[#10B981]", busy: dark ? "bg-white/70" : "bg-[#93A098]", wait: "bg-[#F59E0B]", bad: "bg-[#EF4444]" };

  const Status = onTap ? "button" : "p";
  const iconBtn = dark
    ? "size-10 rounded-full bg-white/12 text-white active:bg-white/20"
    : "size-10 rounded-full border border-[#E3EAE6] bg-white text-[#0B4D35] active:bg-[#EEF3F0]";
  // On the green header the status hides behind a dot unless it needs action.
  const quiet = dark && (tone === "ok" || tone === "busy");
  const initial = (shop || "OnRecord").trim().charAt(0).toUpperCase();
  return (
    <header
      className={`flex h-16 shrink-0 items-center gap-2.5 px-4 ${
        dark ? "bg-[#0B4D35] text-white" : "bg-[#F3F6F4] text-[#0F1A14]"
      }`}
    >
      <button
        type="button"
        onClick={onOpenBusiness}
        aria-label="Your business details"
        className={`flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-full text-[16px] font-extrabold ${
          logo ? "bg-white" : dark ? "bg-[#C8F169] text-[#0B4D35]" : "bg-[#0B4D35] text-[#C8F169]"
        }`}
      >
        {logo ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={logo} alt="" className="size-full object-cover" />
        ) : (
          initial
        )}
      </button>
      <div className="min-w-0 flex-1">
        <p className={`truncate text-[11.5px] font-semibold leading-tight ${dark ? "text-white/70" : "text-[#5D6B63]"}`}>
          {dark ? greeting() : "OnRecord"}
        </p>
        <div className="flex min-w-0 items-center gap-1">
          {quiet ? (
            <p className="truncate text-[16px] font-extrabold leading-tight tracking-tight">{shop || "Your shop"}</p>
          ) : null}
          <Status
            {...(onTap ? { type: "button" as const, onClick: onTap } : {})}
            role="status"
            className={`flex min-w-0 items-center gap-1.5 text-left text-[12px] font-bold leading-tight ${colour[tone]} ${quiet ? "sr-only" : ""}`}
          >
            <span aria-hidden className={`size-2 shrink-0 rounded-full ${dot[tone]}`} />
            <span className="truncate">
              {text}
              {countNote}
            </span>
          </Status>
          {quiet ? (
            <span aria-hidden className={`ml-1 size-2 shrink-0 rounded-full ${dot[tone]}`} title={text} />
          ) : null}
          {online && !auth.sessionEnded ? (
            <button
              type="button"
              onClick={() => void syncNow(true)}
              disabled={sync.phase === "syncing"}
              aria-label="Sync now"
              className={`-my-2 flex size-8 shrink-0 items-center justify-center rounded-lg ${dark ? "text-white/70 active:bg-white/15" : "text-[#93A098] active:bg-[#E3EAE6]"}`}
            >
              <RefreshCw className={`size-3.5 ${sync.phase === "syncing" ? "animate-spin" : ""}`} aria-hidden />
            </button>
          ) : null}
        </div>
      </div>
      <button type="button" onClick={onOpenAssistant} aria-label="Ask the OnRecord assistant" className={`icon-btn ${iconBtn}`}>
        <Sparkles className="size-5" aria-hidden />
      </button>
      <button type="button" onClick={onOpenCustomers} aria-label="Customers" className={`icon-btn ${iconBtn}`}>
        <Users className="size-5" aria-hidden />
      </button>
      <button type="button" onClick={onOpenAccount} aria-label="Your account" className={`icon-btn ${iconBtn}`}>
        <CircleUserRound className="size-5" aria-hidden />
      </button>
    </header>
  );
}
