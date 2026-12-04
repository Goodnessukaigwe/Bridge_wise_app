"use client";

import { MessageCircle } from "lucide-react";

/** The small chat icon that opens the assistant. It sits in the header of every page. */
export function AssistantButton({ onAsk, tone = "light" }: { onAsk: () => void; tone?: "light" | "dark" }) {
  return (
    <button
      type="button"
      onClick={onAsk}
      aria-label="Ask the OnRecord assistant"
      className={`icon-btn shrink-0 ${
        tone === "dark" ? "bg-white/15 text-white active:bg-white/25" : "border border-[#E3EAE6] bg-white text-[#0B4D35] active:bg-[#EEF3F0]"
      }`}
    >
      <MessageCircle className="size-5" aria-hidden />
    </button>
  );
}
