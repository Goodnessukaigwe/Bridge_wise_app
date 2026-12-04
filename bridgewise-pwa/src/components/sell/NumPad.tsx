"use client";

import { Delete } from "lucide-react";

/** A big number pad for prices and amounts. No typing on a small keyboard. */
export function NumPad({ value, onChange, max = 9 }: { value: string; onChange: (v: string) => void; max?: number }) {
  const press = (d: string) => {
    const next = (value === "0" ? "" : value) + d;
    if (next.length <= max) onChange(next);
  };
  const key =
    "flex h-14 items-center justify-center rounded-2xl bg-[#F3F6F4] text-[22px] font-extrabold text-[#0F1A14] active:bg-[#E4F1EA] select-none";
  return (
    <div className="grid grid-cols-3 gap-2" role="group" aria-label="Number pad">
      {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
        <button key={d} type="button" className={key} onClick={() => press(d)}>
          {d}
        </button>
      ))}
      <button type="button" className={key} onClick={() => press("00")} aria-label="Double zero">
        00
      </button>
      <button type="button" className={key} onClick={() => press("0")}>
        0
      </button>
      <button type="button" className={key} onClick={() => onChange(value.slice(0, -1))} aria-label="Delete the last digit">
        <Delete className="size-6" aria-hidden />
      </button>
    </div>
  );
}

export function padAmount(v: string): number {
  return v === "" ? 0 : Number(v);
}
