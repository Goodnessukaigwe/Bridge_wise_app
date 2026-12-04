"use client";

import { useEffect, useState } from "react";
import { Hint } from "@/components/ui/Sheet";
import { disablePush, enablePush, isIphone, pushState, sendTest, type PushState } from "@/lib/shop/push";

/** 'Tell me when an order comes in'. The phone's permission box only appears after the vendor taps the switch. */
export function NotificationsSetting() {
  const [state, setState] = useState<PushState | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void pushState().then(setState);
  }, []);

  if (state === null) return null;
  const on = state === "on";

  async function toggle() {
    if (busy) return;
    setBusy(true);
    setNote(null);
    if (on) {
      await disablePush();
      setState(await pushState());
    } else {
      const r = await enablePush();
      setState(await pushState());
      if (!r.ok) {
        setNote(
          r.reason === "denied"
            ? "Notifications are blocked for OnRecord. Turn them on in your phone's settings, then try again."
            : r.reason === "not_set_up"
              ? "Notifications are not set up on the server yet."
              : r.reason === "unsupported"
                ? "This phone or browser cannot show notifications."
                : "We could not turn it on. Check your internet and try again.",
        );
      }
    }
    setBusy(false);
  }

  return (
    <div className="card flex flex-col gap-2 px-4 py-3">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-extrabold text-[#0F1A14]">Tell me when an order comes in</p>
          <p className="text-[13px] text-[#556259]">Your phone shows a short message like {"'New order from Chioma'"} even when OnRecord is closed.</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="Tell me when an order comes in"
          disabled={busy || state === "unsupported" || state === "needs_install"}
          onClick={() => void toggle()}
          className={`relative h-8 w-14 shrink-0 rounded-full transition-colors disabled:opacity-50 ${on ? "bg-[#0B4D35]" : "bg-[#C9D6CF]"}`}
        >
          <span className={`absolute top-1 size-6 rounded-full bg-white shadow transition-all ${on ? "left-7" : "left-1"}`} />
        </button>
      </div>
      {state === "needs_install" ? (
        <div className="rounded-xl bg-[#FFF1D9] px-3 py-2 text-[13.5px] text-[#7A4300]">
          <p className="font-bold">{isIphone() ? "On iPhone, add OnRecord to your Home Screen first." : "Add OnRecord to your Home Screen first."}</p>
          <ol className="mt-1 list-decimal pl-5">
            <li>Tap the Share button in Safari (the square with an arrow).</li>
            <li>Scroll down and tap {"'Add to Home Screen'"}, then {"'Add'"}.</li>
            <li>Open OnRecord from its new icon and come back here.</li>
          </ol>
        </div>
      ) : null}
      {state === "blocked" ? <Hint>Notifications are blocked for OnRecord. Turn them on in your phone&apos;s settings.</Hint> : null}
      {state === "unsupported" ? <Hint>This phone or browser cannot show notifications.</Hint> : null}
      {on ? (
        <button
          type="button"
          onClick={async () => {
            setNote("Sending…");
            const r = await sendTest();
            setNote(
              r === "sent"
                ? "Sent. It should arrive in a few seconds."
                : r === "none"
                  ? "Nothing to send to yet. Turn the switch off and on again."
                  : r === "not_set_up"
                    ? "Notifications are not set up on the server yet."
                    : "We could not send it. Check your internet and try again.",
            );
          }}
          className="min-h-11 self-start text-[14px] font-bold text-[#11674A] underline underline-offset-2"
        >
          Send me a test notification
        </button>
      ) : null}
      {note ? <Hint>{note}</Hint> : null}
    </div>
  );
}
