import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { ShopClient } from "@/components/shop/ShopClient";
import { SHOP } from "@/lib/shop/config";
import { hashIp, publicShop } from "@/lib/server/shopService";
import { serverReady } from "@/lib/server/http";
import { getStore } from "@/lib/server/store";

export const dynamic = "force-dynamic";

function NotAvailable() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center px-6 text-center">
      <h1 className="text-[22px] font-extrabold">This link is not available</h1>
      <p className="mt-2 text-[15px] text-[#556259]">Please ask the shop for their new link.</p>
    </main>
  );
}

/** The buyer's page. Rendered on the server so the list is there before any script loads. */
export default async function ShopPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  // Chosen names are lower case and short; a capital letter in one is only how someone typed it.
  if (slug.length < 31 && slug !== slug.toLowerCase()) redirect(`/${slug.toLowerCase()}`);
  if (!serverReady()) return <NotAvailable />;
  try {
    const store = await getStore();
    const h = await headers();
    const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "unknown";
    if (!(await store.hitRateLimit(`shop:read:${hashIp(ip)}`, SHOP.ipReads.limit, SHOP.ipReads.windowSeconds))) {
      return (
        <main className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center px-6 text-center">
          <h1 className="text-[22px] font-extrabold">Please wait a moment</h1>
          <p className="mt-2 text-[15px] text-[#556259]">Too many people are opening this page. Try again in a few minutes.</p>
        </main>
      );
    }
    const shop = await publicShop(store, slug);
    if (!shop) return <NotAvailable />;
    return <ShopClient slug={slug} shop={shop} />;
  } catch {
    return <NotAvailable />;
  }
}
