"use client";

import { useState } from "react";
import { amountToCopy, buildPaidMessage, formatNaira, whatsAppLink } from "@/lib/shop/message";
import type { PublicAccount } from "@/lib/shop/types";

/** Copies text. Falls back to a hidden box on older phones. Returns whether it worked. */
const Ico = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* try the fallback */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function CopyButton({ label, text, done }: { label: string; text: string; done: string }) {
  const [state, setState] = useState<"idle" | "ok" | "fail">("idle");
  return (
    <button
      type="button"
      onClick={async () => {
        setState((await copyText(text)) ? "ok" : "fail");
        window.setTimeout(() => setState("idle"), 2000);
      }}
      className="flex min-h-12 flex-1 items-center justify-center gap-2 rounded-2xl border border-[#0B4D35] bg-white px-3 text-[15px] font-extrabold text-[#0B4D35] active:bg-[#E4F1EA]"
    >
      {state === "ok" ? <Ico d="M20 6 9 17l-5-5" /> : <Ico d="M9 9h11v11H9zM5 15V5h10" />}
      <span aria-live="polite">{state === "ok" ? done : state === "fail" ? "Could not copy" : label}</span>
    </button>
  );
}

/**
 * After an order is sent: where to pay, how much, and one tap to tell the shop.
 * Only accounts the vendor chose to show are ever passed in.
 */
export function PayCard({
  accounts,
  total,
  hasUnpriced,
  code,
  whatsapp,
  shopName,
  reminder,
}: {
  accounts: PublicAccount[];
  total: number;
  hasUnpriced: boolean;
  code: string | null;
  whatsapp: string;
  shopName: string;
  /** A line shown above the account number, such as 'Confirm these details with the shop before paying.' */
  reminder?: string;
}) {
  if (accounts.length === 0) {
    return (
      <p className="rounded-2xl border border-[#DCE5E0] bg-white px-4 py-3 text-[14.5px] font-semibold text-[#2F3D35]">
        {shopName ? `${shopName} will` : "The shop will"} send you payment details on WhatsApp.
      </p>
    );
  }
  const [main, ...others] = accounts;
  const knownTotal = total > 0 && !hasUnpriced;
  return (
    <section className="flex flex-col gap-3" aria-label="Pay to">
      <div className="rounded-3xl border-2 border-[#0B4D35] bg-[#F4FAF6] p-4">
        <p className="text-[13px] font-extrabold uppercase tracking-wide text-[#11674A]">Pay to</p>
        {reminder ? <p className="mt-1 text-[13.5px] font-bold text-[#7A4300]">{reminder}</p> : null}
        {main.bank ? <p className="mt-1 text-[16px] font-bold text-[#0F1A14]">{main.bank}</p> : null}
        {main.number ? (
          <p className="mt-0.5 break-all font-mono text-[30px] font-extrabold leading-tight tracking-wider text-[#0F1A14]" data-testid="pay-number">
            {main.number}
          </p>
        ) : null}
        {main.name ? <p className="text-[16px] font-bold text-[#2F3D35]">{main.name}</p> : null}
        <p className="mt-3 text-[13px] font-bold text-[#556259]">Amount to pay</p>
        <p className="text-[26px] font-extrabold tabular-nums text-[#0B4D35]">
          {knownTotal ? formatNaira(total) : "The shop will confirm the amount"}
        </p>
        <div className="mt-3 flex gap-2">
          {main.number ? <CopyButton label="Copy account number" text={main.number} done="Copied" /> : null}
          {knownTotal ? <CopyButton label="Copy amount" text={amountToCopy(total)} done="Copied" /> : null}
        </div>
        {code ? (
          <p className="mt-3 text-[14px] text-[#2F3D35]">
            Use order code <b className="font-mono tracking-widest">{code}</b> as the reference if your bank lets you.
          </p>
        ) : null}
      </div>

      {others.length > 0 ? (
        <div className="rounded-2xl border border-[#DCE5E0] bg-white p-4">
          <p className="text-[14px] font-extrabold text-[#0F1A14]">Other ways to pay</p>
          <ul className="mt-2 flex flex-col gap-3">
            {others.map((a, i) => (
              <li key={i}>
                {a.bank ? <p className="text-[14px] font-bold text-[#0F1A14]">{a.bank}</p> : null}
                {a.number ? <p className="break-all font-mono text-[20px] font-extrabold tracking-wider">{a.number}</p> : null}
                {a.name ? <p className="text-[14px] text-[#2F3D35]">{a.name}</p> : null}
                {a.number ? (
                  <div className="mt-1.5 flex">
                    <CopyButton label="Copy account number" text={a.number} done="Copied" />
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <a
        href={whatsAppLink(whatsapp, buildPaidMessage({ code, total: knownTotal ? total : 0 }))}
        rel="noopener"
        className="flex min-h-14 items-center justify-center rounded-2xl bg-[#0B4D35] px-4 text-center text-[17px] font-extrabold text-white"
      >
        I have paid
      </a>
      <p className="text-[13.5px] text-[#556259]">Send your transfer receipt in the chat too.</p>
    </section>
  );
}
