"use client";

import { Copy, Send } from "lucide-react";
import { useState } from "react";
import { loadBusiness } from "@/lib/business";
import { paymentDetailsMessage } from "@/lib/pay/accounts";
import { normalisePhone, openLink, whatsappUrl } from "@/lib/whatsapp";

/** Opens the payment-details screen (the app page listens for this). */
export const OPEN_PAY_EVENT = "onrecord-open-pay";

/**
 * 'Send payment details' for an order that is not paid yet. WhatsApp to the
 * customer if their number is saved, otherwise the share sheet; or copy the message.
 */
export function SendPaymentDetails({ customer, phone, total, lines }: { customer: string | null; phone: string | null | undefined; total: number | null; lines?: Array<{ product_name: string; quantity: number }> }) {
  const [note, setNote] = useState<string | null>(null);
  const message = () => paymentDetailsMessage({ customer, total, settings: loadBusiness()?.pay, shopName: loadBusiness()?.name, lines });

  function noDetails() {
    setNote("Save your bank details first, then try again.");
    window.dispatchEvent(new Event(OPEN_PAY_EVENT));
  }

  async function send() {
    const text = message();
    if (!text) return noDetails();
    setNote(null);
    if (normalisePhone(phone)) {
      openLink(whatsappUrl(text, phone));
      return;
    }
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({ text });
        return;
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") return;
      }
    }
    openLink(whatsappUrl(text, null));
  }

  async function copy() {
    const text = message();
    if (!text) return noDetails();
    try {
      await navigator.clipboard.writeText(text);
      setNote("Message copied.");
    } catch {
      setNote("Could not copy. Please try again.");
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex gap-2">
        <button type="button" onClick={() => void send()} className="btn btn-lime min-h-12 flex-1">
          <Send className="size-5" aria-hidden />
          Send payment details
        </button>
        <button type="button" onClick={() => void copy()} className="btn btn-quiet min-h-12 shrink-0 !px-4" aria-label="Copy message">
          <Copy className="size-5" aria-hidden />
          <span className="sr-only">Copy message</span>
        </button>
      </div>
      {note ? (
        <p className="text-[13px] font-semibold text-[#556259]" role="status">
          {note}
        </p>
      ) : null}
    </div>
  );
}
