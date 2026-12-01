"use client";

import {
  ChevronRight,
  ClipboardPaste,
  Lock,
  PackagePlus,
  Plus,
  Sparkles,
  TrendingUp,
  TriangleAlert,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useMemo } from "react";
import { CountUp } from "@/components/ui/CountUp";
import { todayDateKey } from "@/lib/db/dexie";
import { useDailyStatement, useOrders, useSkus } from "@/lib/db/hooks";
import { effectiveLowStockThreshold, stockColorFor } from "@/lib/db/transactions";
import type { Order } from "@/types/bridgewise";

function naira(amount: number) {
  return `₦${amount.toLocaleString("en-NG")}`;
}

function gross(order: Order) {
  return order.items.reduce((sum, l) => sum + l.unit_selling_price * l.quantity, 0);
}

function lines(order: Order) {
  if (order.items.length === 0) return "Needs a product";
  return order.items.map((l) => `${l.quantity}× ${l.product_name}`).join(", ");
}

function newest(a: Order, b: Order) {
  if (a.date_key !== b.date_key) return b.date_key.localeCompare(a.date_key);
  return b.seq - a.seq;
}

function shortDate(dateKey: string) {
  const [y, m, d] = dateKey.split("-").map(Number);
  return new Date(y ?? 2000, (m ?? 1) - 1, d ?? 1).toLocaleDateString("en-NG", {
    day: "numeric",
    month: "short",
  });
}

