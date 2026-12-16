"use client";

import { receivedBetween, usePayBook } from "@/lib/payments/hooks";
import { ChevronRight, Share2 } from "lucide-react";
import { AssistantButton } from "@/components/shell/AssistantButton";
import { useMemo, useState } from "react";
import { MiniBars } from "@/components/money/MiniBars";
import { ReportScreen } from "@/components/report/ReportScreen";
import { greeting, useShop, useSyncLine } from "@/components/shell/TopBar";
import { CountUp } from "@/components/ui/CountUp";
import { todayDateKey } from "@/lib/db/dexie";
import { useAllLedger, useDailyStatement, useOrders, useSkus } from "@/lib/db/hooks";
import { weekSoFar } from "@/lib/money/periods";
import { groupProducts, naira, orderAmount, orderLinesText } from "@/lib/stock/model";
import type { Order } from "@/types/bridgewise";

function newest(a: Order, b: Order) {
  if (a.date_key !== b.date_key) return b.date_key.localeCompare(a.date_key);
  return b.seq - a.seq;
}

/** The week against the same days last week, in plain words. */
export function weekWords(thisWeek: number, lastWeek: number): string {
  if (thisWeek === 0 && lastWeek === 0) return "No sales yet this week";
  const diff = thisWeek - lastWeek;
  if (diff === 0) return "Same as the same days last week";
  return `${naira(Math.abs(diff))} ${diff > 0 ? "more" : "less"} than the same days last week`;
}

type Need = { key: string; kind: "order" | "product"; id: string; title: string; sub: string; amount?: string };

