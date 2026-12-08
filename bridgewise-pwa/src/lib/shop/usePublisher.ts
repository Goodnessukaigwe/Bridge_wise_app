"use client";

import { useEffect, useRef, useState } from "react";
import { BUSINESS_EVENT } from "@/lib/business";
import { useAllSkus } from "@/lib/db/hooks";
import { syncPhotos } from "@/lib/photos/client";
import { SHOP_EVENT, currentShopData, loadShopLocal, publishShop } from "@/lib/shop/client";

/**
 * Keeps the published shop list in step with the phone. When the link is on
 * and something the buyer can see has changed (a price, a sold-out product, the
 * business name), it publishes a few seconds later, like the sync triggers do.
 * It never runs while offline, and a failed try is simply tried again later.
 */
export function useShopPublisher() {
  const skus = useAllSkus();
  const [tick, setTick] = useState(0);
  const busy = useRef(false);

  useEffect(() => {
    const bump = () => setTick((n) => n + 1);
    window.addEventListener(SHOP_EVENT, bump);
    window.addEventListener(BUSINESS_EVENT, bump);
    window.addEventListener("online", bump);
    const timer = setInterval(bump, 3 * 60_000);
    return () => {
      window.removeEventListener(SHOP_EVENT, bump);
      window.removeEventListener(BUSINESS_EVENT, bump);
      window.removeEventListener("online", bump);
      clearInterval(timer);
    };
  }, []);

  // Photos go up even when the link is off, so the vendor's other phones can see them.
  useEffect(() => {
    if (skus) void syncPhotos();
  }, [skus, tick]);

  useEffect(() => {
    if (!skus) return;
    const local = loadShopLocal();
    if (!local.enabled || navigator.onLine === false) return;
    let cancelled = false;
    const t = setTimeout(async () => {
      if (cancelled || busy.current) return;
      const data = await currentShopData();
      if (data.fp === loadShopLocal().publishedFp) return;
      busy.current = true;
      try {
        await publishShop();
      } finally {
        busy.current = false;
      }
    }, 8_000);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [skus, tick]);
}