function Initial({ name, tone }: { name: string; tone: "green" | "amber" }) {
  return (
    <span
      aria-hidden
      className={`flex size-10 shrink-0 items-center justify-center rounded-[13px] text-[15px] font-extrabold ${
        tone === "green" ? "bg-[#E4F1EA] text-[#0B4D35]" : "bg-[#FFF1D9] text-[#B9770E]"
      }`}
    >
      {name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}

export function HomeScreen({
  onNewOrder,
  onAddStock,
  onPaste,
  onAsk,
  onOpenOrder,
  onGoOrders,
  onGoStock,
  onGoMoney,
}: {
  onNewOrder: () => void;
  onAddStock: () => void;
  onPaste: () => void;
  onAsk: () => void;
  onOpenOrder: (orderId: string) => void;
  onGoOrders: () => void;
  onGoStock: () => void;
  onGoMoney: () => void;
}) {
  const today = todayDateKey();
  const statement = useDailyStatement(today);
  const orders = useOrders();
  const skus = useSkus();

  const pending = useMemo(
    () =>
      (orders ?? [])
        .filter((o) => o.status === "PENDING_INQUIRY" && !o.ledger_committed)
        .sort(newest),
    [orders],
  );
  const sold = useMemo(
    () =>
      (orders ?? [])
        .filter((o) => o.status === "CONFIRMED_SALE" && o.ledger_committed)
        .sort(newest)
        .slice(0, 5),
    [orders],
  );
  const stockAlerts = useMemo(() => {
    let out = 0;
    let low = 0;
    for (const sku of skus ?? []) {
      const c = stockColorFor(sku.stock_qty, effectiveLowStockThreshold(sku));
      if (c === "RED") out += 1;
      else if (c === "YELLOW") low += 1;
    }
    return { out, low };
  }, [skus]);

  const sales = statement?.total_sales ?? 0;
  const capital = statement?.protected_capital ?? 0;
  const profit = statement?.net_profit ?? 0;
  const pendingTotal = pending.reduce((s, o) => s + gross(o), 0);

  const actions: { label: string; Icon: LucideIcon; onClick: () => void; main?: boolean }[] = [
    { label: "New order", Icon: Plus, onClick: onNewOrder, main: true },
    { label: "Add stock", Icon: PackagePlus, onClick: onAddStock },
    { label: "Paste chat", Icon: ClipboardPaste, onClick: onPaste },
    { label: "Ask", Icon: Sparkles, onClick: onAsk },
  ];

  return (
    <section className="flex min-h-full flex-col pb-8">
      {/* Money summary, continuing the green header */}
      <div className="rounded-b-[28px] bg-[#0B4D35] px-4 pb-5 pt-1 text-white">
        <button type="button" onClick={onGoMoney} className="block w-full text-left">
          <span className="block text-[13px] font-semibold text-white/75">Money from sales today</span>
          <span className="amount mt-0.5 block text-[36px] font-extrabold leading-tight tracking-tight">
            <CountUp value={sales} format={naira} />
          </span>
        </button>
        <div className="mt-3 grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={onGoMoney}
            className="rounded-2xl bg-white/10 px-3 py-2.5 text-left active:bg-white/15"
          >
            <span className="flex items-center gap-1.5 text-[12px] font-semibold text-white/80">
              <Lock className="size-3.5" aria-hidden />
              For restock
            </span>
            <span className="amount mt-0.5 block text-[17px] font-extrabold">{naira(capital)}</span>
          </button>
          <button
            type="button"
            onClick={onGoMoney}
            className="rounded-2xl bg-white/10 px-3 py-2.5 text-left active:bg-white/15"
          >
            <span className="flex items-center gap-1.5 text-[12px] font-semibold text-white/80">
              <TrendingUp className="size-3.5" aria-hidden />
              Your profit
            </span>
            <span className="amount mt-0.5 block text-[17px] font-extrabold text-[#C8F169]">
              {profit < 0 ? "−" : ""}
              {naira(Math.abs(profit))}
            </span>
          </button>
        </div>
      </div>

      <div className="flex flex-col gap-4 px-4 pt-4">
        {/* Quick actions */}
        <div className="grid grid-cols-4 gap-2">
          {actions.map(({ label, Icon, onClick, main }) => (
            <button
              key={label}
              type="button"
              onClick={onClick}
              className="flex flex-col items-center gap-1.5 text-[12px] font-bold text-[#0F1A14] active:scale-95"
            >
              <span
                className={`flex size-14 items-center justify-center rounded-[18px] border ${
                  main
                    ? "border-[#C8F169] bg-[#C8F169] text-[#0B4D35]"
                    : "border-[#E3EAE6] bg-white text-[#0B4D35]"
                }`}
              >
                <Icon className="size-6" strokeWidth={main ? 2.6 : 2} aria-hidden />
              </span>
              {label}
            </button>
          ))}
        </div>

        {/* Stock alert */}
        {stockAlerts.out + stockAlerts.low > 0 ? (
          <button
            type="button"
            onClick={onGoStock}
            className="flex items-center gap-3 rounded-2xl bg-[#FDECEC] px-4 py-3 text-left"
          >
            <TriangleAlert className="size-5 shrink-0 text-[#D64545]" aria-hidden />
            <span className="flex-1 text-[14px] font-bold text-[#9A2B2B]">
              {[
                stockAlerts.out > 0 ? `${stockAlerts.out} out of stock` : "",
                stockAlerts.low > 0 ? `${stockAlerts.low} running low` : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
            <ChevronRight className="size-5 text-[#D64545]" aria-hidden />
          </button>
        ) : null}

        {/* Waiting for payment */}
        <div className="card p-4">
          <div className="mb-1 flex items-center justify-between">
            <h2 className="text-[15px] font-extrabold text-[#0F1A14]">Waiting for payment</h2>
            {pending.length > 0 ? (
              <span className="amount text-[13px] font-extrabold text-[#B9770E]">{naira(pendingTotal)}</span>
            ) : null}
          </div>
          {orders === undefined ? (
            <p className="py-2 text-[14px] text-[#5D6B63]">Loading…</p>
          ) : pending.length === 0 ? (
            <p className="py-2 text-[14px] text-[#5D6B63]">Nobody owes you right now.</p>
          ) : (
            <ul className="divide-y divide-[#EEF3F0]">
              {pending.slice(0, 3).map((o) => (
                <li key={o.order_id}>
                  <button
                    type="button"
                    onClick={() => onOpenOrder(o.order_id)}
                    className="flex w-full items-center gap-3 py-2.5 text-left"
                  >
                    <Initial name={o.customer_name} tone="amber" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14.5px] font-bold text-[#0F1A14]">{o.customer_name}</span>
                      <span className="block truncate text-[12.5px] text-[#5D6B63]">
                        {lines(o)} · {shortDate(o.date_key)}
                      </span>
                    </span>
                    <span className="amount shrink-0 text-[15px] font-extrabold text-[#B9770E]">{naira(gross(o))}</span>
                    <ChevronRight className="size-4 shrink-0 text-[#93A098]" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {pending.length > 3 ? (
            <button type="button" onClick={onGoOrders} className="mt-1 text-[13px] font-bold text-[#11674A]">
              See all {pending.length}
            </button>
          ) : null}
        </div>

        {/* Recent sales */}
        <div>
          <div className="mb-1 flex items-center justify-between px-1">
            <h2 className="text-[15px] font-extrabold text-[#0F1A14]">Recent sales</h2>
            {sold.length > 0 ? (
              <button type="button" onClick={onGoOrders} className="text-[13px] font-bold text-[#11674A]">
                See all
              </button>
            ) : null}
          </div>
          {sold.length === 0 ? (
            <p className="px-1 py-2 text-[14px] text-[#5D6B63]">
              Sales show here after you mark an order as sold.
            </p>
          ) : (
            <ul className="card divide-y divide-[#EEF3F0] px-4">
              {sold.map((o) => (
                <li key={o.order_id}>
                  <button
                    type="button"
                    onClick={() => onOpenOrder(o.order_id)}
                    className="flex w-full items-center gap-3 py-2.5 text-left"
                  >
                    <Initial name={o.customer_name} tone="green" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14.5px] font-bold text-[#0F1A14]">{o.customer_name}</span>
                      <span className="block truncate text-[12.5px] text-[#5D6B63]">
                        {lines(o)} · {shortDate(o.date_key)}
                      </span>
                    </span>
                    <span className="amount shrink-0 text-[15px] font-extrabold text-[#11674A]">+{naira(gross(o))}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
