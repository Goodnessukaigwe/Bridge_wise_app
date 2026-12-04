import { pushConfigured } from "@/lib/server/shopNotify";

export const runtime = "nodejs";

/** The public half of the push key. It is meant to be public. */
export async function GET() {
  if (!pushConfigured()) return Response.json({ error: "unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  return Response.json({ key: process.env.VAPID_PUBLIC_KEY!.trim() }, { headers: { "Cache-Control": "no-store" } });
}
