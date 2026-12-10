import { formatPhoneDisplay } from "@/lib/whatsapp";
import { whatsAppLink } from "@/lib/shop/message";
import type { PublicShop } from "@/lib/shop/types";

/**
 * 'About this shop'. Only what the shop gave us. OnRecord has not checked it,
 * and the page says so. 'Email confirmed' shows only when that is literally true.
 */
export function AboutShop({ shop }: { shop: PublicShop }) {
  const about = shop.about;
  if (!about) return null;
  const host = (() => {
    try {
      return about.link ? new URL(about.link).host.replace(/^www\./, "") : "";
    } catch {
      return "";
    }
  })();
  return (
    <details aria-label="About this shop" className="group mx-3.5 mt-3 rounded-2xl border border-[#DCE5E0] bg-white px-3.5">
      <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-2 py-2 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">
          <span className="block text-[14px] font-extrabold text-[#0F1A14]">About this shop</span>
          <span className="block break-words text-[13px] text-[#556259]">
            {about.area}
            {about.email_confirmed ? <span className="font-bold text-[#11674A]"> · Email confirmed ✓</span> : null}
          </span>
        </span>
        <span className="shrink-0 text-[13px] font-extrabold text-[#0B4D35]">
          <span className="group-open:hidden">Details</span>
          <span className="hidden group-open:inline">Close</span>
        </span>
      </summary>
      <p className="text-[16px] font-bold">{shop.business_name}</p>
      <p className="text-[14.5px] text-[#2F3D35]">
        {about.area}
        {about.landmark ? `, ${about.landmark}` : ""}
      </p>
      <p className="text-[14.5px] tabular-nums text-[#2F3D35]">{formatPhoneDisplay(shop.whatsapp_number)}</p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <a href={whatsAppLink(shop.whatsapp_number, "Hello, I found your shop link.")} rel="noopener" className="flex min-h-11 items-center rounded-xl bg-[#0E7A3D] px-4 text-[14.5px] font-extrabold text-white">
          Message on WhatsApp
        </a>
        {about.link ? (
          <a href={about.link} target="_blank" rel="nofollow noopener noreferrer" className="min-h-11 content-center text-[14.5px] font-bold text-[#11674A] underline underline-offset-2">
            {host || "Visit their page"}
          </a>
        ) : null}
      </div>
      <p className="mb-3 mt-3 text-[12.5px] text-[#556259]">These details were given by the shop. OnRecord has not checked them.</p>
    </details>
  );
}
