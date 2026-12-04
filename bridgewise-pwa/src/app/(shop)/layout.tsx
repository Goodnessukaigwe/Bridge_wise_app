import type { Metadata, Viewport } from "next";

/**
 * Buyer pages: no app frame, no splash, no sign-in. The link is private, so
 * search engines are told to keep away and the link is not passed on.
 */
export const metadata: Metadata = {
  title: "Order online",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#0B4D35",
};

export default function ShopLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <div className="min-h-dvh bg-[#F3F6F4] text-[#0F1A14]">{children}</div>;
}
