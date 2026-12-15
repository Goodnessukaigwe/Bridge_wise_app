import withPWAInit from "@ducanh2912/next-pwa";
import type { NextConfig } from "next";

const withPWA = withPWAInit({
  dest: "public",
  disable: process.env.NODE_ENV === "development",
  reloadOnOnline: false,
  extendDefaultRuntimeCaching: true,
  workboxOptions: {
    // New cache names so old runtime caches (including the old black icons) are dropped.
    cacheId: "onrecord-v2",
    runtimeCaching: [
      {
        urlPattern: /\/api\/(?:parse|agent)(?:\?|$)/,
        handler: "NetworkOnly",
        method: "POST",
      },
      // The shop list and orders change often and are private to the link: never from a cache.
      { urlPattern: /\/s\/[A-Za-z0-9_-]+/, handler: "NetworkOnly", method: "GET" },
      // The short shop address, onrecord.shop/yourname.
      { urlPattern: /^https?:\/\/[^/]+\/(?!privacy|terms|share-target|api|_next)[A-Za-z0-9_-]+\/?(?:\?.*)?$/, handler: "NetworkOnly", method: "GET" },
      { urlPattern: /\/api\/(?:store|push)(?:\/|$)/, handler: "NetworkOnly", method: "GET" },
      { urlPattern: /\/api\/(?:store|push)(?:\/|$)/, handler: "NetworkOnly", method: "POST" },
      // Sign-in and sync must never be answered from a cache.
      { urlPattern: /\/api\/(?:auth|sync)\//, handler: "NetworkOnly", method: "GET" },
      { urlPattern: /\/api\/(?:auth|sync)\//, handler: "NetworkOnly", method: "POST" },
    ],
  },
});

const nextConfig: NextConfig = {
  // Loaded by Node at run time, not bundled: it is a CommonJS package.
  serverExternalPackages: ["web-push"],
};

export default withPWA(nextConfig);
