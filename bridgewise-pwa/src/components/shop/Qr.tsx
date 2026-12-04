"use client";

import qrcode from "qrcode-generator";
import { useMemo } from "react";

/** A QR code made on the phone (no server, no image service). Drawn as one path so it stays sharp. */
export function Qr({ text, size = 200 }: { text: string; size?: number }) {
  const { path, count } = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    let d = "";
    for (let r = 0; r < n; r += 1) {
      for (let c = 0; c < n; c += 1) if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
    }
    return { path: d, count: n };
  }, [text]);
  const quiet = 3;
  const box = count + quiet * 2;
  return (
    <svg
      role="img"
      aria-label="QR code for your shop link"
      width={size}
      height={size}
      viewBox={`${-quiet} ${-quiet} ${box} ${box}`}
      shapeRendering="crispEdges"
      className="rounded-2xl bg-white"
    >
      <rect x={-quiet} y={-quiet} width={box} height={box} fill="#ffffff" />
      <path d={path} fill="#0B4D35" />
    </svg>
  );
}
