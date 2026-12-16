"use client";

import { receivedBetween, usePayBook } from "@/lib/payments/hooks";
import { ArrowLeft, ArrowRight, FileText, TriangleAlert } from "lucide-react";
import { useMemo, useState } from "react";
import { ProductGrowth } from "@/components/finance/ProductGrowth";
import { MiniBars } from "@/components/money/MiniBars";
import { ReportScreen } from "@/components/report/ReportScreen";
import { CountUp } from "@/components/ui/CountUp";
import { AssistantButton } from "@/components/shell/AssistantButton";
import { Panel } from "@/components/ui/Panel";
import { todayDateKey } from "@/lib/db/dexie";
import { useAllLedger, useAllSkus, useOrders } from "@/lib/db/hooks";
import {
  MONEY_PERIODS,
  canGoBack,
  canGoForward,
  chartFor,
  expenseList,
  firstDay,
  keepByProduct,
  moneyFor,
  periodLabel,
  rangeFor,
  salesList,
  shiftAnchor,
  type MoneyPeriod,
} from "@/lib/money/periods";
import { buildSaleLines } from "@/lib/stats/productStats";
import { naira } from "@/lib/stock/model";

type DrillTab = "total" | "keep" | "profit";

function shortDate(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function Row({ title, sub, amount, tone }: { title: string; sub?: string; amount: string; tone?: "green" | "plain" }) {
  return (
    <li className="flex min-h-12 items-center justify-between gap-3 py-2">
      <span className="min-w-0">
        <span className="block truncate text-[14.5px] font-bold text-[#0F1A14]">{title}</span>
        {sub ? <span className="block truncate text-[12.5px] text-[#556259]">{sub}</span> : null}
      </span>
      <span className={`amount shrink-0 text-[15px] font-extrabold ${tone === "green" ? "text-[#11674A]" : "text-[#0F1A14]"}`}>{amount}</span>
    </li>
  );
}

/** Money tab: one layout for every period. */
export function MoneyScreen({ onGoStock, onAsk }: { onGoStock?: () => void; onAsk?: () => void }) {
  const today = todayDateKey();
  const ledger = useAllLedger();
  const orders = useOrders();
  const skus = useAllSkus();
  const [period, setPeriod] = useState<MoneyPeriod>("day");
  const [anchor, setAnchor] = useState(today);
  const [drill, setDrill] = useState<DrillTab | null>(null);
  const [report, setReport] = useState(false);
  const [products, setProducts] = useState(false);
  const [costOpen, setCostOpen] = useState(false);

  const first = useMemo(() => (ledger && orders ? firstDay(ledger, orders, today) : today), [ledger, orders, today]);
  const range = rangeFor(period, anchor, today, first);
  const book = usePayBook();
  const n = useMemo(() => (ledger ? moneyFor(ledger, range) : null), [ledger, range.from, range.to]); // eslint-disable-line react-hooks/exhaustive-deps
  const chart = useMemo(() => (ledger ? chartFor(period, range, ledger, today) : null), [ledger, period, range.from, range.to, today]); // eslint-disable-line react-hooks/exhaustive-deps
  const missingCost = useMemo(() => {
    if (!ledger || !orders) return [] as string[];
    const lines = buildSaleLines(ledger.filter((e) => e.date_key >= range.from && e.date_key <= range.to), orders, skus ?? []);
    return [...new Set(lines.filter((l) => l.costMissing).map((l) => l.name))];
  }, [ledger, orders, skus, range.from, range.to]);

  if (!ledger || !orders || !n || !chart) {
    return (
      <section className="flex min-h-full flex-col items-center justify-center px-6 py-10 text-center">
        <h1 className="page-title">Money</h1>
        <p className="mt-3 text-[15px] text-[#5D6B63]">Loading your money…</p>
      </section>
    );
  }

  const back = canGoBack(period, anchor, today, first);
  const forward = canGoForward(period, anchor, today, first);
  const label = periodLabel(period, anchor, today, first);

  return (
    <section className="flex min-h-full flex-col gap-3 px-4 pb-8 pt-2">
      <div className="flex items-center gap-2">
        <h1 className="page-title flex-1">Money</h1>
        {onAsk ? <AssistantButton onAsk={onAsk} /> : null}
      </div>

      <div role="group" aria-label="Period" className="flex gap-1 rounded-2xl bg-[#E7EEEA] p-1">
        {MONEY_PERIODS.map((p) => (
          <button
            key={p.id}
            type="button"
            aria-pressed={period === p.id}
            onClick={() => {
              setPeriod(p.id);
              setAnchor(today);
            }}
            className={`min-h-11 flex-1 rounded-xl text-[13px] font-extrabold ${
              period === p.id ? "bg-white text-[#0B4D35] shadow-sm" : "text-[#556259]"
            }`}
          >
            {p.label}
          </button>
        ))}
      </div>

      <div className="flex items-center justify-between gap-2">
        {period === "all" ? null : (
          <button
            type="button"
            onClick={() => setAnchor(shiftAnchor(period, anchor, -1))}
            disabled={!back}
            aria-label={period === "day" ? "Day before" : period === "week" ? "Week before" : "Month before"}
            className="icon-btn border border-[#E3EAE6] bg-white text-[#0B4D35]"
          >
            <ArrowLeft className="size-5" aria-hidden />
          </button>
        )}
        <p className="min-w-0 flex-1 text-center text-[14px] font-extrabold text-[#0F1A14]" aria-live="polite">
          {label}
        </p>
        {period === "all" ? null : (
          <button
            type="button"
            onClick={() => setAnchor(shiftAnchor(period, anchor, 1))}
            disabled={!forward}
            aria-label={period === "day" ? "Day after" : period === "week" ? "Week after" : "Month after"}
            className="icon-btn border border-[#E3EAE6] bg-white text-[#0B4D35]"
          >
            <ArrowRight className="size-5" aria-hidden />
          </button>
        )}
      </div>

      <button
        type="button"
        onClick={() => setDrill("total")}
        className="rounded-[22px] bg-[#0B4D35] p-4 text-left text-white active:scale-[0.99]"
      >
        <span className="block text-[12.5px] font-bold text-white/85">Total balance</span>
        <span className="amount mt-0.5 block text-[34px] font-extrabold leading-tight tracking-tight">
          <CountUp value={n.total} format={naira} />
        </span>
        <span className="block text-[12.5px] font-semibold text-white/80">Money received from sales</span>
      </button>

      <div className="grid grid-cols-2 gap-2.5">
        <button
          type="button"
          onClick={() => setDrill("keep")}
          className="card flex min-h-[76px] flex-col justify-center border-l-4 !border-l-[#D99A2B] px-3.5 py-2 text-left"
        >
          <span className="text-[12.5px] font-bold text-[#556259]">Keep for restock</span>
          <span className="amount text-[19px] font-extrabold text-[#0F1A14]">{naira(n.keep)}</span>
        </button>
        <button
          type="button"
          onClick={() => setDrill("profit")}
          className="card flex min-h-[76px] flex-col justify-center border-l-4 !border-l-[#2BB673] px-3.5 py-2 text-left"
        >
          <span className="text-[12.5px] font-bold text-[#556259]">Your profit</span>
          <span className={`amount text-[19px] font-extrabold ${n.profit < 0 ? "text-[#B93A3A]" : "text-[#0F1A14]"}`}>
            {n.profit < 0 ? "−" : ""}
            {naira(Math.abs(n.profit))}
          </span>
        </button>
      </div>

      {n.expenses > 0 ? (
        <p className="px-1 text-[13.5px] font-semibold text-[#556259]">
          Expenses {naira(n.expenses)}, already taken off your profit
        </p>
      ) : null}

      <p className="amount px-1 text-[13px] font-semibold text-[#556259]">
        Received {naira(receivedBetween(book.payments, range.from, range.to))} · Still owed to you {naira(book.owed)}
      </p>

      {missingCost.length > 0 ? (
        <div className="rounded-2xl bg-[#FFF1D9] px-4 py-3 text-[#7A4300]">
          <button
            type="button"
            onClick={() => setCostOpen(!costOpen)}
            aria-expanded={costOpen}
            className="flex min-h-11 w-full items-start gap-2 text-left text-[13.5px] font-semibold leading-snug"
          >
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            Some items have no cost price, so your profit may look higher than it really is.
          </button>
          {costOpen ? (
            <div className="mt-1 text-[13.5px]">
              <ul className="list-disc pl-6">
                {missingCost.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
              {onGoStock ? (
                <button type="button" onClick={onGoStock} className="mt-1 min-h-11 font-extrabold underline underline-offset-2">
                  Open Stock to set the cost
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <section className="card p-4" aria-label={chart.title}>
        <h2 className="mb-2 text-[14px] font-extrabold text-[#0F1A14]">{chart.title}</h2>
        {chart.values.every((v) => v === 0) ? (
          <p className="py-4 text-center text-[13.5px] text-[#556259]">No sales in this time.</p>
        ) : (
          <MiniBars chart={chart} height={72} />
        )}
      </section>

      <div className="flex flex-wrap gap-x-5">
        <button type="button" onClick={() => setReport(true)} className="flex min-h-11 items-center gap-1.5 text-[14px] font-extrabold text-[#11674A]">
          <FileText className="size-4" aria-hidden />
          Business report ›
        </button>
        <button type="button" onClick={() => setProducts(true)} className="flex min-h-11 items-center text-[14px] font-extrabold text-[#11674A]">
          Product results ›
        </button>
      </div>

      {drill ? (
        <WhereFrom
          start={drill}
          label={label}
          n={n}
          onClose={() => setDrill(null)}
          sales={salesList(ledger, orders, range)}
          products={keepByProduct(ledger, orders, skus ?? [], range)}
          expenses={expenseList(ledger, range)}
        />
      ) : null}
      {report ? <ReportScreen onClose={() => setReport(false)} onGoStock={onGoStock} /> : null}
      {products ? (
        <Panel title="Product results" backLabel="Back to Money" onClose={() => setProducts(false)}>
          <ProductGrowth />
        </Panel>
      ) : null}
    </section>
  );
}

function WhereFrom({
  start,
  label,
  n,
  sales,
  products,
  expenses,
  onClose,
}: {
  start: DrillTab;
  label: string;
  n: ReturnType<typeof moneyFor>;
  sales: ReturnType<typeof salesList>;
  products: ReturnType<typeof keepByProduct>;
  expenses: ReturnType<typeof expenseList>;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<DrillTab>(start);
  const tabs: { id: DrillTab; label: string }[] = [
    { id: "total", label: "Total balance" },
    { id: "keep", label: "Keep for restock" },
    { id: "profit", label: "Your profit" },
  ];
  const big = tab === "total" ? n.total : tab === "keep" ? n.keep : n.profit;
  return (
    <Panel title="Where this came from" backLabel="Back to Money" onClose={onClose}>
      <div className="flex flex-col gap-3">
        <div role="group" aria-label="Which number" className="flex gap-1 rounded-2xl bg-[#E7EEEA] p-1">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-pressed={tab === t.id}
              onClick={() => setTab(t.id)}
              className={`min-h-11 flex-1 rounded-xl px-1 text-[12px] font-extrabold leading-tight ${
                tab === t.id ? "bg-white text-[#0B4D35] shadow-sm" : "text-[#556259]"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div>
          <p className="text-[13px] font-semibold text-[#556259]">{label}</p>
          <p className="amount text-[30px] font-extrabold tracking-tight text-[#0F1A14]">
            {big < 0 ? "−" : ""}
            {naira(Math.abs(big))}
          </p>
        </div>

        {tab === "total" ? (
          sales.length === 0 ? (
            <p className="card px-4 py-5 text-[14px] text-[#556259]">No sales in this time.</p>
          ) : (
            <ul className="card divide-y divide-[#EEF3F0] px-4">
              {sales.map((s) => (
                <Row key={s.id} title={s.name} sub={`${s.items} · ${shortDate(s.date_key)}`} amount={naira(s.amount)} tone="green" />
              ))}
            </ul>
          )
        ) : null}

        {tab === "keep" ? (
          <>
            <p className="text-[14px] text-[#556259]">What the goods you sold cost you. Set it aside to buy more.</p>
            {products.length === 0 ? (
              <p className="card px-4 py-5 text-[14px] text-[#556259]">Nothing to keep in this time.</p>
            ) : (
              <ul className="card divide-y divide-[#EEF3F0] px-4">
                {products.map((p) => (
                  <Row key={p.key} title={p.name} sub={`${p.units} sold`} amount={naira(p.keep)} />
                ))}
              </ul>
            )}
          </>
        ) : null}

        {tab === "profit" ? (
          <ul className="card divide-y divide-[#EEF3F0] px-4">
            <Row title="Total balance" amount={naira(n.total)} />
            <Row title="Keep for restock" amount={`−${naira(n.keep)}`} />
            {expenses.length === 0 ? (
              <Row title="Expenses" sub="None recorded" amount={`−${naira(0)}`} />
            ) : (
              expenses.map((e) => <Row key={e.id} title={e.label} amount={`−${naira(e.amount)}`} />)
            )}
            <Row title="Your profit" amount={`${n.profit < 0 ? "−" : ""}${naira(Math.abs(n.profit))}`} tone="green" />
          </ul>
        ) : null}
      </div>
    </Panel>
  );
}
