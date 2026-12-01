"use client";

import { Boxes, House, Inbox, Wallet } from "lucide-react";
import type { LucideIcon } from "lucide-react";

export type WorkspaceTab = "home" | "order" | "stock" | "statement";

const TABS: { id: WorkspaceTab; label: string; icon: LucideIcon }[] = [
  { id: "home", label: "Home", icon: House },
  { id: "order", label: "Orders", icon: Inbox },
  { id: "stock", label: "Stock", icon: Boxes },
  { id: "statement", label: "Money", icon: Wallet },
];

export function BottomNav({
  tab,
  onTabChange,
}: {
  tab: WorkspaceTab;
  onTabChange: (tab: WorkspaceTab) => void;
}) {
  return (
    <nav
      aria-label="Workspace"
      className="relative z-10 grid shrink-0 grid-cols-4 border-t border-[#E3EAE6] bg-white px-2 pb-1 pt-1"
    >
      {TABS.map(({ id, label, icon: Icon }) => {
        const active = tab === id;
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
              className={`flex h-7 w-12 items-center justify-center rounded-[10px] transition-colors ${
                active ? "bg-[#C8F169]" : ""
              }`}
            >
              <Icon className="size-[22px]" strokeWidth={active ? 2.4 : 2} aria-hidden />
            </span>
            {label}
          </button>
        );
      })}
    </nav>
  );
}
