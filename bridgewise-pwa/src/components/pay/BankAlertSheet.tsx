"use client";

import { ClipboardPaste } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { ExpenseSheet } from "@/components/money/ExpenseSheet";
import { formatCommitError } from "@/components/orders/OrderStream";
import { Hint, Sheet } from "@/components/ui/Sheet";
import { markPaidFromAlert } from "@/lib/alert/apply";
import { readAlert } from "@/lib/alert/read";
import { isUnpaid, matchAlert, sentLine, type Candidate } from "@/lib/alert/match";
import type { AlertFields } from "@/lib/alert/types";
import { findUsed, fingerprintFromText, usedWarning, type UsedAlert } from "@/lib/alert/used";
import { isWalkInName } from "@/lib/ai/identity";
import { useAllSkus, useOrders } from "@/lib/db/hooks";
import { recordQuickSale } from "@/lib/db/transactions";
import { naira, orderAmount } from "@/lib/stock/model";
import type { Order } from "@/types/bridgewise";

type View =
  | { name: "entry" }
  | { name: "reading" }
  | { name: "result" }
  | { name: "pick" }
  | { name: "done"; text: string };

const CHECK_LINE = "Check your bank app before you hand over the goods.";
const nameOf = (o: Order) => (isWalkInName(o.customer_name) ? "this order" : `${o.customer_name}'s order`);

/**
 * 'Paste a bank alert'. The alert only ever produces a suggestion. An order
 * becomes paid when the vendor taps, and only through Confirm Sale. A pasted
 * alert is not proof of payment, so nothing here ever says 'verified'.
 */
