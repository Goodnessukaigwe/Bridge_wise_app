"use client";

import type { MoneyChart } from "@/lib/money/periods";

const naira = (n: number) => `₦${Math.round(n).toLocaleString("en-NG")}`;

/** A small bar chart. One scale for every bar; the highlighted bar is the one that matters now. */
export function MiniBars({ chart, height = 56, quiet = false }: { chart: MoneyChart; height?: number; quiet?: boolean }) {
  const max = Math.max(...chart.values, 0);
  const summary = chart.values.map((v, i) => `${chart.labels[i] || `bar ${i + 1}`} ${naira(v)}`).join(", ");
  return (
    <div role="img" aria-label={`${chart.title}: ${summary}`}>
      <div className="flex items-end gap-1" style={{ height }}>
        {chart.values.map((v, i) => {
          const h = max > 0 ? Math.max(v > 0 ? 6 : 3, Math.round((v / max) * 100)) : 3;
          const on = i === chart.highlight && v > 0;
          return (
            <span key={i} className="flex h-full flex-1 flex-col justify-end">
              <i
                className={`block w-full rounded-[4px] ${on ? "bg-[#0B4D35]" : quiet ? "bg-[#E3EAE6]" : v > 0 ? "bg-[#BFD5C8]" : "bg-[#E3EAE6]"}`}
                style={{ height: `${h}%` }}
              />
            </span>
          );
        })}
      </div>
      <div className="mt-1 flex h-4 gap-1">
        {chart.labels.map((l, i) => (
          <span key={i} className="relative min-w-0 flex-1 text-[10px] font-bold text-[#556259]">
            <span className="absolute left-1/2 -translate-x-1/2 whitespace-nowrap">{l}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
