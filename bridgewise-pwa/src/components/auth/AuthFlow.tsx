"use client";

import { CloudCheck, ShieldCheck, WifiOff } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import {
  forgotPassword,
  logIn,
  resendCode,
  resetPassword,
  signUp,
  verifyEmail,
} from "@/lib/auth/client";
import { AuthShell, CodeBoxes, EmailField, ErrorNote, InfoNote, LinkButton, PasswordField } from "@/components/auth/ui";

type Screen =
  | { name: "welcome" }
  | { name: "create" }
  | { name: "check"; email: string; from: "create" | "login" }
  | { name: "login" }
  | { name: "forgot" }
  | { name: "reset"; email: string };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Counts down from `seconds` after each send, for "Send a new code". */
function useCooldown() {
  const [until, setUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (until <= now) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [until, now]);
  const left = Math.max(0, Math.ceil((until - now) / 1000));
  return { left, start: (s = 60) => (setNow(Date.now()), setUntil(Date.now() + s * 1000)) };
}

/**
 * Welcome → Create account / Log in → Check your email → into the app.
 * In `reauth` mode (the server ended the session) it starts at Log in with
 * the email fixed, and local records are never touched.
 */
export function AuthFlow({ reauthEmail, onCancel }: { reauthEmail?: string; onCancel?: () => void }) {
  const [screen, setScreen] = useState<Screen>(reauthEmail ? { name: "login" } : { name: "welcome" });
  const [email, setEmail] = useState(reauthEmail ?? "");
  const [password, setPassword] = useState("");
  const [consent, setConsent] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const cooldown = useCooldown();

  function go(next: Screen) {
    setError(null);
    setInfo(null);
    setCode("");
    setScreen(next);
  }

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  }

  const cleanEmail = email.trim().toLowerCase();

  if (screen.name === "welcome") {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-10">
        <div className="flex items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icons/onrecord-icon.svg" alt="" aria-hidden className="size-14" />
          <p className="text-[28px] font-extrabold tracking-tight text-[#0B4D35]">OnRecord</p>
        </div>
        <h1 className="mt-8 text-[26px] font-extrabold leading-tight tracking-tight text-[#0F1A14]">
          Your orders, stock and money, all in one place.
        </h1>
        <div className="mt-6 flex flex-col gap-3">
          {[
            { icon: WifiOff, text: "Works without internet. Everything is saved on your phone first." },
            { icon: CloudCheck, text: "Copied safely online when you have network, so a lost phone does not mean lost records." },
            { icon: ShieldCheck, text: "Only you can see your records." },
          ].map(({ icon: Icon, text }) => (
            <div key={text} className="card flex items-start gap-3 px-4 py-3">
              <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl bg-[#E4F1EA] text-[#0B4D35]">
                <Icon className="size-5" aria-hidden />
              </span>
              <p className="text-[15px] text-[#2F3D35]">{text}</p>
            </div>
          ))}
        </div>
        <div className="mt-auto flex flex-col gap-3 pt-8">
          <button type="button" className="btn btn-primary min-h-[54px]" onClick={() => go({ name: "create" })}>
            Create account
          </button>
          <button type="button" className="btn btn-secondary min-h-[54px]" onClick={() => go({ name: "login" })}>
            Log in
          </button>
        </div>
      </div>
    );
  }

  if (screen.name === "create") {
    return (
      <AuthShell title="Create your account" sub="It takes a minute. We will email you a code to check it is you." onBack={() => go({ name: "welcome" })}>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!EMAIL.test(cleanEmail)) return setError("Please check your email address.");
            if (password.length < 8) return setError("Your password needs at least 8 characters.");
            if (!consent) return setError("Please tick the box to agree before you continue.");
            void run(async () => {
              const r = await signUp(cleanEmail, password, true);
              if (!r.ok) return setError(r.message);
              cooldown.start();
              go({ name: "check", email: cleanEmail, from: "create" });
            });
          }}
        >
          <EmailField value={email} onChange={setEmail} autoFocus />
          <PasswordField value={password} onChange={setPassword} isNew />
          <label className="flex items-start gap-3 rounded-2xl bg-[#EEF3F0] px-3 py-3 text-[14px] text-[#2F3D35]">
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
              className="mt-0.5 size-5 shrink-0 accent-[#0B4D35]"
            />
            <span>
              I agree to the{" "}
              <Link href="/terms" target="_blank" className="font-bold underline">
                terms
              </Link>{" "}
              and{" "}
              <Link href="/privacy" target="_blank" className="font-bold underline">
                privacy notice
              </Link>
              . OnRecord keeps my email and my business records online so I can get them back on another phone. I can delete them at any time.
            </span>
          </label>
          <ErrorNote>{error}</ErrorNote>
          <button type="submit" className="btn btn-primary min-h-[54px]" disabled={busy}>
            {busy ? "Creating your account…" : "Create account"}
          </button>
          <p className="text-center text-[15px] text-[#5D6B63]">
            Already have an account? <LinkButton onClick={() => go({ name: "login" })}>Log in</LinkButton>
          </p>
        </form>
      </AuthShell>
    );
  }

  if (screen.name === "check") {
    return (
      <AuthShell
        title="Check your email"
        sub={
          <>
            We sent a 6-digit code to <span className="font-bold text-[#0F1A14]">{screen.email}</span>. It can take a minute,
            and it may be in your spam folder.
          </>
        }
        onBack={() => go(screen.from === "create" ? { name: "create" } : { name: "login" })}
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (code.length !== 6) return setError("Type all 6 numbers from the email.");
            void run(async () => {
              const r = await verifyEmail(screen.email, code);
              if (!r.ok) {
                setCode("");
                return setError(r.message);
              }
            });
          }}
        >
          <CodeBoxes value={code} onChange={setCode} disabled={busy} />
          <ErrorNote>{error}</ErrorNote>
          <InfoNote>{info}</InfoNote>
          <button type="submit" className="btn btn-primary min-h-[54px]" disabled={busy || code.length !== 6}>
            {busy ? "Checking…" : "Continue"}
          </button>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <LinkButton
              disabled={busy || cooldown.left > 0}
              onClick={() =>
                void run(async () => {
                  const r = await resendCode(screen.email, "verify");
                  if (!r.ok) {
                    if (r.retryAfter) cooldown.start(r.retryAfter);
                    return setError(r.message);
                  }
                  cooldown.start();
                  setInfo("We sent a new code.");
                })
              }
            >
              {cooldown.left > 0 ? `Send a new code in ${cooldown.left}s` : "Send a new code"}
            </LinkButton>
            <LinkButton onClick={() => go({ name: "create" })}>Use a different email</LinkButton>
          </div>
        </form>
      </AuthShell>
    );
  }

  if (screen.name === "login") {
    return (
      <AuthShell
        title={reauthEmail ? "Please log in again" : "Log in"}
        sub={reauthEmail ? "For your safety, please type your password again. Everything on this phone is kept." : undefined}
        onBack={reauthEmail ? onCancel : () => go({ name: "welcome" })}
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!EMAIL.test(cleanEmail)) return setError("Please check your email address.");
            if (!password) return setError("Please type your password.");
            void run(async () => {
              const r = await logIn(cleanEmail, password);
              if (!r.ok) return setError(r.message);
              if (r.needsVerification) {
                cooldown.start();
                go({ name: "check", email: cleanEmail, from: "login" });
              }
            });
          }}
        >
          <EmailField value={email} onChange={setEmail} disabled={!!reauthEmail} autoFocus={!reauthEmail} />
          <PasswordField value={password} onChange={setPassword} autoFocus={!!reauthEmail} />
          <ErrorNote>{error}</ErrorNote>
          <button type="submit" className="btn btn-primary min-h-[54px]" disabled={busy}>
            {busy ? "Logging in…" : "Log in"}
          </button>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <LinkButton onClick={() => go({ name: "forgot" })}>Forgot password?</LinkButton>
            {reauthEmail ? (
              <LinkButton onClick={() => onCancel?.()}>Not now</LinkButton>
            ) : (
              <LinkButton onClick={() => go({ name: "create" })}>Create account</LinkButton>
            )}
          </div>
        </form>
      </AuthShell>
    );
  }

  if (screen.name === "forgot") {
    return (
      <AuthShell title="Forgot your password?" sub="Type your email and we will send you a code to set a new one." onBack={() => go({ name: "login" })}>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!EMAIL.test(cleanEmail)) return setError("Please check your email address.");
            void run(async () => {
              const r = await forgotPassword(cleanEmail);
              if (!r.ok) return setError(r.message);
              cooldown.start();
              setPassword("");
              go({ name: "reset", email: cleanEmail });
            });
          }}
        >
          <EmailField value={email} onChange={setEmail} disabled={!!reauthEmail} autoFocus />
          <ErrorNote>{error}</ErrorNote>
          <button type="submit" className="btn btn-primary min-h-[54px]" disabled={busy}>
            {busy ? "Sending…" : "Send me a code"}
          </button>
        </form>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Set a new password"
      sub={
        <>
          If <span className="font-bold text-[#0F1A14]">{screen.email}</span> has an account, we sent it a 6-digit code. Type it below
          with your new password. You will be logged out on your other phones.
        </>
      }
      onBack={() => go({ name: "forgot" })}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (code.length !== 6) return setError("Type all 6 numbers from the email.");
          if (password.length < 8) return setError("Your new password needs at least 8 characters.");
          void run(async () => {
            const r = await resetPassword(screen.email, code, password);
            if (!r.ok) return setError(r.message);
          });
        }}
      >
        <CodeBoxes value={code} onChange={setCode} disabled={busy} />
        <PasswordField value={password} onChange={setPassword} label="New password" isNew />
        <ErrorNote>{error}</ErrorNote>
        <InfoNote>{info}</InfoNote>
        <button type="submit" className="btn btn-primary min-h-[54px]" disabled={busy}>
          {busy ? "Saving…" : "Save new password"}
        </button>
        <LinkButton
          disabled={busy || cooldown.left > 0}
          onClick={() =>
            void run(async () => {
              const r = await resendCode(screen.email, "reset");
              if (!r.ok) {
                if (r.retryAfter) cooldown.start(r.retryAfter);
                return setError(r.message);
              }
              cooldown.start();
              setInfo("If that email has an account, we sent a new code.");
            })
          }
        >
          {cooldown.left > 0 ? `Send a new code in ${cooldown.left}s` : "Send a new code"}
        </LinkButton>
      </form>
    </AuthShell>
  );
}
