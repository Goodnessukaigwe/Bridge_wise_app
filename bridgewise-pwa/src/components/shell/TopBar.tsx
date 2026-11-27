"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { CircleUserRound, RefreshCw, Store, Users } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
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

export function TopBar({
  onOpenCustomers,
  onOpenBusiness,
  onOpenAccount,
}: {
  onOpenCustomers: () => void;
  onOpenBusiness: () => void;
  onOpenAccount: () => void;
}) {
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

  const colour: Record<Tone, string> = {
    ok: "text-[#9FEACB]",
    busy: "text-[#C7D2FE]",
    wait: "text-[#FCE7A8]",
    bad: "text-[#FECACA]",
  };
  const dot: Record<Tone, string> = { ok: "bg-[#10B981]", busy: "bg-[#818CF8]", wait: "bg-[#F59E0B]", bad: "bg-[#EF4444]" };

  const Status = onTap ? "button" : "p";
  return (
    <header className="flex h-14 shrink-0 items-center gap-2 bg-gradient-to-b from-[#241A6E] to-[#17104A] px-4 shadow-[0_4px_14px_-6px_rgba(23,16,74,0.6)]">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/icons/onrecord-icon.svg" alt="" aria-hidden="true" className="size-9 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="text-[17px] font-extrabold leading-tight tracking-tight text-white">OnRecord</p>
        <div className="flex min-w-0 items-center gap-1">
          <Status
            {...(onTap ? { type: "button" as const, onClick: onTap } : {})}
            role="status"
            className={`flex min-w-0 items-center gap-1.5 text-left text-[12px] font-semibold leading-tight ${colour[tone]}`}
          >
            <span aria-hidden className={`size-2 shrink-0 rounded-full ${dot[tone]}`} />
            <span className="truncate">
              {text}
              {countNote}
            </span>
          </Status>
          {online && !auth.sessionEnded ? (
            <button
              type="button"
              onClick={() => void syncNow(true)}
              disabled={sync.phase === "syncing"}
              aria-label="Sync now"
              className="-my-2 flex size-8 shrink-0 items-center justify-center rounded-lg text-white/70 active:bg-white/15"
            >
              <RefreshCw className={`size-3.5 ${sync.phase === "syncing" ? "animate-spin" : ""}`} aria-hidden />
            </button>
          ) : null}
        </div>
      </div>
      <button type="button" onClick={onOpenCustomers} aria-label="Customers" className="icon-btn -mx-1 text-white active:bg-white/15">
        <Users className="size-6" aria-hidden />
      </button>
      <button type="button" onClick={onOpenBusiness} aria-label="Your business details" className="icon-btn -mx-1 text-white active:bg-white/15">
        <Store className="size-6" aria-hidden />
      </button>
      <button type="button" onClick={onOpenAccount} aria-label="Your account" className="icon-btn -mr-2 text-white active:bg-white/15">
        <CircleUserRound className="size-6" aria-hidden />
      </button>
    </header>
  );
}
