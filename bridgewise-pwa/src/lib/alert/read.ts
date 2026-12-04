import { authFetch, currentAccount } from "@/lib/auth/client";
import { hasAiConsent } from "@/lib/agent/consent";
import { coerceAlert } from "@/lib/alert/coerce";
import { readAlertOffline } from "@/lib/alert/fallback";
import { maskAlert } from "@/lib/alert/mask";
import type { AlertFields } from "@/lib/alert/types";

export type AlertReading = { fields: AlertFields; source: "ai" | "offline" };

/**
 * Reads an alert. The basic offline reader always runs first, on the phone.
 * When online and allowed, the masked text (no balances, no account numbers)
 * goes to the AI route and fills in what the basic reader missed. The text is
 * never stored.
 */
export async function readAlert(raw: string, opts: { useAi?: boolean } = {}): Promise<AlertReading> {
  const local = readAlertOffline(raw);
  const online = typeof navigator === "undefined" || navigator.onLine !== false;
  const allowed = (opts.useAi ?? true) && online && !!currentAccount() && hasAiConsent();
  if (!allowed) return { fields: local, source: "offline" };
  try {
    const res = await authFetch("/api/alert", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: maskAlert(raw) }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return { fields: local, source: "offline" };
    const ai = coerceAlert(((await res.json()) as { fields?: unknown }).fields);
    // The AI leads; anything it left blank is filled in from the basic reader.
    return {
      source: "ai",
      fields: {
        direction: ai.direction !== "unknown" ? ai.direction : local.direction,
        amount: ai.amount ?? local.amount,
        sender: ai.sender || local.sender,
        reference: ai.reference || local.reference,
        bank: ai.bank || local.bank,
        at: ai.at ?? local.at,
      },
    };
  } catch {
    return { fields: local, source: "offline" };
  }
}
