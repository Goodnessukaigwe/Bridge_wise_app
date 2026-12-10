"use client";

import { useState } from "react";
import { REPORT_REASONS } from "@/lib/shop/config";

const FIELD =
  "w-full min-h-12 rounded-2xl border border-[#4A564E] bg-[#0E1311] px-4 text-[16px] text-white outline-none focus:border-[#C8F169] focus:ring-4 focus:ring-[#C8F169]/20";

/** A small 'Report this shop' form at the bottom of the buyer page. Reports are only stored. */
export function ReportShop({ slug }: { slug: string }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [contact, setContact] = useState("");
  const [website, setWebsite] = useState(""); // the hidden field
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<"form" | "sent">("form");
  const [problem, setProblem] = useState<string | null>(null);

  async function send() {
    if (busy) return;
    if (!reason) {
      setProblem("Please choose a reason.");
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const res = await fetch(`/api/store/${encodeURIComponent(slug)}/report`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason, note: note.trim(), contact: contact.trim(), website }),
      });
      if (res.ok) setState("sent");
      else if (res.status === 429) setProblem("Too many reports were sent from here just now. Please try again later.");
      else setProblem("We could not send your report. Please try again.");
    } catch {
      setProblem("We could not send your report. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <p className="mt-2 text-center">
        <button type="button" onClick={() => setOpen(true)} className="min-h-11 px-3 text-[13px] font-bold text-[#B6C2BB] underline underline-offset-2">
          Report this shop
        </button>
      </p>
    );
  }
  if (state === "sent") {
    return (
      <p className="mx-5 mt-4 rounded-2xl bg-[#1A211D] px-4 py-3 text-center text-[14px] font-semibold text-[#F4F7F5]" role="status">
        Thank you. Your report has been saved.
      </p>
    );
  }
  return (
    <form
      className="mx-5 mt-4 flex flex-col gap-3 rounded-2xl border border-[#37423B] p-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <h2 className="text-[16px] font-extrabold">Report this shop</h2>
      <label className="text-[14px] font-bold">
        Reason
        <select value={reason} onChange={(e) => setReason(e.target.value)} className={`${FIELD} mt-1`}>
          <option value="">Choose a reason</option>
          {REPORT_REASONS.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
      </label>
      <label className="text-[14px] font-bold">
        What happened? <span className="font-medium text-[#B6C2BB]">(optional)</span>
        <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={3} className={`${FIELD} mt-1 py-3`} />
      </label>
      <label className="text-[14px] font-bold">
        How can we reach you? <span className="font-medium text-[#B6C2BB]">(optional)</span>
        <input value={contact} onChange={(e) => setContact(e.target.value)} maxLength={80} className={`${FIELD} mt-1`} autoComplete="off" />
      </label>
      <div aria-hidden="true" style={{ position: "absolute", left: "-10000px", width: 1, height: 1, overflow: "hidden" }}>
        <label htmlFor="report-website">Website</label>
        <input id="report-website" name="website" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
      </div>
      <p className="text-[12.5px] text-[#B6C2BB]">OnRecord does not hold or move money between buyers and shops, so a report cannot get money back. It is saved for us to read.</p>
      {problem ? (
        <p className="rounded-xl bg-[#FFF1D9] px-3 py-2 text-[14px] font-semibold text-[#7A4300]" role="alert">
          {problem}
        </p>
      ) : null}
      <button type="submit" disabled={busy} className="min-h-12 rounded-2xl bg-[#C8F169] text-[16px] font-extrabold text-[#0E1311] disabled:opacity-60">
        {busy ? "Sending…" : "Send report"}
      </button>
      <button type="button" onClick={() => setOpen(false)} className="min-h-11 text-[14px] font-bold text-[#C8F169]">
        Cancel
      </button>
    </form>
  );
}
