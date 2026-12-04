"use client";

import { Boxes, House, Inbox, Wallet, Zap } from "lucide-react";
import type { LucideIcon } from "lucide-react";

export type WorkspaceTab = "home" | "order" | "sell" | "stock" | "statement";

const TABS: { id: WorkspaceTab; label: string; icon: LucideIcon }[] = [
  { id: "home", label: "Home", icon: House },
  { id: "order", label: "Orders", icon: Inbox },
  { id: "sell", label: "Sell", icon: Zap },
  { id: "stock", label: "Stock", icon: Boxes },
  { id: "statement", label: "Money", icon: Wallet },
];

export function BottomNav({
  tab,
  onTabChange,
  ordersNew = 0,
}: {
  tab: WorkspaceTab;
  onTabChange: (tab: WorkspaceTab) => void;
  /** New orders from the shop link that have not been opened yet. */
  ordersNew?: number;
}) {
  return (
    <nav
      aria-label="Workspace"
      className="relative z-10 grid shrink-0 grid-cols-5 border-t border-[#E3EAE6] bg-white px-1 pb-1 pt-1"
    >
      {TABS.map(({ id, label, icon: Icon }) => {
        const active = tab === id;
        if (id === "sell") {
          // The raised centre button: the one thing a vendor taps all day.
          return (
            <button
              key={id}
              type="button"
              onClick={() => onTabChange(id)}
              aria-current={active ? "page" : undefined}
              className="relative flex min-h-14 flex-col items-center justify-end gap-0.5 px-1 pb-1 text-[11px] font-extrabold leading-tight text-[#0B4D35] active:scale-95"
            >
              <span
                className={`absolute -top-6 flex size-[60px] items-center justify-center rounded-full border-4 border-white bg-[#0B4D35] text-[#C8F169] shadow-[0_8px_18px_-6px_rgba(11,77,53,0.7)] ${
                  active ? "ring-2 ring-[#C8F169]" : ""
                }`}
              >
                <Icon className="size-7" strokeWidth={2.6} aria-hidden />
              </span>
              <span className="mt-8">{label}</span>
            </button>
          );
        }
        return (
          <button
            key={id}
            type="button"
            onClick={() => onTabChange(id)}
            aria-current={active ? "page" : undefined}
            className={`flex min-h-14 flex-col items-center justify-center gap-1 px-1 py-1 text-[11px] leading-tight transition-colors active:scale-95 ${
              active ? "font-extrabold text-[#0B4D35]" : "font-bold text-[#93A098]"
            }`}
          >
            <span
              className={`relative flex h-7 w-12 items-center justify-center rounded-[10px] transition-colors ${
                active ? "bg-[#C8F169]" : ""
              }`}
            >
              <Icon className="size-[22px]" strokeWidth={active ? 2.4 : 2} aria-hidden />
              {id === "order" && ordersNew > 0 ? (
                <span className="absolute -right-0.5 -top-1 flex min-w-[18px] items-center justify-center rounded-full bg-[#B93A3A] px-1 text-[10px] font-extrabold leading-[18px] text-white">
                  <span className="sr-only">{ordersNew} new, </span>
                  {ordersNew > 9 ? "9+" : ordersNew}
                </span>
              ) : null}
            </span>
            {label}
          </button>
        );
      })}
    </nav>
  );
}
