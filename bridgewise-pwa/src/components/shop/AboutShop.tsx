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
    <section aria-label="About this shop" className="mx-4 mt-4 rounded-2xl border border-[#E3EAE6] p-4">
      <h2 className="text-[15px] font-extrabold text-[#0F1A14]">About this shop</h2>
      <p className="mt-1 text-[16px] font-bold">{shop.business_name}</p>
      <p className="text-[14.5px] text-[#2F3D35]">
        {about.area}
        {about.landmark ? `, ${about.landmark}` : ""}
      </p>
      <p className="text-[14.5px] tabular-nums text-[#2F3D35]">{formatPhoneDisplay(shop.whatsapp_number)}</p>
      {about.email_confirmed ? (
        <p className="mt-1 text-[13.5px] font-bold text-[#11674A]">
          <span aria-hidden>✓ </span>Email confirmed
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <a href={whatsAppLink(shop.whatsapp_number, "Hello, I found your shop link.")} rel="noopener" className="flex min-h-11 items-center rounded-xl bg-[#1FAA59] px-4 text-[14.5px] font-extrabold text-white">
          Message on WhatsApp
        </a>
        {about.link ? (
          <a href={about.link} target="_blank" rel="nofollow noopener noreferrer" className="min-h-11 content-center text-[14.5px] font-bold text-[#11674A] underline underline-offset-2">
            {host || "Visit their page"}
          </a>
        ) : null}
      </div>
      <p className="mt-3 text-[12.5px] text-[#556259]">These details were given by the shop. OnRecord has not checked them.</p>
    </section>
  );
}
