"use client";

import { ArrowLeft, ChevronRight, FileText, Lock, PiggyBank, TriangleAlert, Wallet } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { ProductGrowth } from "@/components/finance/ProductGrowth";
import { CountUp } from "@/components/ui/CountUp";
import { EmptyState, PurseArt } from "@/components/ui/Illustrations";
import { todayDateKey } from "@/lib/db/dexie";
import { useDailyLedger, useDailyStatement, useOrders, useSkus } from "@/lib/db/hooks";
import { ReportScreen } from "@/components/report/ReportScreen";
import { buildSaleLines } from "@/lib/stats/productStats";
import { isMoney, safeQty } from "@/lib/stock/model";
import type { DailyStatement, LedgerEntry, Order } from "@/types/bridgewise";

type DrillView = "sales" | "capital" | "profit" | null;

function formatNaira(amount: number) {
  return `₦${amount.toLocaleString("en-NG")}`;
}

function formatTime(ts?: number): string | null {
  if (!ts) return null;
  return new Date(ts).toLocaleTimeString("en-NG", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatHumanDate(dateKey: string) {
  const [year, month, day] = dateKey.split("-").map(Number);
  return new Date(year, month - 1, day).toLocaleDateString("en-NG", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

function SalesDrillDown({
  ledger,
  orders,
}: {
  ledger: LedgerEntry[];
  orders: Order[];
}) {
  const orderMap = useMemo(
    () => new Map(orders.map((o) => [o.order_id, o])),
    [orders],
  );
  const sales = useMemo(
    () => ledger.filter((e) => e.entry_type === "SALE"),
    [ledger],
  );
  const total = sales.reduce((s, e) => s + e.gross_amount, 0);

  return (
    <div>
      <p className="mb-4 text-[15px] font-medium text-[#5D6B63]">
        {sales.length === 0
          ? "No sales yet today."
          : `${sales.length} order${sales.length !== 1 ? "s" : ""} sold · ${formatNaira(total)}`}
      </p>
      {sales.length === 0 ? (
        <EmptyState
          art={<PurseArt className="w-full" />}
          title="Nothing sold yet today"
          body="When you mark an order as sold, it shows up here."
        />
      ) : null}
      <ul className="flex flex-col gap-3">
        {sales.map((entry, i) => {
          const order = entry.ref_order_id
            ? orderMap.get(entry.ref_order_id)
            : undefined;
          const time = formatTime(entry.created_at);
          return (
            <li
              key={entry.txn_id}
              className="card anim-card p-4"
              style={{ ["--i" as string]: Math.min(i, 8) }}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[16px] font-bold text-[#0F1A14]">
                    {order?.customer_name || "Customer"}
                  </p>
                  {order?.items.map((item) => (
                    <p
                      key={`${entry.txn_id}-${item.product_id}`}
                      className="text-[13px] text-[#5D6B63]"
                    >
                      {item.quantity}× {item.product_name}
                    </p>
                  ))}
                </div>
                <div className="shrink-0 text-right">
                  <p className="amount text-[17px] font-extrabold text-[#0B4D35]">
                    {formatNaira(entry.gross_amount)}
                  </p>
                  {time ? (
                    <p className="text-[12px] text-[#6F7D75]">{time}</p>
                  ) : null}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function CapitalDrillDown({
  ledger,
  orders,
}: {
  ledger: LedgerEntry[];
  orders: Order[];
}) {
  const orderMap = useMemo(
    () => new Map(orders.map((o) => [o.order_id, o])),
    [orders],
  );
  const sales = useMemo(
    () => ledger.filter((e) => e.entry_type === "SALE"),
    [ledger],
  );

  const byProduct = useMemo(() => {
    const map = new Map<
      string,
      { name: string; qty: number; unitCost: number | null; total: number }
    >();
    for (const entry of sales) {
      if (!entry.ref_order_id) continue;
      const order = orderMap.get(entry.ref_order_id);
      if (!order) continue;
      for (const item of order.items) {
        const key = item.product_id || item.product_name;
        const existing = map.get(key);
        const cost = isMoney(item.unit_cost_price) ? item.unit_cost_price * safeQty(item.quantity) : 0;
        if (existing) {
          existing.qty += safeQty(item.quantity);
          existing.total += cost;
        } else {
          map.set(key, {
            name: item.product_name || "Item",
            qty: safeQty(item.quantity),
            unitCost: isMoney(item.unit_cost_price) ? item.unit_cost_price : null,
            total: cost,
          });
        }
      }
    }
    return [...map.values()].sort((a, b) => b.total - a.total);
  }, [sales, orderMap]);

  const totalCapital = byProduct.reduce((s, p) => s + p.total, 0);

  return (
    <div>
      <p className="mb-1 text-[15px] font-medium text-[#5D6B63]">
        This is the money you need to buy more stock. Set it aside before you
        spend anything.
      </p>
      <p className="mb-4 text-[13px] text-[#6F7D75]">
        Products sold today
      </p>
      {byProduct.length === 0 ? (
        <EmptyState
          art={<PurseArt className="w-full" />}
          title="Nothing to set aside yet"
          body="Sell something today and we will show what to keep for restocking."
        />
      ) : (
        <>
          <ul className="flex flex-col gap-2">
            {byProduct.map((p) => (
              <li
                key={p.name}
                className="card flex items-center justify-between px-4 py-3"
              >
                <div>
                  <p className="text-[16px] font-bold text-[#0F1A14]">{p.name}</p>
                  <p className="text-[13px] text-[#5D6B63]">
                    {p.qty} sold ×{" "}
                    {p.unitCost !== null ? `${formatNaira(p.unitCost)} each` : "cost not set"}
                  </p>
                </div>
                <p className="amount text-[16px] font-extrabold text-[#0F1A14]">
                  {formatNaira(p.total)}
                </p>
              </li>
            ))}
          </ul>
          <div className="mt-4 flex items-center justify-between rounded-2xl bg-[#FEF0C7] px-4 py-3.5">
            <p className="font-bold text-[#7A4300]">Set aside for restocking</p>
            <p className="amount text-[18px] font-extrabold text-[#7A4300]">
              {formatNaira(totalCapital)}
            </p>
          </div>
        </>
      )}
    </div>
  );
}

function ProfitDrillDown({
  statement,
  ledger,
}: {
  statement: DailyStatement | null;
  ledger: LedgerEntry[];
}) {
  const expenses = useMemo(
    () => ledger.filter((e) => e.entry_type === "EXPENSE"),
    [ledger],
  );
  const sales = statement?.total_sales ?? 0;
  const capital = statement?.protected_capital ?? 0;
  const profit = statement?.net_profit ?? 0;

  return (
    <div className="flex flex-col gap-2">
      <div className="card flex items-center justify-between px-4 py-3.5">
        <p className="text-[15px] font-medium text-[#5D6B63]">Money from sales</p>
        <p className="amount font-bold text-[#0F1A14]">
          {formatNaira(sales)}
        </p>
      </div>
      <div className="card flex items-center justify-between px-4 py-3.5">
        <p className="text-[15px] font-medium text-[#5D6B63]">Money for restocking</p>
        <p className="amount font-bold text-[#B45309]">
          −{formatNaira(capital)}
        </p>
      </div>
      {expenses.length > 0 ? (
        <>
          <p className="mt-2 text-[13px] font-bold text-[#5D6B63]">
            Money you spent
          </p>
          {expenses.map((e) => (
            <div
              key={e.txn_id}
              className="card flex items-center justify-between px-4 py-3.5"
            >
              <div>
                <p className="text-[15px] font-semibold text-[#0F1A14]">
                  {e.category || "Spending"}
                </p>
                {e.note ? (
                  <p className="text-[13px] text-[#5D6B63]">{e.note}</p>
                ) : null}
              </div>
              <p className="amount font-bold text-[#5D6B63]">
                −{formatNaira(e.gross_amount)}
              </p>
            </div>
          ))}
        </>
      ) : null}
      <div
        className={`mt-2 flex items-center justify-between rounded-2xl border-2 px-4 py-4 ${profit >= 0 ? "border-[#10B981] bg-[#ECFDF5]" : "border-red-400 bg-red-50"}`}
      >
        <p
          className={`font-semibold ${profit >= 0 ? "text-[#065F46]" : "text-red-700"}`}
        >
          Your profit
        </p>
        <p
          className={`amount text-[24px] font-extrabold ${profit >= 0 ? "text-[#047857]" : "text-red-600"}`}
        >
          {profit < 0 ? "−" : ""}
          {formatNaira(Math.abs(profit))}
        </p>
      </div>
    </div>
  );
}

const DRILL_TITLES: Record<NonNullable<DrillView>, string> = {
  sales: "Money from sales today",
  capital: "Money for restocking",
  profit: "Your profit today",
};

/** Tappable note when today's sales include items with no cost price. */
function MissingCostNote({
  names,
  onGoStock,
}: {
  names: string[];
  onGoStock?: () => void;
}) {
  const [open, setOpen] = useState(false);
  if (names.length === 0) return null;
  return (
    <div className="rounded-2xl bg-[#FFF1D9] px-4 py-3 text-[#7A4300]">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full items-start gap-2 text-left text-[13.5px] font-semibold leading-snug"
      >
        <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
        Some items have no cost price, so your profit may look higher than it really is.
      </button>
      {open ? (
        <div className="mt-2 text-[13.5px]">
          <ul className="list-disc pl-6">
            {names.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
          {onGoStock ? (
            <button type="button" onClick={onGoStock} className="mt-2 font-extrabold underline underline-offset-2">
              Open Stock to set the cost
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function PocketStatement({ onGoStock }: { onGoStock?: () => void } = {}) {
  const today = todayDateKey();
  const statement = useDailyStatement(today);
  const ledger = useDailyLedger(today);
  const orders = useOrders();
  const skus = useSkus();
  const [activeView, setActiveView] = useState<DrillView>(null);
  const [reportOpen, setReportOpen] = useState(false);

  if (statement === undefined || ledger === undefined || orders === undefined) {
    return (
      <section className="flex min-h-full flex-col items-center justify-center px-6 py-10 text-center">
        <h1 className="page-title">Pocket Statement</h1>
        <p className="mt-3 text-[15px] text-[#5D6B63]">Loading your money…</p>
      </section>
    );
  }

  const sales = statement?.total_sales ?? 0;
  const capital = statement?.protected_capital ?? 0;
  const profit = statement?.net_profit ?? 0;
  const expenses = statement?.total_expenses ?? 0;
  const missingCost = [
    ...new Set(
      buildSaleLines(ledger, orders, skus ?? [])
        .filter((l) => l.costMissing)
        .map((l) => l.name),
    ),
  ];
  const emptyDay =
    sales === 0 && capital === 0 && profit === 0 && expenses === 0;

  const split = sales > 0 ? Math.min(100, Math.max(0, (capital / sales) * 100)) : 0;
  const rows: {
    key: DrillView;
    label: string;
    sub: string;
    value: number;
    Icon: LucideIcon;
    bar: string;
    text: string;
  }[] = [
    {
      key: "capital",
      label: "Put back for restock",
      sub: "Do not spend",
      value: capital,
      Icon: Lock,
      bar: "bg-[#E8B04A]",
      text: "text-[#0F1A14]",
    },
    {
      key: "profit",
      label: "Your profit",
      sub: "Yours to keep",
      value: profit,
      Icon: PiggyBank,
      bar: "bg-[#0B4D35]",
      text: profit < 0 ? "text-red-600" : "text-[#11674A]",
    },
  ];

  return (
    <section className="flex min-h-full flex-col gap-3 px-4 pb-8 pt-2">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="page-title">Money</h1>
          <p className="page-sub">{formatHumanDate(today)}</p>
        </div>
        <button
          type="button"
          onClick={() => setReportOpen(true)}
          className="btn btn-secondary !min-h-10 shrink-0 !rounded-xl !px-3 text-[13px]"
        >
          <FileText className="size-4" aria-hidden />
          Business report
        </button>
      </div>

      <button
        type="button"
        onClick={() => setActiveView("sales")}
        className="anim-card rounded-[22px] bg-[#0B4D35] p-4 text-left text-white active:scale-[0.99]"
      >
        <span className="flex items-center justify-between text-[13px] font-semibold text-white/75">
          <span className="flex items-center gap-1.5">
            <Wallet className="size-4" aria-hidden />
            Money from sales today
          </span>
          <ChevronRight className="size-5 text-white/60" aria-hidden />
        </span>
        <span className="amount mt-1 block text-[34px] font-extrabold leading-tight tracking-tight">
          <CountUp value={sales} format={formatNaira} />
        </span>
        <span className="mt-3 flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-white/15">
          {sales > 0 ? (
            <>
              <span className="h-full rounded-full bg-[#E8B04A]" style={{ width: `${split}%` }} />
              <span className="h-full flex-1 rounded-full bg-[#C8F169]" />
            </>
          ) : null}
        </span>
        <span className="mt-1.5 block text-[12.5px] font-medium text-white/75">
          {emptyDay
            ? "No sales marked yet today."
            : sales === 0 && expenses > 0
              ? "No sales yet. Only spending today."
              : "Split below into restock money and profit."}
        </span>
      </button>

      <div className="card anim-card p-2" style={{ ["--i" as string]: 1 }}>
        <p className="px-2 pb-1 pt-2 text-[14px] font-extrabold text-[#0F1A14]">Where it goes</p>
        {rows.map(({ key, label, sub, value, Icon, bar, text }) => (
          <button
            key={label}
            type="button"
            onClick={() => setActiveView(key)}
            className="flex w-full items-center gap-3 rounded-2xl px-2 py-2.5 text-left active:bg-[#F3F6F4]"
          >
            <span aria-hidden className={`h-10 w-2 shrink-0 rounded-full ${bar}`} />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5 text-[14.5px] font-bold text-[#0F1A14]">
                <Icon className="size-4 text-[#5D6B63]" aria-hidden />
                {label}
              </span>
              <span className="block text-[12.5px] text-[#5D6B63]">{sub}</span>
            </span>
            <span className={`amount text-[17px] font-extrabold ${text}`}>
              {value < 0 ? "−" : ""}
              {formatNaira(Math.abs(value))}
            </span>
            <ChevronRight className="size-4 shrink-0 text-[#93A098]" aria-hidden />
          </button>
        ))}
      </div>
      <MissingCostNote names={missingCost} onGoStock={onGoStock} />
      {expenses > 0 ? (
        <p className="text-center text-[13.5px] font-medium text-[#5D6B63]">
          Profit is after {formatNaira(expenses)} you spent today
        </p>
      ) : null}

      <ProductGrowth />

      {reportOpen ? <ReportScreen onClose={() => setReportOpen(false)} onGoStock={onGoStock} /> : null}

      {/* Drill-down slide panel (fixed overlay) */}
      <div
        className="anim-drill app-surface absolute inset-0 z-40 flex justify-center"
        style={{
          transform: activeView ? "translateX(0)" : "translateX(100%)",
          visibility: activeView ? "visible" : "hidden",
          transitionProperty: activeView ? "transform" : "transform, visibility",
        }}
        aria-hidden={!activeView}
      >
        <div className="flex h-full w-full max-w-md flex-col">
          <div className="flex shrink-0 items-center gap-2 px-4 pb-3 pt-5">
            <button
              type="button"
              onClick={() => setActiveView(null)}
              className="icon-btn bg-white text-[#0B4D35] shadow-sm"
              aria-label="Back to Money"
            >
              <ArrowLeft className="size-5" />
            </button>
            <h2 className="text-[20px] font-extrabold tracking-tight text-[#0F1A14]">
              {activeView ? DRILL_TITLES[activeView] : ""}
            </h2>
          </div>
          <div className="flex-1 overflow-y-auto px-4 pb-10">
            {activeView === "sales" && (
              <SalesDrillDown ledger={ledger} orders={orders} />
            )}
            {activeView === "capital" && (
              <CapitalDrillDown ledger={ledger} orders={orders} />
            )}
            {activeView === "profit" && (
              <ProfitDrillDown
                statement={statement ?? null}
                ledger={ledger}
              />
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
