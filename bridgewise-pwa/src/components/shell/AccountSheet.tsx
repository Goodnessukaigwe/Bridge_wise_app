"use client";

import { focusOnce } from "@/lib/ui/focusOnce";
import { CloudCheck, CloudOff, Landmark, Link2, LogOut, RefreshCw, Trash2, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useAuth } from "@/components/auth/AuthGate";
import { ErrorNote, PasswordField } from "@/components/auth/ui";
import { NotificationsSetting } from "@/components/shell/NotificationsSetting";
import { usePendingChanges, useSyncStatus } from "@/components/shell/TopBar";
import { deleteAccount, logOut } from "@/lib/auth/client";
import { removeDataFromPhone, syncNow } from "@/lib/sync/runner";

function ago(ms: number | null): string {
  if (!ms) return "Not yet";
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return "Just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  return new Date(ms).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

type Step = "main" | "signout" | "delete";

export function AccountSheet({ onClose, onOpenShopLink, onOpenPay }: { onClose: () => void; onOpenShopLink?: () => void; onOpenPay?: () => void }) {
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const auth = useAuth();
  const sync = useSyncStatus();
  const pending = usePendingChanges();
  const [step, setStep] = useState<Step>("main");
  const [removeLocal, setRemoveLocal] = useState(true);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [, tick] = useState(0);

  useEffect(() => {
    focusOnce(closeRef);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => {
      window.removeEventListener("keydown", onKey);
      clearInterval(t);
    };
  }, [onClose]);

  // Once everything has synced, removing from this phone becomes the safe default.
  useEffect(() => {
    if (step === "signout" && pending === 0) setRemoveLocal(true);
  }, [step, pending]);

  const account = auth.account;
  if (!account) return null;

  function openSignOut() {
    setError(null);
    // Default to removing only when everything is already saved online.
    setRemoveLocal(pending === 0);
    setStep("signout");
  }

  async function signOut() {
    setBusy(true);
    try {
      if (removeLocal) await removeDataFromPhone(account!.userId);
      await logOut();
    } finally {
      setBusy(false);
    }
  }

  async function removeAccount() {
    if (!password) return setError("Please type your password.");
    setBusy(true);
    setError(null);
    const userId = account!.userId;
    const r = await deleteAccount(password);
    if (!r.ok) {
      setBusy(false);
      return setError(r.message);
    }
    if (removeLocal) await removeDataFromPhone(userId);
  }

  const syncing = sync.phase === "syncing";

  return (
    <div className="fixed inset-0 z-[55] flex justify-center">
      <div className="sheet-backdrop relative flex h-full w-full max-w-md items-end">
        <button type="button" className="absolute inset-0" aria-label="Close" onClick={onClose} />
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className="sheet-panel relative max-h-[90%] w-full overflow-y-auto px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-3"
        >
          <div className="sheet-grab" />
          <div className="mb-3 flex items-center justify-between">
            <h2 id={titleId} className="text-[20px] font-extrabold tracking-tight text-[#0F1A14]">
              {step === "delete" ? "Delete my account" : step === "signout" ? "Sign out" : "Your account"}
            </h2>
            <button ref={closeRef} type="button" onClick={onClose} aria-label="Close" className="icon-btn bg-[#EEF3F0] text-[#2F3D35]">
              <X className="size-5" aria-hidden />
            </button>
          </div>

          {step === "main" ? (
            <div className="flex flex-col gap-4">
              <div className="card px-4 py-3">
                <p className="text-[13px] font-bold text-[#5D6B63]">Signed in as</p>
                <p className="truncate text-[16px] font-bold text-[#0F1A14]">{account.email}</p>
                {account.businessName ? <p className="mt-1 truncate text-[15px] text-[#2F3D35]">{account.businessName}</p> : null}
              </div>

              {onOpenShopLink ? (
                <button
                  type="button"
                  onClick={onOpenShopLink}
                  className="card flex min-h-14 w-full items-center gap-3 px-4 text-left text-[15px] font-extrabold text-[#0F1A14] active:bg-[#EEF3F0]"
                >
                  <span className="flex size-9 items-center justify-center rounded-xl bg-[#E4F1EA] text-[#0B4D35]">
                    <Link2 className="size-5" aria-hidden />
                  </span>
                  <span className="flex-1">
                    Shop link
                    <span className="block text-[12.5px] font-medium text-[#556259]">Let buyers send orders from a link</span>
                  </span>
                </button>
              ) : null}

              {onOpenPay ? (
                <button
                  type="button"
                  onClick={onOpenPay}
                  className="card flex min-h-14 w-full items-center gap-3 px-4 text-left text-[15px] font-extrabold text-[#0F1A14] active:bg-[#EEF3F0]"
                >
                  <span className="flex size-9 items-center justify-center rounded-xl bg-[#E4F1EA] text-[#0B4D35]">
                    <Landmark className="size-5" aria-hidden />
                  </span>
                  <span className="flex-1">
                    Where customers should pay
                    <span className="block text-[12.5px] font-medium text-[#556259]">Your bank or wallet details</span>
                  </span>
                </button>
              ) : null}

              <NotificationsSetting />

              <div className="card flex items-start gap-3 px-4 py-3">
                {sync.phase === "error" || sync.phase === "offline" ? (
                  <CloudOff className="mt-0.5 size-6 shrink-0 text-[#B45309]" aria-hidden />
                ) : (
                  <CloudCheck className="mt-0.5 size-6 shrink-0 text-[#059669]" aria-hidden />
                )}
                <div className="min-w-0 flex-1 text-[14px] text-[#2F3D35]" role="status">
                  <p className="font-bold text-[#0F1A14]">
                    {syncing
                      ? "Syncing..."
                      : sync.justSaved && pending === 0
                        ? "Everything is saved"
                        : sync.phase === "error"
                          ? "Could not sync. Try again."
                          : sync.phase === "offline"
                            ? "Waiting for network"
                            : "Saved"}
                  </p>
                  <p>Last synced: {ago(sync.lastSyncedAt)}</p>
                  {pending > 0 ? (
                    <p>
                      {pending} change{pending === 1 ? "" : "s"} waiting to sync
                    </p>
                  ) : null}
                </div>
              </div>

              <button type="button" className="btn btn-primary" disabled={syncing} onClick={() => void syncNow(true)}>
                <RefreshCw className={`size-5 ${syncing ? "animate-spin" : ""}`} aria-hidden />
                {syncing ? "Syncing..." : "Sync now"}
              </button>
              <button type="button" className="btn btn-quiet" onClick={openSignOut}>
                <LogOut className="size-5" aria-hidden />
                Sign out
              </button>
              <button
                type="button"
                className="min-h-11 text-[14px] font-bold text-red-700 underline"
                onClick={() => {
                  setError(null);
                  setPassword("");
                  setRemoveLocal(true);
                  setStep("delete");
                }}
              >
                Delete my account
              </button>
            </div>
          ) : null}

          {step === "signout" ? (
            <div className="flex flex-col gap-4">
              {pending > 0 ? (
                <div className="rounded-2xl bg-[#FEF0C7] px-4 py-3 text-[14px] text-[#7A4300]">
                  <p className="font-bold">
                    {pending} change{pending === 1 ? " is" : "s are"} not saved online yet.
                  </p>
                  <p className="mt-1">Sync first so you do not lose them.</p>
                  <button
                    type="button"
                    className="btn btn-primary mt-3 w-full"
                    disabled={syncing}
                    onClick={() => void syncNow(true)}
                  >
                    <RefreshCw className={`size-5 ${syncing ? "animate-spin" : ""}`} aria-hidden />
                    {syncing ? "Syncing..." : "Sync now"}
                  </button>
                </div>
              ) : (
                <p className="text-[15px] text-[#5D6B63]">Everything is saved online. You can log in again on any phone to get it back.</p>
              )}
              <label className="flex items-start gap-3 rounded-2xl bg-[#EEF3F0] px-3 py-3 text-[14px] text-[#2F3D35]">
                <input
                  type="checkbox"
                  checked={removeLocal}
                  onChange={(e) => setRemoveLocal(e.target.checked)}
                  className="mt-0.5 size-5 shrink-0 accent-[#0B4D35]"
                />
                <span>
                  <span className="font-bold">Also remove my records from this phone.</span> Best on a shared phone.
                  {removeLocal && pending > 0 ? (
                    <span className="mt-1 block font-bold text-red-700">
                      The {pending} unsaved change{pending === 1 ? "" : "s"} will be lost.
                    </span>
                  ) : null}
                </span>
              </label>
              <button type="button" className="btn btn-primary min-h-[54px]" disabled={busy} onClick={() => void signOut()}>
                {busy ? "Signing out…" : "Sign out"}
              </button>
              <button type="button" className="btn btn-quiet" onClick={() => setStep("main")}>
                Cancel
              </button>
            </div>
          ) : null}

          {step === "delete" ? (
            <div className="flex flex-col gap-4">
              <p className="text-[15px] text-[#5D6B63]">
                This removes your account and every record kept online for it. It cannot be undone. Type your password to
                confirm.
              </p>
              <PasswordField value={password} onChange={setPassword} autoFocus />
              <label className="flex items-start gap-3 rounded-2xl bg-[#EEF3F0] px-3 py-3 text-[14px] text-[#2F3D35]">
                <input
                  type="checkbox"
                  checked={removeLocal}
                  onChange={(e) => setRemoveLocal(e.target.checked)}
                  className="mt-0.5 size-5 shrink-0 accent-[#0B4D35]"
                />
                <span>Also remove my records from this phone.</span>
              </label>
              <ErrorNote>{error}</ErrorNote>
              <button type="button" className="btn btn-danger min-h-[54px]" disabled={busy} onClick={() => void removeAccount()}>
                <Trash2 className="size-5" aria-hidden />
                {busy ? "Deleting…" : "Delete my account"}
              </button>
              <button type="button" className="btn btn-quiet" onClick={() => setStep("main")}>
                Cancel
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
