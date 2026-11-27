"use client";

import { ArrowLeft, Eye, EyeOff } from "lucide-react";
import { useRef, useState } from "react";

/** Full-screen frame for the sign-in screens, in the OnRecord style. */
export function AuthShell({
  title,
  sub,
  onBack,
  children,
}: {
  title: string;
  sub?: React.ReactNode;
  onBack?: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-4">
      <div className="mb-2 h-11">
        {onBack ? (
          <button type="button" onClick={onBack} aria-label="Back" className="icon-btn -ml-2 text-[#3B3670] active:bg-[#F1F0F8]">
            <ArrowLeft className="size-6" aria-hidden />
          </button>
        ) : null}
      </div>
      <h1 className="text-[26px] font-extrabold leading-tight tracking-tight text-[#0F0A2E]">{title}</h1>
      {sub ? <div className="mt-2 text-[15px] leading-snug text-[#55517F]">{sub}</div> : null}
      <div className="mt-6 flex flex-col gap-4">{children}</div>
    </div>
  );
}

export function ErrorNote({ children }: { children?: React.ReactNode }) {
  if (!children) return null;
  return (
    <p role="alert" className="rounded-xl bg-red-50 px-3 py-2.5 text-[14px] font-semibold text-red-800">
      {children}
    </p>
  );
}

export function InfoNote({ children }: { children?: React.ReactNode }) {
  if (!children) return null;
  return (
    <p role="status" className="rounded-xl bg-[#ECFDF5] px-3 py-2.5 text-[14px] font-semibold text-[#065F46]">
      {children}
    </p>
  );
}

export function EmailField({
  value,
  onChange,
  disabled,
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  return (
    <label className="label">
      Email
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="field mt-1"
        type="email"
        inputMode="email"
        autoComplete="email"
        autoCapitalize="none"
        spellCheck={false}
        placeholder="you@example.com"
        disabled={disabled}
        autoFocus={autoFocus}
      />
    </label>
  );
}

/** Plain-words strength hint; the only hard rule is 8 characters. */
export function passwordStrength(pw: string): { level: 0 | 1 | 2 | 3; text: string } {
  if (!pw) return { level: 0, text: "Use at least 8 characters." };
  if (pw.length < 8) return { level: 0, text: `${8 - pw.length} more character${8 - pw.length === 1 ? "" : "s"} needed.` };
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
  if (pw.length >= 14 || (pw.length >= 10 && kinds >= 3)) return { level: 3, text: "Strong password." };
  if (pw.length >= 10 || kinds >= 3) return { level: 2, text: "Good. A few more words makes it even stronger." };
  return { level: 1, text: "OK, but easy to guess. Try a longer one, like three words together." };
}

export function PasswordField({
  value,
  onChange,
  label = "Password",
  isNew = false,
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  label?: string;
  /** Shows the strength hint and tells password managers to suggest one. */
  isNew?: boolean;
  autoFocus?: boolean;
}) {
  const [show, setShow] = useState(false);
  const s = passwordStrength(value);
  const colours = ["bg-[#E6E4F2]", "bg-[#F59E0B]", "bg-[#10B981]", "bg-[#059669]"];
  return (
    <div>
      <label className="label">
        {label}
        <div className="relative mt-1">
          <input
            value={value}
            onChange={(e) => onChange(e.target.value)}
            className="field pr-12"
            type={show ? "text" : "password"}
            autoComplete={isNew ? "new-password" : "current-password"}
            autoCapitalize="none"
            spellCheck={false}
            autoFocus={autoFocus}
          />
          <button
            type="button"
            onClick={() => setShow((v) => !v)}
            aria-label={show ? "Hide password" : "Show password"}
            className="absolute right-1 top-1/2 flex size-10 -translate-y-1/2 items-center justify-center rounded-xl text-[#55517F]"
          >
            {show ? <EyeOff className="size-5" aria-hidden /> : <Eye className="size-5" aria-hidden />}
          </button>
        </div>
      </label>
      {isNew ? (
        <div className="mt-2">
          <div className="flex gap-1" aria-hidden>
            {[1, 2, 3].map((i) => (
              <span key={i} className={`h-1.5 flex-1 rounded-full ${s.level >= i ? colours[s.level] : colours[0]}`} />
            ))}
          </div>
          <p className="hint mt-1">{s.text}</p>
        </div>
      ) : null}
    </div>
  );
}

/** Six single-digit boxes. Paste or SMS/email autofill fills them all. */
export function CodeBoxes({ value, onChange, disabled }: { value: string; onChange: (v: string) => void; disabled?: boolean }) {
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const digits = value.padEnd(6, " ").slice(0, 6).split("");

  function setAt(i: number, raw: string) {
    const clean = raw.replace(/\D/g, "");
    if (clean.length > 1) {
      // Pasted or autofilled the whole code.
      const next = (value.slice(0, i) + clean).slice(0, 6);
      onChange(next);
      refs.current[Math.min(next.length, 5)]?.focus();
      return;
    }
    const arr = digits.map((d) => d.trim());
    arr[i] = clean;
    const next = arr.join("").slice(0, 6);
    onChange(next);
    if (clean && i < 5) refs.current[i + 1]?.focus();
  }

  return (
    <div className="flex justify-between gap-2" role="group" aria-label="Six-digit code">
      {digits.map((d, i) => (
        <input
          key={i}
          ref={(el) => {
            refs.current[i] = el;
          }}
          value={d.trim()}
          onChange={(e) => setAt(i, e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Backspace" && !d.trim() && i > 0) refs.current[i - 1]?.focus();
          }}
          onFocus={(e) => e.target.select()}
          inputMode="numeric"
          autoComplete={i === 0 ? "one-time-code" : "off"}
          aria-label={`Digit ${i + 1}`}
          disabled={disabled}
          className="field h-14 w-0 flex-1 px-0 text-center text-[24px] font-extrabold text-[#17104A]"
          maxLength={6}
        />
      ))}
    </div>
  );
}

export function LinkButton({ onClick, children, disabled }: { onClick: () => void; children: React.ReactNode; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="min-h-11 text-[15px] font-bold text-[#3B3670] underline underline-offset-2 disabled:opacity-50"
    >
      {children}
    </button>
  );
}
