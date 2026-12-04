"use client";

import { focusOnce } from "@/lib/ui/focusOnce";
import { ArrowDown, ArrowLeft, ArrowUp, Copy, Mail, RefreshCw, Share2, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/components/auth/AuthGate";
import { authFetch } from "@/lib/auth/client";
import {
  MIN_DAYS,
  MIN_SALES,
  REPORT_PERIODS,
  type ReportNumbers,
  type ReportPeriod,
  type Readiness,
} from "@/lib/report/compute";
import { fetchAdvice, gather, loadSaved, type AdviceResult } from "@/lib/report/client";
import { reportToText } from "@/lib/report/text";
import type { ReportAdvice } from "@/lib/report/summary";

const naira = (n: number) => `${n < 0 ? "−" : ""}₦${Math.abs(Math.round(n)).toLocaleString("en-NG")}`;

function prettyDate(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

function stamp(ms: number): string {
  return new Date(ms).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** Green up arrow, orange down arrow, against the period of the same length before. */
function Delta({ pct, label }: { pct: number | null; label: string }) {
  if (pct === null) return <span className="text-[12px] text-[#93A098]">Nothing to compare with yet</span>;
  if (pct === 0) return <span className="text-[12px] font-bold text-[#5D6B63]">Same as {label}</span>;
  const up = pct > 0;
  const Icon = up ? ArrowUp : ArrowDown;
  return (
    <span className={`inline-flex items-center gap-1 text-[12px] font-bold ${up ? "text-[#047857]" : "text-[#C2410C]"}`}>
      <Icon className="size-3.5" strokeWidth={3} aria-hidden />
      {Math.abs(pct)}% {up ? "more" : "less"} than {label}
    </span>
  );
}

function Stat({
  label,
  value,
  sub,
  tone = "plain",
}: {
  label: string;
  value: string;
  sub?: React.ReactNode;
  tone?: "plain" | "green" | "amber";
}) {
  const bg = tone === "green" ? "bg-[#E4F1EA]" : tone === "amber" ? "bg-[#FFF1D9]" : "bg-white";
  return (
    <div className={`card flex flex-col gap-0.5 p-3.5 ${bg}`}>
      <p className="text-[12.5px] font-semibold text-[#5D6B63]">{label}</p>
      <p className="amount text-[22px] font-extrabold leading-tight tracking-tight text-[#0F1A14]">{value}</p>
      {sub ? <div className="mt-0.5">{sub}</div> : null}
    </div>
  );
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="card p-4">
      <h3 className="text-[15px] font-extrabold text-[#0F1A14]">{title}</h3>
      <div className="mt-2">{children}</div>
    </section>
  );
}

function Bullets({ items }: { items: string[] }) {
  if (items.length === 0) return <p className="text-[14px] text-[#5D6B63]">Nothing to say here this time.</p>;
  return (
    <ul className="flex flex-col gap-2">
      {items.map((t, i) => (
        <li key={i} className="flex gap-2 text-[14.5px] leading-snug text-[#0F1A14]">
          <span aria-hidden className="mt-2 size-1.5 shrink-0 rounded-full bg-[#0B4D35]" />
          <span>{t}</span>
        </li>
      ))}
    </ul>
  );
}

function AiCards({ advice }: { advice: ReportAdvice }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-[17px] font-extrabold leading-snug text-[#0F1A14]">{advice.headline}</p>
      <Block title="What is going well">
        <Bullets items={advice.goingWell} />
      </Block>
      <Block title="What needs attention">
        <Bullets items={advice.needsAttention} />
      </Block>
      <Block title="My advice">
        <Bullets items={advice.advice} />
      </Block>
      {advice.doFirst ? (
        <section className="rounded-[18px] bg-[#0B4D35] p-4 text-white">
          <h3 className="text-[15px] font-extrabold text-[#C8F169]">Do this first</h3>
          <p className="mt-1 text-[15px] leading-snug">{advice.doFirst}</p>
        </section>
      ) : null}
    </div>
  );
}

type AiState = { status: "idle" } | { status: "loading" } | { status: "done"; result: AdviceResult };

export function ReportScreen({ onClose, onGoStock }: { onClose: () => void; onGoStock?: () => void }) {
  const auth = useAuth();
  const [shown, setShown] = useState(false);
  const [period, setPeriod] = useState<ReportPeriod>("week");
  const [data, setData] = useState<{ numbers: ReportNumbers; readiness: Readiness } | null>(null);
  const [ai, setAi] = useState<AiState>({ status: "idle" });
  const [note, setNote] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const run = useRef(0);

  // Slide in.
  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(true));
    focusOnce(closeRef);
    return () => cancelAnimationFrame(id);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const load = useCallback(async (p: ReportPeriod, force = false) => {
    const mine = ++run.current;
    setNote(null);
    setAi({ status: "idle" });
    const g = await gather(p);
    if (mine !== run.current) return;
    setData(g);
    if (!g.readiness.ready) return;
    setAi({ status: "loading" });
    const result = await fetchAdvice(g.numbers, force);
    if (mine !== run.current) return;
    setAi({ status: "done", result });
  }, []);

  useEffect(() => {
    setData(null);
    void load(period);
  }, [period, load]);

  const n = data?.numbers ?? null;
  const advice: ReportAdvice | null =
    ai.status === "done" ? (ai.result.ok ? ai.result.advice : (ai.result.saved?.advice ?? null)) : null;
  const text = n ? reportToText(n, advice) : "";

  async function share() {
    if (!n) return;
    setNote(null);
    try {
      if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
        await navigator.share({ title: "My business report", text });
        return;
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
    }
    await copy();
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setNote("Copied. You can paste it into WhatsApp.");
    } catch {
      setNote("Your phone would not copy it. Press and hold the text to copy it.");
    }
  }

  async function email() {
    if (!n || sending) return;
    setSending(true);
    setNote(null);
    try {
      const res = await authFetch("/api/report/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      setNote(
        res.ok
          ? "Sent. Check your email."
          : res.status === 429
            ? "You have sent a few already. Try again in an hour."
            : "We could not send the email. Please try again.",
      );
    } catch {
      setNote("You are offline. Connect to the internet to email the report.");
    } finally {
      setSending(false);
    }
  }

  const word = period === "week" ? "the week before" : period === "month" ? "last month" : "the 30 days before";
  const result = ai.status === "done" ? ai.result : null;
  const savedNow = n ? loadSaved(n.period) : null;

  return (
    <div className="fixed inset-0 z-[60] flex justify-center">
      <div
        className="flex h-full w-full max-w-md flex-col bg-[#F3F6F4] transition-transform duration-300 ease-out motion-reduce:transition-none"
        style={{ transform: shown ? "translateX(0)" : "translateX(100%)" }}
        role="dialog"
        aria-modal="true"
        aria-label="Business report"
      >
        <header className="flex shrink-0 items-center gap-2 px-4 pb-2 pt-[max(1rem,env(safe-area-inset-top))]">
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Back to Money"
            className="icon-btn bg-white text-[#0B4D35] shadow-sm"
          >
            <ArrowLeft className="size-5" aria-hidden />
          </button>
          <h2 className="text-[20px] font-extrabold tracking-tight text-[#0F1A14]">Business report</h2>
        </header>

        <div className="flex shrink-0 gap-2 overflow-x-auto px-4 pb-3" role="group" aria-label="Period">
          {REPORT_PERIODS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPeriod(p.id)}
              aria-pressed={period === p.id}
              className={`shrink-0 rounded-full border px-3.5 py-1.5 text-[13px] font-bold ${
                period === p.id ? "border-[#0B4D35] bg-[#0B4D35] text-white" : "border-[#E3EAE6] bg-white text-[#5D6B63]"
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-[max(2rem,env(safe-area-inset-bottom))]">
          {!data || !n ? (
            <p className="py-10 text-center text-[15px] text-[#5D6B63]">Working out your numbers…</p>
          ) : !data.readiness.ready ? (
            <div className="card flex flex-col gap-2 p-5 text-center">
              <p className="text-[17px] font-extrabold text-[#0F1A14]">Keep recording sales and come back in a few days</p>
              <p className="text-[14.5px] leading-relaxed text-[#5D6B63]">
                A report needs at least {MIN_SALES} sold orders over {MIN_DAYS} different days to say anything useful. You
                have {data.readiness.sales} sold order{data.readiness.sales === 1 ? "" : "s"} over {data.readiness.days}{" "}
                day{data.readiness.days === 1 ? "" : "s"} so far.
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              <p className="text-[13px] font-semibold text-[#5D6B63]">
                Based on your records from {prettyDate(n.range.from)} to {prettyDate(n.range.to)}
              </p>

              {/* Numbers worked out by the app */}
              <div className="grid grid-cols-2 gap-2.5">
                <Stat label="Total sales" value={naira(n.totals.sales)} sub={<Delta pct={n.salesChange} label={word} />} tone="green" />
                <Stat label="Profit" value={naira(n.totals.profit)} sub={<Delta pct={n.profitChange} label={word} />} />
                <Stat label="Kept for restocking" value={naira(n.totals.capital)} sub={<span className="text-[12px] text-[#5D6B63]">Do not spend</span>} tone="amber" />
                <Stat label="Money spent" value={naira(n.totals.expenses)} sub={<span className="text-[12px] text-[#5D6B63]">{naira(n.totals.goodsBought)} on goods</span>} />
                <Stat label="Number of sales" value={String(n.totals.salesCount)} sub={<Delta pct={n.countChange} label={word} />} />
                <Stat
                  label="Average sale"
                  value={n.totals.averageSale === null ? "Not yet" : naira(n.totals.averageSale)}
                />
              </div>

              {n.missingCost.length > 0 ? (
                <div className="rounded-2xl bg-[#FFF1D9] px-4 py-3 text-[13.5px] font-semibold leading-snug text-[#7A4300]">
                  <p className="flex items-start gap-2">
                    <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                    Some items have no cost price, so your profit may look higher than it really is.
                  </p>
                  <p className="mt-1 pl-6 font-medium">{n.missingCost.slice(0, 6).join(", ")}</p>
                  {onGoStock ? (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onGoStock();
                      }}
                      className="mt-1 pl-6 font-extrabold underline underline-offset-2"
                    >
                      Open Stock to set the cost
                    </button>
                  ) : null}
                </div>
              ) : null}

              {n.bestByUnits.length > 0 ? (
                <Block title="Best sellers">
                  <p className="text-[12.5px] font-bold uppercase tracking-wide text-[#93A098]">Most sold</p>
                  <ul className="mt-1 divide-y divide-[#EEF3F0]">
                    {n.bestByUnits.map((p) => (
                      <li key={p.key} className="py-2 text-[14.5px]">
                        <div className="flex items-center justify-between gap-3">
                          <span className="min-w-0 truncate font-bold text-[#0F1A14]">{p.name}</span>
                          <span className="amount shrink-0 text-[#5D6B63]">{p.units} sold</span>
                        </div>
                        {p.types.length > 0 ? (
                          <p className="mt-0.5 text-[12.5px] text-[#5D6B63]">
                            {p.types.map((t) => `${t.label} ${t.units}`).join(" · ")}
                          </p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                  {n.bestByProfit.length > 0 ? (
                    <>
                      <p className="mt-3 text-[12.5px] font-bold uppercase tracking-wide text-[#93A098]">Most profit</p>
                      <ul className="mt-1 divide-y divide-[#EEF3F0]">
                        {n.bestByProfit.map((p) => (
                          <li key={p.key} className="flex items-center justify-between gap-3 py-2 text-[14.5px]">
                            <span className="min-w-0 truncate font-bold text-[#0F1A14]">{p.name}</span>
                            <span className="amount shrink-0 font-bold text-[#047857]">{naira(p.profit)}</span>
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : null}
                </Block>
              ) : null}

              {n.lowOrOut.length > 0 ? (
                <Block title="Low or out of stock">
                  <ul className="divide-y divide-[#EEF3F0]">
                    {n.lowOrOut.map((a) => (
                      <li key={a.name} className="flex items-center justify-between gap-3 py-2 text-[14.5px]">
                        <span className="min-w-0 truncate font-bold text-[#0F1A14]">
                          {a.name}
                          {a.types.length > 0 ? <span className="font-medium text-[#5D6B63]"> ({a.types.join(", ")})</span> : null}
                        </span>
                        <span className={`pill ${a.status === "out" ? "pill-red" : "pill-orange"}`}>
                          {a.status === "out" ? "Out of stock" : `${a.left} left`}
                        </span>
                      </li>
                    ))}
                  </ul>
                </Block>
              ) : null}

              {n.unsoldWithStock.length > 0 ? (
                <Block title="In stock but not selling">
                  <ul className="divide-y divide-[#EEF3F0]">
                    {n.unsoldWithStock.map((p) => (
                      <li key={p.name} className="flex items-center justify-between gap-3 py-2 text-[14.5px]">
                        <span className="min-w-0 truncate font-bold text-[#0F1A14]">{p.name}</span>
                        <span className="amount shrink-0 text-[#5D6B63]">{p.left} left</span>
                      </li>
                    ))}
                  </ul>
                </Block>
              ) : null}

              {n.busiestDays.length > 0 ? (
                <Block title="Busiest days">
                  <ul className="divide-y divide-[#EEF3F0]">
                    {n.busiestDays.map((d) => (
                      <li key={d.day} className="flex items-center justify-between gap-3 py-2 text-[14.5px]">
                        <span className="font-bold text-[#0F1A14]">{d.day}</span>
                        <span className="amount text-[#5D6B63]">
                          {d.count} sale{d.count === 1 ? "" : "s"} · {naira(d.sales)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </Block>
              ) : null}

              {n.customers.buyers > 0 ? (
                <Block title="Your customers">
                  <p className="text-[14.5px] text-[#0F1A14]">
                    {n.customers.buyers} named customer{n.customers.buyers === 1 ? "" : "s"} bought.{" "}
                    {n.customers.returning} came back, {n.customers.newBuyers} {n.customers.newBuyers === 1 ? "is" : "are"} new.
                  </p>
                  <ul className="mt-1 divide-y divide-[#EEF3F0]">
                    {n.customers.top.slice(0, 3).map((c) => (
                      <li key={c.name} className="flex items-center justify-between gap-3 py-2 text-[14.5px]">
                        <span className="min-w-0 truncate font-bold text-[#0F1A14]">{c.name}</span>
                        <span className="amount shrink-0 text-[#5D6B63]">{naira(c.spent)}</span>
                      </li>
                    ))}
                  </ul>
                </Block>
              ) : null}

              {n.inquiries.received > 0 ? (
                <Block title="Enquiries that became sales">
                  <p className="text-[14.5px] text-[#0F1A14]">
                    <b>{n.inquiries.becameSales}</b> of {n.inquiries.received} order{n.inquiries.received === 1 ? "" : "s"}{" "}
                    {n.inquiries.becameSales === 1 ? "was" : "were"} sold
                    {n.inquiries.conversion !== null ? ` (${n.inquiries.conversion}%)` : ""}.{" "}
                    {n.inquiries.stillWaiting > 0 ? `${n.inquiries.stillWaiting} still waiting for payment.` : ""}
                  </p>
                </Block>
              ) : null}

              {/* The AI's words about those numbers */}
              <h2 className="mt-2 text-[18px] font-extrabold tracking-tight text-[#0F1A14]">What it means</h2>
              {ai.status === "loading" || ai.status === "idle" ? (
                <div className="card flex items-center gap-3 p-4" role="status">
                  <RefreshCw className="size-5 shrink-0 animate-spin text-[#0B4D35]" aria-hidden />
                  <p className="text-[14.5px] text-[#5D6B63]">Writing your advice…</p>
                </div>
              ) : result && result.ok ? (
                <>
                  {result.fromSaved ? (
                    <p className="rounded-xl bg-white px-3 py-2 text-[13px] font-semibold text-[#5D6B63]" role="status">
                      Saved report from {stamp(result.savedAt)}
                      {result.outOfDate ? ". Your records have changed since. Connect to the internet to update it." : "."}
                    </p>
                  ) : null}
                  <AiCards advice={result.advice} />
                </>
              ) : result && !result.ok ? (
                <>
                  <div className="card flex flex-col gap-2 p-4" role="alert">
                    <p className="text-[14.5px] font-bold text-[#0F1A14]">
                      {result.code === "offline"
                        ? "You are offline, so we could not write new advice."
                        : result.code === "busy"
                          ? "That was a lot of reports in a short time. Please wait a little."
                          : result.code === "auth"
                            ? "Please log in again to get advice."
                            : "We could not write the advice just now."}
                    </p>
                    <button
                      type="button"
                      onClick={() => void load(period, true)}
                      className="btn btn-secondary !min-h-10 self-start !rounded-xl text-[14px]"
                    >
                      <RefreshCw className="size-4" aria-hidden />
                      Retry
                    </button>
                  </div>
                  {result.saved ? (
                    <>
                      <p className="rounded-xl bg-white px-3 py-2 text-[13px] font-semibold text-[#5D6B63]" role="status">
                        Saved report from {stamp(result.saved.savedAt)}
                      </p>
                      <AiCards advice={result.saved.advice} />
                    </>
                  ) : null}
                </>
              ) : null}

              {savedNow || advice ? null : null}

              {/* Share, copy, email */}
              <div className="mt-1 grid grid-cols-2 gap-2">
                <button type="button" onClick={() => void share()} className="btn btn-primary !min-h-11 text-[14px]">
                  <Share2 className="size-4" aria-hidden />
                  Share
                </button>
                <button type="button" onClick={() => void copy()} className="btn btn-quiet !min-h-11 text-[14px]">
                  <Copy className="size-4" aria-hidden />
                  Copy
                </button>
                {auth.account ? (
                  <button
                    type="button"
                    onClick={() => void email()}
                    disabled={sending}
                    className="btn btn-quiet col-span-2 !min-h-11 text-[14px]"
                  >
                    <Mail className="size-4" aria-hidden />
                    {sending ? "Sending…" : "Email me this report"}
                  </button>
                ) : null}
              </div>
              {note ? (
                <p className="rounded-xl bg-white px-3 py-2 text-[13.5px] font-semibold text-[#0B4D35]" role="status">
                  {note}
                </p>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
