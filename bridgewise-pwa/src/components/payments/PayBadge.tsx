import type { PayState } from "@/lib/payments/model";
import { naira } from "@/lib/stock/model";

const LOOK = {
  unpaid: { label: "Not paid yet", cls: "pill-amber" },
  part_paid: { label: "Part paid", cls: "pill-blue" },
  paid: { label: "Paid", cls: "pill-green" },
} as const;

/** 'Not paid yet' (amber), 'Part paid' (blue) or 'Paid' (green). */
export function PayBadge({ state, small }: { state: PayState; small?: boolean }) {
  const look = LOOK[state.status];
  return <span className={`pill ${look.cls} ${small ? "!px-1.5 !py-0.5 !text-[10.5px]" : ""}`}>{look.label}</span>;
}

/** 'Owes ₦6,000', shown on the list for part paid orders. */
export function OwesText({ state }: { state: PayState }) {
  if (state.status !== "part_paid" || state.balance <= 0) return null;
  return <span className="amount block text-[12px] font-bold text-[#1D4E89]">Owes {naira(state.balance)}</span>;
}
