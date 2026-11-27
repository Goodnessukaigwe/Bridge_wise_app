"use client";

import { CloudCheck, CloudOff, RefreshCw } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import {
  getCloudStatus,
  getServerCloudStatus,
  sendSignInCode,
  signOutOfBackup,
  subscribeCloud,
  syncNow,
  verifySignInCode,
} from "@/lib/sync/cloud";

export function useCloudStatus() {
  return useSyncExternalStore(subscribeCloud, getCloudStatus, getServerCloudStatus);
}

function ago(ms: number | null): string {
  if (!ms) return "not yet";
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : new Date(ms).toLocaleDateString();
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Optional backup. The app works the same without it; signing in only turns
 * on copying this phone's records to the cloud and pulling them on other phones.
 */
export function BackupSection() {
  const st = useCloudStatus();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"email" | "code">("email");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!st.configured) return null;

  async function send(e?: React.FormEvent) {
    e?.preventDefault();
    if (!EMAIL.test(email.trim())) {
      setError("Please type a valid email address");
      return;
    }
    setWorking(true);
    setError(null);
    const r = await sendSignInCode(email);
    setWorking(false);
    if (r.ok) {
      setStep("code");
      setCode("");
    } else setError(r.message);
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    if (code.replace(/\D/g, "").length < 6) {
      setError("Type the code from the email");
      return;
    }
    setWorking(true);
    setError(null);
    const r = await verifySignInCode(email, code);
    setWorking(false);
    if (r.ok) {
      setStep("email");
      setCode("");
    } else setError(r.message);
  }

  const signedIn = st.phase === "idle" || st.phase === "syncing" || st.phase === "error";

  return (
    <section className="mt-6 border-t border-[#E6E4F2] pt-5" aria-labelledby="backup-title">
      <h3 id="backup-title" className="text-[17px] font-extrabold tracking-tight text-[#0F0A2E]">
        Backup &amp; sync
      </h3>

      {signedIn ? (
        <div className="mt-2 flex flex-col gap-3">
          <div className="flex items-start gap-3 rounded-2xl bg-[#F1F0F8] px-3 py-3">
            {st.phase === "error" ? (
              <CloudOff className="mt-0.5 size-5 shrink-0 text-[#B45309]" aria-hidden />
            ) : (
              <CloudCheck className="mt-0.5 size-5 shrink-0 text-[#059669]" aria-hidden />
            )}
            <div className="min-w-0 text-[14px] text-[#3B3670]">
              <p className="truncate font-bold text-[#0F0A2E]">{st.email ?? "Signed in"}</p>
              <p role="status">
                {st.phase === "syncing"
                  ? "Backing up…"
                  : st.phase === "error"
                    ? st.error
                    : `Backed up ${ago(st.lastSyncedAt)}`}
              </p>
            </div>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              className="btn btn-quiet flex-1"
              disabled={st.phase === "syncing"}
              onClick={() => void syncNow()}
            >
              <RefreshCw className={`size-5 ${st.phase === "syncing" ? "animate-spin" : ""}`} aria-hidden />
              Sync now
            </button>
            <button
              type="button"
              className="min-h-11 px-3 text-[14px] font-bold text-[#55517F] underline"
              onClick={() => void signOutOfBackup()}
            >
              Sign out
            </button>
          </div>
          <p className="hint">
            Sign in with the same email on another phone to get your orders, stock and money records there.
            Signing out keeps everything on this phone.
          </p>
        </div>
      ) : step === "email" ? (
        <form onSubmit={send} className="mt-2 flex flex-col gap-3">
          <p className="text-[15px] text-[#55517F]">
            Keep a copy of your records online, so you don’t lose them if you change or lose your phone. Optional.
          </p>
          <label className="label">
            Email
            <input
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="field mt-1"
              type="email"
              inputMode="email"
              autoComplete="email"
              placeholder="you@example.com"
            />
          </label>
          <button type="submit" className="btn btn-quiet" disabled={working}>
            {working ? "Sending…" : "Send me a code"}
          </button>
        </form>
      ) : (
        <form onSubmit={verify} className="mt-2 flex flex-col gap-3">
          <p className="text-[15px] text-[#55517F]">
            We sent a code to <span className="font-bold text-[#0F0A2E]">{email.trim()}</span>. Check your email
            (and spam).
          </p>
          <label className="label">
            Code
            <input
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              className="field mt-1 tracking-[0.3em]"
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="123456"
            />
          </label>
          <button type="submit" className="btn btn-primary" disabled={working}>
            {working ? "Checking…" : "Turn on backup"}
          </button>
          <div className="flex justify-between">
            <button
              type="button"
              className="min-h-11 text-[14px] font-bold text-[#55517F] underline"
              onClick={() => {
                setStep("email");
                setError(null);
              }}
            >
              Change email
            </button>
            <button
              type="button"
              className="min-h-11 text-[14px] font-bold text-[#55517F] underline"
              disabled={working}
              onClick={() => void send()}
            >
              Send a new code
            </button>
          </div>
        </form>
      )}

      {error ? (
        <p className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-[14px] font-semibold text-red-800" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