export function BankAlertSheet({ initialText = "", onClose, onOpenOrder }: { initialText?: string; onClose: () => void; onOpenOrder?: (orderId: string) => void }) {
  const orders = useOrders();
  const skus = useAllSkus();
  const [text, setText] = useState(initialText);
  const [view, setView] = useState<View>(initialText ? { name: "reading" } : { name: "entry" });
  const [fields, setFields] = useState<AlertFields | null>(null);
  const [fp, setFp] = useState("");
  const [used, setUsed] = useState<UsedAlert | undefined>();
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [picked, setPicked] = useState<Order | null>(null);
  const [direction, setDirection] = useState<"credit" | "debit" | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [expenseOpen, setExpenseOpen] = useState(false);

  async function read(raw: string) {
    setView({ name: "reading" });
    setProblem(null);
    const r = await readAlert(raw);
    setFields(r.fields);
    const f = fingerprintFromText(raw, r.fields.amount);
    setFp(f);
    setUsed(findUsed(f));
    setSkipped(new Set());
    setPicked(null);
    setDirection(r.fields.direction === "unknown" ? null : r.fields.direction);
    // The alert text is dropped as soon as it is read. Only the fields are kept in this screen.
    setText("");
    setView({ name: "result" });
  }

  // Text shared from another app is read as soon as the screen opens.
  useEffect(() => {
    if (initialText) void read(initialText);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const unpaid = useMemo(() => (orders ?? []).filter(isUnpaid), [orders]);
  const candidates = useMemo<Candidate[]>(() => (fields && orders ? matchAlert({ ...fields, direction: direction ?? "credit" }, orders).candidates : []), [fields, orders, direction]);
  const current: Candidate | null = useMemo(() => {
    if (picked) {
      const total = orderAmount(picked);
      return { order: picked, score: 0, label: "Possible", total, amountDiffers: fields?.amount != null && total !== null && Math.abs(total - fields.amount) >= 0.5, byCode: false };
    }
    return candidates.find((c) => !skipped.has(c.order.order_id)) ?? null;
  }, [picked, candidates, skipped, fields]);
  const others = candidates.filter((c) => c.order.order_id !== current?.order.order_id && !skipped.has(c.order.order_id)).slice(0, 2);

  async function markPaid(c: Candidate) {
    if (!fields || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const r = await markPaidFromAlert(c.order.order_id, fields, fp, c.order.customer_name);
      if (r.ok && r.outcome === "committed") {
        setView({ name: "done", text: "Marked as sold. Your stock and money are updated." });
      } else if (r.ok) {
        setProblem("This order is already done, so nothing changed.");
      } else {
        setProblem(formatCommitError(r, skus ?? []) ?? "That could not be done. Nothing was changed.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function asQuickSale() {
    if (!fields?.amount || busy) return;
    setBusy(true);
    try {
      const r = await recordQuickSale([{ kind: "other", amount: fields.amount, note: "Bank transfer" }]);
      if (r.ok) setView({ name: "done", text: `Recorded ${naira(fields.amount)} as a quick sale.` });
      else setProblem("That could not be recorded. Nothing was changed.");
    } finally {
      setBusy(false);
    }
  }

  const btnMain = "btn btn-primary min-h-[54px] text-[16.5px]";
  const warn = used ? (
    <p className="rounded-2xl bg-[#FDECEC] px-4 py-3 text-[14px] font-bold text-[#9A2B2B]" role="alert">
      {usedWarning(used)}
    </p>
  ) : null;
  const checkLine = <p className="rounded-2xl bg-[#FFF1D9] px-4 py-3 text-[14px] font-bold text-[#7A4300]">{CHECK_LINE}</p>;

  return (
    <Sheet title="Paste a bank alert" onClose={onClose} z={60}>
      {view.name === "entry" ? (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) void read(text);
          }}
        >
          <p className="text-[14px] text-[#556259]">Paste the alert you got from your bank or wallet. We suggest which order it may pay for. You decide.</p>
          <label className="label">
            The alert
            <textarea value={text} onChange={(e) => setText(e.target.value)} rows={5} className="field mt-1 !min-h-32 py-3" placeholder="Paste the alert text here" />
          </label>
          {typeof navigator !== "undefined" && navigator.clipboard?.readText ? (
            <button
              type="button"
              className="btn btn-secondary min-h-12"
              onClick={async () => {
                try {
                  setText(await navigator.clipboard.readText());
                } catch {
                  setProblem("Could not read what you copied. Paste it into the box instead.");
                }
              }}
            >
              <ClipboardPaste className="size-5" aria-hidden />
              Paste what I copied
            </button>
          ) : null}
          <p className="text-[12.5px] text-[#556259]">
            Balances and account numbers are removed on your phone before anything is sent to be read, and the alert is not kept. With no internet, a simpler reader on your phone does the job.
          </p>
          {problem ? <Hint>{problem}</Hint> : null}
          <button type="submit" disabled={!text.trim()} className={btnMain}>
            Read the alert
          </button>
        </form>
      ) : null}

      {view.name === "reading" ? <p className="py-8 text-center text-[15px] text-[#556259]">Reading the alert…</p> : null}

      {view.name === "result" && fields ? (
        <div className="flex flex-col gap-3">
          {warn}
          {fields.amount === null ? (
            <>
              <p className="text-[16px] font-bold text-[#0F1A14]">We could not find an amount in that alert.</p>
              <button type="button" className={btnMain} onClick={() => setView({ name: "entry" })}>
                Try again
              </button>
            </>
          ) : direction === null ? (
            <>
              <p className="text-[16px] font-bold text-[#0F1A14]">We could not tell if {naira(fields.amount)} came in or went out.</p>
              <button type="button" className={btnMain} onClick={() => setDirection("credit")}>
                Money came in
              </button>
              <button type="button" className="btn btn-secondary min-h-12" onClick={() => setDirection("debit")}>
                Money went out
              </button>
              <button type="button" className="min-h-11 text-[14.5px] font-bold text-[#556259]" onClick={onClose}>
                Ignore
              </button>
            </>
          ) : direction === "debit" ? (
            <>
              <p className="text-[16px] font-bold text-[#0F1A14]">This looks like money leaving your account.</p>
              <p className="text-[15px] text-[#2F3D35]">{naira(fields.amount)}{fields.reference ? `, ${fields.reference}` : ""}</p>
              <button type="button" className={btnMain} onClick={() => setExpenseOpen(true)}>
                Add as an expense
              </button>
              <button type="button" className="min-h-11 text-[14.5px] font-bold text-[#556259]" onClick={onClose}>
                Ignore
              </button>
            </>
          ) : current ? (
            <>
              <div className="flex items-center gap-2">
                <span className={`pill ${current.label === "Very likely" ? "pill-green" : "pill-amber"}`}>{picked ? "You picked this" : current.label}</span>
                <span className="text-[13px] text-[#556259]">A suggestion only</span>
              </div>
              {current.amountDiffers && current.total !== null ? (
                <p className="text-[18px] font-extrabold leading-snug text-[#0F1A14]">
                  {fields.sender.trim() || "Someone"} sent {naira(fields.amount!)} but the order is {naira(current.total)}.
                </p>
              ) : current.total === null ? (
                <p className="text-[18px] font-extrabold leading-snug text-[#0F1A14]">
                  {sentLine(fields)} {nameOf(current.order)} has no amount yet.
                </p>
              ) : (
                <p className="text-[18px] font-extrabold leading-snug text-[#0F1A14]">
                  {sentLine(fields)} Mark {nameOf(current.order)} as paid?
                </p>
              )}
              <p className="text-[13.5px] text-[#556259]">
                {isWalkInName(current.order.customer_name) ? "Order" : current.order.customer_name}
                {current.total !== null ? ` · ${naira(current.total)}` : ""}
                {current.order.link_code ? ` · code ${current.order.link_code}` : ""}
              </p>
              {current.amountDiffers && current.total !== null ? (
                <p className="text-[13.5px] text-[#556259]">Part payments are not supported yet. You can mark it as paid anyway, or leave it.</p>
              ) : null}
              {checkLine}
              {problem ? <Hint>{problem}</Hint> : null}
              {current.total === null ? (
                <button type="button" className={btnMain} onClick={() => onOpenOrder?.(current.order.order_id) ?? onClose()}>
                  Open the order and add the amount
                </button>
              ) : (
                <button type="button" disabled={busy} className="btn btn-success min-h-[54px] text-[16.5px]" onClick={() => void markPaid(current)}>
                  {current.amountDiffers ? "Mark as paid anyway" : "Mark as paid"}
                </button>
              )}
              <div className="flex gap-2">
                <button
                  type="button"
                  className="btn btn-quiet min-h-12 flex-1"
                  onClick={() => {
                    if (picked) setPicked(null);
                    else setSkipped((s) => new Set(s).add(current.order.order_id));
                  }}
                >
                  Not this order
                </button>
                <button type="button" className="btn btn-quiet min-h-12 flex-1" onClick={() => setView({ name: "pick" })}>
                  Pick another order
                </button>
              </div>
              {others.length > 0 && !picked ? (
                <div>
                  <p className="mb-1 text-[13px] font-extrabold text-[#556259]">Other possible orders</p>
                  <ul className="card divide-y divide-[#EEF3F0] px-3">
                    {others.map((c) => (
                      <li key={c.order.order_id}>
                        <button type="button" onClick={() => setPicked(c.order)} className="flex min-h-12 w-full items-center justify-between gap-2 text-left text-[14.5px]">
                          <span className="min-w-0 truncate font-bold">{isWalkInName(c.order.customer_name) ? "Order" : c.order.customer_name}</span>
                          <span className="amount shrink-0 font-extrabold">{c.total !== null ? naira(c.total) : "No amount"}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </>
          ) : (
            <>
              <p className="text-[18px] font-extrabold text-[#0F1A14]">No order matches {naira(fields.amount)}</p>
              {fields.sender ? <p className="text-[14px] text-[#556259]">Sent by {fields.sender}.</p> : null}
              {checkLine}
              {problem ? <Hint>{problem}</Hint> : null}
              <button type="button" disabled={busy} className={btnMain} onClick={() => void asQuickSale()}>
                Record as a quick sale
              </button>
              {unpaid.length > 0 ? (
                <button type="button" className="btn btn-secondary min-h-12" onClick={() => setView({ name: "pick" })}>
                  Pick an order myself
                </button>
              ) : null}
              <button type="button" className="min-h-11 text-[14.5px] font-bold text-[#556259]" onClick={onClose}>
                Ignore
              </button>
            </>
          )}
        </div>
      ) : null}

      {view.name === "pick" ? (
        <div className="flex flex-col gap-2">
          <p className="text-[15px] font-bold text-[#0F1A14]">Which order is it for?</p>
          {unpaid.length === 0 ? (
            <p className="text-[14px] text-[#556259]">No orders are waiting for payment.</p>
          ) : (
            <ul className="card divide-y divide-[#EEF3F0] px-3">
              {unpaid.map((o) => (
                <li key={o.order_id}>
                  <button
                    type="button"
                    onClick={() => {
                      setPicked(o);
                      setView({ name: "result" });
                    }}
                    className="flex min-h-14 w-full items-center justify-between gap-2 text-left"
                  >
                    <span className="min-w-0 truncate text-[15px] font-bold">{isWalkInName(o.customer_name) ? "Order" : o.customer_name}</span>
                    <span className="amount shrink-0 text-[15px] font-extrabold">{orderAmount(o) !== null ? naira(orderAmount(o)!) : "No amount"}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <button type="button" className="min-h-11 text-[14.5px] font-bold text-[#11674A]" onClick={() => setView({ name: "result" })}>
            Back
          </button>
        </div>
      ) : null}

      {view.name === "done" ? (
        <div className="flex flex-col gap-3 py-2">
          <p className="text-[17px] font-extrabold text-[#0F1A14]">{view.text}</p>
          <button type="button" className={btnMain} onClick={onClose}>
            Done
          </button>
        </div>
      ) : null}

      {expenseOpen && fields ? (
        <ExpenseSheet
          z={70}
          initialAmount={fields.amount}
          initialWhat={fields.reference}
          onClose={() => setExpenseOpen(false)}
          onSaved={() => {
            setExpenseOpen(false);
            setView({ name: "done", text: "Expense added." });
          }}
        />
      ) : null}
    </Sheet>
  );
}
