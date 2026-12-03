"use client";

import { CircleUserRound, Store, Users } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useAuth } from "@/components/auth/AuthGate";
import { Sheet } from "@/components/ui/Sheet";
import { useShop } from "@/components/shell/TopBar";

/** Opened from the picture on Home: where customers, business details and the account live. */
export function ProfileSheet({
  onClose,
  onCustomers,
  onBusiness,
  onAccount,
}: {
  onClose: () => void;
  onCustomers: () => void;
  onBusiness: () => void;
  onAccount: () => void;
}) {
  const { name, logo } = useShop();
  const auth = useAuth();
  const rows: { label: string; Icon: LucideIcon; go: () => void }[] = [
    { label: "Customers", Icon: Users, go: onCustomers },
    { label: "Business details", Icon: Store, go: onBusiness },
    { label: "Account and backup", Icon: CircleUserRound, go: onAccount },
  ];
  return (
    <Sheet title={name || "Your shop"} onClose={onClose} z={55}>
      <div className="flex flex-col gap-2">
        <div className="mb-1 flex items-center gap-3">
          <span className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#0B4D35] text-[18px] font-extrabold text-[#C8F169]">
            {logo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={logo} alt="" className="size-full object-cover" />
            ) : (
              (name || "O").trim().charAt(0).toUpperCase()
            )}
          </span>
          <p className="min-w-0 truncate text-[14px] text-[#5D6B63]">{auth.account?.email ?? ""}</p>
        </div>
        {rows.map(({ label, Icon, go }) => (
          <button
            key={label}
            type="button"
            onClick={go}
            className="flex min-h-14 w-full items-center gap-3 rounded-2xl border border-[#E3EAE6] px-3 text-left text-[15px] font-extrabold text-[#0F1A14] active:bg-[#EEF3F0]"
          >
            <span className="flex size-9 items-center justify-center rounded-xl bg-[#E4F1EA] text-[#0B4D35]">
              <Icon className="size-5" aria-hidden />
            </span>
            {label}
          </button>
        ))}
        <p className="px-1 pt-1 text-[13px] text-[#5D6B63]">The sparkle button next to your picture asks the assistant.</p>
      </div>
    </Sheet>
  );
}
