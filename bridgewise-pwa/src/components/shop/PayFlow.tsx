"use client";

import { useEffect, useState } from "react";
import { PayCard } from "@/components/shop/PayCard";
import { hasTappedWhatsApp, markTappedWhatsApp } from "@/lib/shop/contact";
import { formatNaira, whatsAppLink } from "@/lib/shop/message";
import type { PublicAccount } from "@/lib/shop/types";

export const BEFORE_YOU_PAY_WARNING =
  "OnRecord does not keep a record of payments between you and the shop, and cannot get your money back. Contact the shop and confirm the order, the price and the account details before you send any money.";
export const CONFIRM_REMINDER = "Confirm these details with the shop before paying.";

export type PayFlowViewProps = {
  shopName: string;
  /** The number as the shop gave it, already tidy. */
  phoneText: string;
  area: string;
  whatsapp: string;
  /** The order message: it mentions the order code and the total. */
  messageText: string;
  /** Whether the shop has payment details to show. The details themselves are not here until asked for. */
  hasPay: boolean;
  /** The accounts, once the buyer has asked for them (step 2). Null until then. */
  accounts: PublicAccount[] | null;
  loading?: boolean;
  failed?: boolean;
  total: number;
  hasUnpriced: boolean;
  code: string | null;
  /** The buyer tapped the WhatsApp button at least once on this device. */
  tapped: boolean;
  /** The buyer tapped the WhatsApp button at least once on this device. */
  onTapWhatsApp: () => void;
  onReveal: () => void;
};

/**
 * Step 1: 'Before you pay'. Step 2: the account, only after the WhatsApp
 * button has been tapped. Step 2 is a safety prompt and not proof that the
 * buyer spoke to the shop, so nothing here is worded as if it were. The
 * account details are not even passed to the card until the buyer asks for them.
 */
export function PayFlowView(p: PayFlowViewProps) {
  // No bank details to show (none saved, or the shop has not switched on display): the shop sends them.
  if (!p.hasPay) {
    return (
      <section className="flex flex-col gap-3" aria-label="Payment">
        <p className="rounded-2xl border border-[#DCE5E0] bg-white px-4 py-3 text-[14.5px] font-semibold text-[#2F3D35]">
          {p.shopName ? `${p.shopName} will` : "The shop will"} send you payment details on WhatsApp.
        </p>
        <a
          href={whatsAppLink(p.whatsapp, p.messageText)}
          rel="noopener"
          className="flex min-h-16 items-center justify-center rounded-2xl bg-[#0E7A3D] px-4 text-center text-[18px] font-extrabold text-white"
        >
          Send on WhatsApp
        </a>
        <p role="note" className="rounded-2xl border border-[#E8C27A] bg-[#FFF1D9] px-4 py-3 text-[14px] font-bold text-[#7A4300]">
          {BEFORE_YOU_PAY_WARNING}
        </p>
      </section>
    );
  }
  return (
    <section className="flex flex-col gap-3" aria-label="Before you pay">
      <div className="rounded-[20px] border border-[#DCE5E0] bg-white p-4">
        <h3 className="text-[18px] font-extrabold text-[#0F1A14]">Before you pay</h3>
        <dl className="mt-2 text-[15px]">
          {p.shopName ? <dd className="font-bold text-[#0F1A14]">{p.shopName}</dd> : null}
          {p.phoneText ? <dd className="tabular-nums text-[#2F3D35]">{p.phoneText}</dd> : null}
          {p.area ? <dd className="text-[#2F3D35]">{p.area}</dd> : null}
        </dl>
        <p className="mt-2 text-[12.5px] text-[#556259]">These details were given by the shop. OnRecord has not checked them.</p>
        <a
          href={whatsAppLink(p.whatsapp, p.messageText)}
          rel="noopener"
          onClick={p.onTapWhatsApp}
          className="mt-3 flex min-h-16 items-center justify-center rounded-2xl bg-[#0E7A3D] px-4 text-center text-[18px] font-extrabold text-white"
        >
          Message the shop on WhatsApp
        </a>
        <p role="note" className="mt-3 rounded-2xl border border-[#E8C27A] bg-[#FFF1D9] px-4 py-3 text-[14px] font-bold text-[#7A4300]">
          {BEFORE_YOU_PAY_WARNING}
        </p>
      </div>

      {!p.tapped ? <p className="px-1 text-[13.5px] text-[#556259]">The payment details appear here after you tap the WhatsApp button above.</p> : null}

      {p.tapped && p.accounts === null ? (
        <>
          <button type="button" disabled={p.loading} onClick={p.onReveal} className="min-h-14 rounded-2xl border-2 border-[#0B4D35] bg-white px-4 text-[16px] font-extrabold text-[#0B4D35] disabled:opacity-60">
            {p.loading ? "Loading…" : "I have contacted the shop, show payment details"}
          </button>
          {p.failed ? (
            <p role="alert" className="rounded-2xl bg-[#FFF1D9] px-4 py-3 text-[14px] font-semibold text-[#7A4300]">
              We could not load the payment details. Try again, or ask the shop to send them on WhatsApp.
            </p>
          ) : null}
        </>
      ) : null}

      {p.tapped && p.accounts !== null ? (
        <PayCard accounts={p.accounts} total={p.total} hasUnpriced={p.hasUnpriced} code={p.code} whatsapp={p.whatsapp} shopName={p.shopName} reminder={CONFIRM_REMINDER} />
      ) : null}
    </section>
  );
}

/** Keeps the 'tapped' flag on this device, so it survives a reload. */
export function PayFlow(props: Omit<PayFlowViewProps, "tapped" | "accounts" | "loading" | "failed" | "onTapWhatsApp" | "onReveal"> & { slug: string }) {
  const { slug, ...rest } = props;
  const [tapped, setTapped] = useState(false);
  const [accounts, setAccounts] = useState<PublicAccount[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  // The payment details are fetched only now, so the shop page itself never carries them.
  async function reveal() {
    if (loading) return;
    setLoading(true);
    setFailed(false);
    try {
      const res = await fetch(`/api/store/${encodeURIComponent(slug)}/pay`, { cache: "no-store" });
      if (!res.ok) throw new Error("pay");
      const j = (await res.json()) as { accounts?: PublicAccount[] };
      setAccounts(Array.isArray(j.accounts) ? j.accounts : []);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    setTapped(hasTappedWhatsApp(window.localStorage, slug));
  }, [slug]);
  return (
    <PayFlowView
      {...rest}
      tapped={tapped}
      accounts={accounts}
      loading={loading}
      failed={failed}
      onTapWhatsApp={() => {
        markTappedWhatsApp(window.localStorage, slug);
        setTapped(true);
      }}
      onReveal={() => void reveal()}
    />
  );
}

export { formatNaira };
