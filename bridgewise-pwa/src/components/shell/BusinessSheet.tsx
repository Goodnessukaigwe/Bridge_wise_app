"use client";

import { focusOnce } from "@/lib/ui/focusOnce";
import { ImagePlus, Landmark, X } from "lucide-react";
import { normaliseIdentity, normaliseLink, phoneProblem, tidyPhone } from "@/lib/pay/identity";
import { useEffect, useId, useRef, useState } from "react";
import {
  loadBusiness,
  resizeLogo,
  saveBusiness,
  type Business,
} from "@/lib/business";

/** The form on its own, so the receipt sheet can show it the first time. */
export function BusinessForm({
  initial,
  submitLabel = "Save",
  onSaved,
  shopSection = false,
}: {
  initial: Business | null;
  submitLabel?: string;
  onSaved: (b: Business) => void;
  /** Show 'Shop details for buyers' (area, landmark, link and the display switch). */
  shopSection?: boolean;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [phone, setPhone] = useState(initial?.phone ?? "");
  const [logo, setLogo] = useState<Pick<Business, "logo" | "logoW" | "logoH">>({
    logo: initial?.logo,
    logoW: initial?.logoW,
    logoH: initial?.logoH,
  });
  const [area, setArea] = useState(initial?.shop?.area ?? "");
  const [landmark, setLandmark] = useState(initial?.shop?.landmark ?? "");
  const [link, setLink] = useState(initial?.shop?.link ?? "");
  const [showOnLink, setShowOnLink] = useState(initial?.shop?.showOnLink !== false);
  const [error, setError] = useState<string | null>(null);
  const phoneHint = shopSection ? phoneProblem(phone) : null;

  async function onFile(file: File | undefined) {
    if (!file) return;
    try {
      const r = await resizeLogo(file);
      setLogo({ logo: r.dataUrl, logoW: r.w, logoH: r.h });
      setError(null);
    } catch {
      setError("We could not use that picture. Try another one.");
    }
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() && !phone.trim() && !logo.logo) {
      setError("Add at least one detail to save.");
      return;
    }
    let shop: Business["shop"];
    if (shopSection) {
      if (link.trim() && !normaliseLink(link)) {
        setError("Check the link. It should look like instagram.com/yourshop or www.yourshop.com.");
        return;
      }
      shop = normaliseIdentity({ area, landmark, link, showOnLink });
    } else if (loadBusiness()?.shop) {
      shop = loadBusiness()?.shop;
    }
    const b: Business = {
      name: name.trim(),
      phone: shopSection ? tidyPhone(phone) : phone.trim(),
      ...logo,
      ...(loadBusiness()?.pay ? { pay: loadBusiness()?.pay } : {}),
      ...(shop ? { shop } : {}),
    };
    if (!saveBusiness(b)) {
      setError("Could not save on this phone. Please try again.");
      return;
    }
    onSaved(b);
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
      <label className="label">
        Business name
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="field mt-1"
          autoComplete="organization"
          placeholder="Chioma’s Closet"
        />
      </label>
      <label className="label">
        {shopSection ? "WhatsApp or phone number" : "Business phone (optional)"}
        <input
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          className="field mt-1"
          inputMode="tel"
          autoComplete="tel"
          placeholder="0803 123 4567"
        />
      </label>
      {phoneHint ? <p className="hint">{phoneHint}</p> : null}
      {shopSection ? (
        <section id="shop-details" aria-labelledby="shop-details-title" className="flex flex-col gap-3 rounded-2xl border border-[#E3EAE6] bg-[#F7FAF8] p-3">
          <h3 id="shop-details-title" className="text-[15px] font-extrabold text-[#0F1A14]">
            Shop details for buyers
          </h3>
          <p className="text-[13px] text-[#556259]">
            The shop name and number above, plus where you are. We only check that the number looks like a Nigerian mobile number. We do not check that it is yours.
          </p>
          <label className="label">
            Area and city
            <input value={area} onChange={(e) => setArea(e.target.value)} className="field mt-1" autoComplete="off" placeholder="Wuse 2, Abuja" maxLength={80} />
          </label>
          <label className="label">
            Street or landmark (optional)
            <input value={landmark} onChange={(e) => setLandmark(e.target.value)} className="field mt-1" autoComplete="off" placeholder="Beside the main market" maxLength={80} />
          </label>
          <label className="label">
            Instagram, Facebook or website (optional)
            <input value={link} onChange={(e) => setLink(e.target.value)} className="field mt-1" inputMode="url" autoComplete="off" placeholder="instagram.com/yourshop" maxLength={200} />
          </label>
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-[14.5px] font-extrabold text-[#0F1A14]">Show these details on my shop link</p>
              <p className="text-[13px] text-[#556259]">Anyone with your link can see your shop name, phone number and location.</p>
              <p className="mt-1 text-[13px] text-[#556259]">Your bank details cannot be shown on your link while this is off.{" Buyers also see 'Email confirmed' once your account email is confirmed. Your email address is never shown."}</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={showOnLink}
              aria-label="Show these details on my shop link"
              onClick={() => setShowOnLink((v) => !v)}
              className={`relative h-8 w-14 shrink-0 rounded-full transition-colors ${showOnLink ? "bg-[#0B4D35]" : "bg-[#C9D6CF]"}`}
            >
              <span className={`absolute top-1 size-6 rounded-full bg-white shadow transition-all ${showOnLink ? "left-7" : "left-1"}`} />
            </button>
          </div>
        </section>
      ) : null}
      <div>
        <p className="label">Logo (optional)</p>
        <div className="mt-1 flex items-center gap-3">
          <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-[#0B4D35]">
            {logo.logo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={logo.logo} alt="Your logo" className="max-h-full max-w-full object-contain" />
            ) : (
              <span className="px-1 text-center text-[11px] font-bold leading-tight text-white">
                {name.trim() || "Your name"}
              </span>
            )}
          </div>
          <label className="btn btn-quiet cursor-pointer">
            <ImagePlus className="size-5" aria-hidden />
            {logo.logo ? "Change logo" : "Add logo"}
            <input
              type="file"
              accept="image/*"
              className="sr-only"
              onChange={(e) => void onFile(e.target.files?.[0])}
            />
          </label>
          {logo.logo ? (
            <button
              type="button"
              onClick={() => setLogo({})}
              className="min-h-11 px-2 text-[14px] font-bold text-[#5D6B63] underline"
            >
              Remove
            </button>
          ) : null}
        </div>
        <p className="hint mt-1">Without a logo, your business name is shown instead.</p>
      </div>
      {error ? (
        <p className="rounded-xl bg-[#FEF6DC] px-3 py-2 text-[14px] font-semibold text-[#7A4300]" role="status">
          {error}
        </p>
      ) : null}
      <button type="submit" className="btn btn-primary mt-1 min-h-[54px]">
        {submitLabel}
      </button>
    </form>
  );
}

export function BusinessSheet({ onClose, onOpenPay, focusShop = false }: { onClose: () => void; onOpenPay?: () => void; focusShop?: boolean }) {
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const [initial] = useState(() => loadBusiness());

  useEffect(() => {
    focusOnce(closeRef);
    // Sent here from 'Add your shop details first': go straight to that section.
    if (focusShop) window.setTimeout(() => document.getElementById("shop-details")?.scrollIntoView({ block: "center" }), 150);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, focusShop]);

  return (
    <div className="fixed inset-0 z-[55] flex justify-center">
      <div className="sheet-backdrop relative flex h-full w-full max-w-md items-end">
        <button type="button" className="absolute inset-0" aria-label="Close" onClick={onClose} />
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className="sheet-panel relative max-h-[90%] w-full overflow-y-auto px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-3"
        >
          <div className="sheet-grab" />
          <div className="mb-1 flex items-center justify-between">
            <h2 id={titleId} className="text-[20px] font-extrabold tracking-tight text-[#0F1A14]">
              Your business details
            </h2>
            <button ref={closeRef} type="button" onClick={onClose} aria-label="Close" className="icon-btn bg-[#EEF3F0] text-[#2F3D35]">
              <X className="size-5" aria-hidden />
            </button>
          </div>
          <p className="mb-4 text-[15px] text-[#5D6B63]">
            These appear at the top of the receipts you send.
          </p>
          {onOpenPay ? (
            <button
              type="button"
              onClick={onOpenPay}
              className="card mb-4 flex min-h-14 w-full items-center gap-3 px-4 text-left text-[15px] font-extrabold text-[#0F1A14] active:bg-[#EEF3F0]"
            >
              <span className="flex size-9 items-center justify-center rounded-xl bg-[#E4F1EA] text-[#0B4D35]">
                <Landmark className="size-5" aria-hidden />
              </span>
              <span className="flex-1">
                Where customers should pay
                <span className="block text-[12.5px] font-medium text-[#556259]">Your bank or wallet details</span>
              </span>
            </button>
          ) : null}
          <BusinessForm initial={initial} onSaved={onClose} shopSection />
        </div>
      </div>
    </div>
  );
}
