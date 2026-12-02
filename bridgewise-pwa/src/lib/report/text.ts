import type { ReportNumbers } from "@/lib/report/compute";
import type { ReportAdvice } from "@/lib/report/summary";

const naira = (n: number) => `${n < 0 ? "−" : ""}₦${Math.abs(Math.round(n)).toLocaleString("en-NG")}`;

function prettyDate(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

function change(p: number | null): string {
  if (p === null) return "";
  return p === 0 ? " (same as before)" : ` (${p > 0 ? "up" : "down"} ${Math.abs(p)}%)`;
}

/** Plain-text report for Share and email. Customer names are left out on purpose. */
export function reportToText(n: ReportNumbers, advice: ReportAdvice | null, title = "My business report"): string {
  const t = n.totals;
  const out: string[] = [
    `${title}`,
    `From ${prettyDate(n.range.from)} to ${prettyDate(n.range.to)}`,
    "",
    `Sales: ${naira(t.sales)}${change(n.salesChange)}`,
    `Profit: ${naira(t.profit)}${change(n.profitChange)}`,
    `Kept for restocking: ${naira(t.capital)}`,
    `Spent: ${naira(t.expenses)}`,
    `Number of sales: ${t.salesCount}${change(n.countChange)}`,
  ];
  if (t.averageSale !== null) out.push(`Average sale: ${naira(t.averageSale)}`);
  if (n.missingCost.length > 0) {
    out.push("Note: some items have no cost price, so profit may look higher than it really is.");
  }
  if (n.bestByUnits.length > 0) {
    out.push("", "Best sellers:");
    for (const p of n.bestByUnits.slice(0, 3)) out.push(`- ${p.name}: ${p.units} sold, ${naira(p.revenue)}`);
  }
  if (n.lowOrOut.length > 0) {
    out.push("", "Low or out of stock:");
    for (const a of n.lowOrOut.slice(0, 5)) out.push(`- ${a.name}: ${a.status === "out" ? "finished" : `${a.left} left`}`);
  }
  if (advice) {
    out.push("", advice.headline);
    if (advice.goingWell.length) out.push("", "What is going well:", ...advice.goingWell.map((x) => `- ${x}`));
    if (advice.needsAttention.length) out.push("", "What needs attention:", ...advice.needsAttention.map((x) => `- ${x}`));
    if (advice.advice.length) out.push("", "My advice:", ...advice.advice.map((x) => `- ${x}`));
    if (advice.doFirst) out.push("", `Do this first: ${advice.doFirst}`);
  }
  return out.join("\n");
}
