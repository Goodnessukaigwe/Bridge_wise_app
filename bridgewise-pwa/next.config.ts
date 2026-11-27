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
    ],
  },
});

const nextConfig: NextConfig = {
  env: {
    // Show "Backup & sync" only when the server has everything it needs.
    // Only this on/off flag reaches the browser, never the keys themselves.
    NEXT_PUBLIC_BACKUP_ENABLED:
      process.env.GMAIL_USER?.trim() &&
      process.env.GMAIL_APP_PASSWORD?.trim() &&
      process.env.SUPABASE_SECRET_KEY?.trim() &&
      (process.env.AUTH_SECRET?.trim().length ?? 0) >= 32
        ? "1"
        : "",
  },
};

export default withPWA(nextConfig);
