"use client";

import { Inbox, Wallet, Warehouse, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { BusinessForm } from "@/components/shell/BusinessSheet";
import { finishOnboarding, rememberBusinessName } from "@/lib/auth/client";
import { loadBusiness } from "@/lib/business";
import { AuthShell, LinkButton } from "@/components/auth/ui";

const TOUR: { icon: LucideIcon; title: string; text: string }[] = [
  {
    icon: Inbox,
    title: "Order Stream",
    text: "Paste or share a WhatsApp chat and it becomes an order. Tap Confirm Sale when the customer pays, and your stock and money update.",
  },
  {
    icon: Warehouse,
    title: "Stock Room",
    text: "Your products and how many you have left. Colours show what is running low, so you can restock in time.",
  },
  {
    icon: Wallet,
    title: "Pocket Statement",
    text: "Each day's sales, what you spent, the money to keep for buying stock again, and what you actually made.",
  },
];

/** After the first verification: business details (reusing the receipt details), then a short tour. */
export function Onboarding() {
  const [step, setStep] = useState<"business" | number>("business");
  const [initial] = useState(() => loadBusiness());

  if (step === "business") {
    return (
      <AuthShell
        title="Tell us about your business"
        sub="This goes at the top of the receipts you send to customers. You can change it later."
      >
        <BusinessForm
          initial={initial}
          submitLabel="Continue"
          onSaved={(b) => {
            rememberBusinessName(b.name);
            setStep(0);
          }}
        />
        <div className="text-center">
          <LinkButton onClick={() => setStep(0)}>Skip for now</LinkButton>
        </div>
      </AuthShell>
    );
  }

  const { icon: Icon, title, text } = TOUR[step];
  const last = step === TOUR.length - 1;
  return (
    <div className="flex min-h-0 flex-1 flex-col px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-6">
      <div className="flex justify-end">
        <LinkButton onClick={finishOnboarding}>Skip</LinkButton>
      </div>
      <div className="flex flex-1 flex-col items-center justify-center text-center">
        <span className="flex size-20 items-center justify-center rounded-3xl bg-gradient-to-b from-[#2A1F7A] to-[#17104A] text-[#FCD34D] shadow-lg">
          <Icon className="size-10" aria-hidden />
        </span>
        <h1 className="mt-6 text-[24px] font-extrabold tracking-tight text-[#0F0A2E]">{title}</h1>
        <p className="mt-3 max-w-xs text-[16px] leading-snug text-[#55517F]">{text}</p>
        <div className="mt-6 flex gap-2" aria-label={`Page ${step + 1} of ${TOUR.length}`}>
          {TOUR.map((_, i) => (
            <span key={i} className={`h-2 rounded-full transition-all ${i === step ? "w-6 bg-[#17104A]" : "w-2 bg-[#DAD7EE]"}`} />
          ))}
        </div>
      </div>
      <button type="button" className="btn btn-primary min-h-[54px]" onClick={() => (last ? finishOnboarding() : setStep(step + 1))}>
        {last ? "Start using OnRecord" : "Next"}
      </button>
    </div>
  );
}