/** The home dashboard: today only. */
export function HomeScreen({
  onOpenProfile,
  onOpenShopLink,
  onAsk,
  onGoMoney,
  onGoStock,
  onOpenOrder,
  onOpenProduct,
}: {
  onOpenProfile: () => void;
  onOpenShopLink: () => void;
  onAsk: () => void;
  onGoMoney: () => void;
  onGoStock: () => void;
  onOpenOrder: (orderId: string) => void;
  onOpenProduct: (key: string) => void;
}) {
  const today = todayDateKey();
  const statement = useDailyStatement(today);
  const ledger = useAllLedger();
  const orders = useOrders();
  const skus = useSkus();
  const shop = useShop();
  const line = useSyncLine();
  const book = usePayBook();
  const [reportOpen, setReportOpen] = useState(false);

  const needs = useMemo<Need[]>(() => {
    const out: Need[] = [];
    const pending = (orders ?? [])
      .filter((o) => o.status === "PENDING_INQUIRY" && !o.ledger_committed)
      .sort(newest);
    for (const o of pending) {
      const a = orderAmount(o);
      out.push({
        key: `o-${o.order_id}`,
        kind: "order",
        id: o.order_id,
        title: o.customer_name,
        sub: `Has not paid${o.items.length > 0 ? ` · ${orderLinesText(o)}` : ""}`,
        amount: a === null ? "Price not set" : naira(a),
      });
    }
    for (const g of groupProducts(skus ?? [])) {
      if (g.kind !== "counted" || g.out === 0) continue;
      out.push({
        key: `p-${g.key}`,
        kind: "product",
        id: g.key,
        title: g.name,
        sub: g.hasTypes ? `${g.out} of ${g.items.length} types finished` : "Finished",
      });
    }
    return out;
  }, [orders, skus]);

  const week = useMemo(() => (ledger ? weekSoFar(ledger, today) : null), [ledger, today]);

  const sales = statement?.total_sales ?? 0;
  const keep = statement?.protected_capital ?? 0;
  const profit = statement?.net_profit ?? 0;
  const expenses = statement?.total_expenses ?? 0;
  const shown = needs.slice(0, 3);

  return (
    <section className="flex min-h-full flex-col pb-24">
      {/* Today's money, with the slim top bar inside the green block */}
      <div className="rounded-b-[28px] bg-[#0B4D35] px-4 pb-4 pt-3 text-white">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onOpenProfile}
            aria-label="Your shop, customers and account"
            className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#C8F169] text-[16px] font-extrabold text-[#0B4D35]"
          >
            {shop.logo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={shop.logo} alt="" className="size-full object-cover" />
            ) : (
              (shop.name || "O").trim().charAt(0).toUpperCase()
            )}
          </button>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[11.5px] font-semibold text-white/80">{greeting()}</p>
            {line.needsAction ? (
              <button
                type="button"
                disabled={!line.onTap}
                onClick={() => line.onTap?.()}
                role="status"
                className="block max-w-full truncate text-left text-[14px] font-extrabold text-[#FCE7A8]"
              >
                {line.text}
              </button>
            ) : (
              <p className="truncate text-[16px] font-extrabold leading-tight tracking-tight">{shop.name || "Your shop"}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onOpenShopLink}
            aria-label="Share my shop link"
            className="flex size-11 shrink-0 items-center justify-center rounded-full bg-white/15 text-white active:bg-white/25"
          >
            <Share2 className="size-5" aria-hidden />
          </button>
          <AssistantButton onAsk={onAsk} tone="dark" />
        </div>

        <button type="button" onClick={onGoMoney} className="mt-3 block w-full text-left">
          <span className="block text-[12.5px] font-bold text-white/85">Total balance, today</span>
          <span className="amount mt-0.5 block text-[36px] font-extrabold leading-tight tracking-tight">
            <CountUp value={sales} format={naira} />
          </span>
        </button>
        <div className="mt-2.5 grid grid-cols-2 gap-2.5">
          <div className="rounded-2xl bg-white/13 px-3 py-2">
            <p className="text-[11.5px] font-bold text-white/90">Your profit</p>
            <p className="amount text-[17px] font-extrabold">
              {profit < 0 ? "−" : ""}
              {naira(Math.abs(profit))}
            </p>
          </div>
          <div className="rounded-2xl bg-white/13 px-3 py-2">
            <p className="text-[11.5px] font-bold text-white/90">Keep for restock</p>
            <p className="amount text-[17px] font-extrabold text-[#C8F169]">{naira(keep)}</p>
          </div>
        </div>
        {expenses > 0 ? (
          <p className="mt-2 text-[12.5px] font-semibold text-white/85">
            Expenses {naira(expenses)}, already taken off your profit
          </p>
        ) : null}
        {/* Smaller lines: your keep and profit only count money you have been paid. */}
        <p className="amount mt-1 text-[12.5px] font-semibold text-white/85">
          Received {naira(receivedBetween(book.payments, today, today))} · Still owed to you {naira(book.owed)}
        </p>
      </div>

      <div className="flex flex-col gap-4 px-4 pt-4">
        <div>
          <h2 className="mb-1 px-1 text-[15px] font-extrabold text-[#0F1A14]">
            Needs you{needs.length > 0 ? ` · ${needs.length}` : ""}
          </h2>
          {needs.length === 0 ? (
            <p className="card px-4 py-4 text-[14px] text-[#5D6B63]">Nothing needs you right now.</p>
          ) : (
            <ul className="card divide-y divide-[#EEF3F0] px-4">
              {shown.map((n) => (
                <li key={n.key}>
                  <button
                    type="button"
                    onClick={() => (n.kind === "order" ? onOpenOrder(n.id) : onOpenProduct(n.id))}
                    className="flex min-h-14 w-full items-center gap-3 py-2 text-left"
                  >
                    <span
                      aria-hidden
                      className={`flex size-10 shrink-0 items-center justify-center rounded-[13px] text-[15px] font-extrabold ${
                        n.kind === "order" ? "bg-[#FFF1D9] text-[#8F5A00]" : "bg-[#FDECEC] text-[#B93A3A]"
                      }`}
                    >
                      {n.title.trim().charAt(0).toUpperCase() || "?"}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14.5px] font-bold text-[#0F1A14]">{n.title}</span>
                      <span className="block truncate text-[12.5px] text-[#556259]">{n.sub}</span>
                    </span>
                    {n.amount ? (
                      <span className="amount shrink-0 text-[15px] font-extrabold text-[#8F5A00]">{n.amount}</span>
                    ) : (
                      <ChevronRight className="size-4 shrink-0 text-[#556259]" aria-hidden />
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <section className="card p-4" aria-label="This week">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[15px] font-extrabold text-[#0F1A14]">This week</h2>
            <button
              type="button"
              onClick={() => setReportOpen(true)}
              className="flex min-h-11 items-center text-[13px] font-extrabold text-[#11674A]"
            >
              Business report ›
            </button>
          </div>
          {week ? (
            <>
              <p className={`text-[13px] font-bold ${week.change >= 0 ? "text-[#047857]" : "text-[#C2410C]"}`}>
                {weekWords(week.thisWeek, week.lastWeek)}
              </p>
              <div className="mt-3">
                <MiniBars chart={week.chart} height={64} />
              </div>
            </>
          ) : (
            <p className="mt-2 text-[14px] text-[#5D6B63]">Loading…</p>
          )}
        </section>
      </div>

      {reportOpen ? <ReportScreen onClose={() => setReportOpen(false)} onGoStock={onGoStock} /> : null}
    </section>
  );
}
