"use client";

import { Plus, Search, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useAuth } from "@/components/auth/AuthGate";
import { Panel } from "@/components/ui/Panel";
import { Hint, Sheet } from "@/components/ui/Sheet";
import { confirmPassword } from "@/lib/auth/client";
import { loadBusiness, savePay } from "@/lib/business";
import { MAX_ACCOUNTS, EMPTY_PAY, movesMoney, normalisePay, numberHint, type PayAccount, type PaySettings } from "@/lib/pay/accounts";
import { BANKS, OTHER_BANK, searchBanks } from "@/lib/pay/banks";
import { MISSING_WORDS, identityMissing } from "@/lib/pay/identity";

const newId = () => `acc${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const blank = (main: boolean): PayAccount => ({ id: newId(), bank: "", number: "", name: "", main });

function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={`relative h-8 w-14 shrink-0 rounded-full transition-colors ${on ? "bg-[#0B4D35]" : "bg-[#C9D6CF]"}`}
    >
      <span className={`absolute top-1 size-6 rounded-full bg-white shadow transition-all ${on ? "left-7" : "left-1"}`} />
    </button>
  );
}

function BankPicker({ onPick, onClose }: { onPick: (name: string) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const list = useMemo(() => searchBanks(q), [q]);
  return (
    <Sheet title="Bank or wallet" onClose={onClose} z={70}>
      <label className="relative mb-2 block">
        <span className="sr-only">Search banks and wallets</span>
        <Search className="pointer-events-none absolute left-3.5 top-1/2 size-[18px] -translate-y-1/2 text-[#556259]" aria-hidden />
        <input value={q} onChange={(e) => setQ(e.target.value)} type="search" placeholder="Search" className="field !pl-10" autoFocus />
      </label>
      <ul className="max-h-[50vh] overflow-y-auto">
        {list.map((b) => (
          <li key={b.name}>
            <button type="button" onClick={() => onPick(b.name)} className="flex min-h-12 w-full items-center justify-between border-b border-[#EEF3F0] px-1 text-left text-[15.5px] font-bold text-[#0F1A14]">
              {b.name}
              {b.wallet ? <span className="text-[12px] font-semibold text-[#556259]">Wallet</span> : null}
            </button>
          </li>
        ))}
        <li>
          <button type="button" onClick={() => onPick(OTHER_BANK)} className="flex min-h-12 w-full items-center px-1 text-left text-[15.5px] font-bold text-[#11674A]">
            Other
          </button>
        </li>
      </ul>
    </Sheet>
  );
}

type Step = "edit" | "identity" | "review" | "password";

/** Keeps what was typed while the vendor adds their shop details, then hands it back. */
let carried: { accounts: PayAccount[]; showOnLink: boolean; useInMessages: boolean } | null = null;

/** 'Where customers should pay': up to three accounts the vendor types in. The app never connects to a bank. */
export function PaymentDetailsScreen({ onClose, onOpenBusiness }: { onClose: () => void; onOpenBusiness?: () => void }) {
  const auth = useAuth();
  const saved = useMemo<PaySettings>(() => loadBusiness()?.pay ?? EMPTY_PAY, []);
  const [start] = useState(() => {
    const c = carried;
    carried = null;
    return c;
  });
  const [accounts, setAccounts] = useState<PayAccount[]>(() => start?.accounts ?? (saved.accounts.length > 0 ? saved.accounts.map((a) => ({ ...a })) : [blank(true)]));
  const [showOnLink, setShowOnLink] = useState(start?.showOnLink ?? saved.showOnLink);
  const [useInMessages, setUseInMessages] = useState(start?.useInMessages ?? saved.useInMessages);
  const business = loadBusiness();
  const missing = identityMissing(business);
  const displayOff = business?.shop?.showOnLink === false;
  const [step, setStep] = useState<Step>("edit");
  const [pickFor, setPickFor] = useState<string | null>(null);
  const [otherBank, setOtherBank] = useState<Set<string>>(
    () => new Set(saved.accounts.filter((a) => a.bank && !BANKS.some((b) => b.name === a.bank)).map((a) => a.id)),
  );
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const patch = (id: string, p: Partial<PayAccount>) => setAccounts((l) => l.map((a) => (a.id === id ? { ...a, ...p } : a)));
  const makeMain = (id: string) => setAccounts((l) => l.map((a) => ({ ...a, main: a.id === id })));
  const remove = (id: string) =>
    setAccounts((l) => {
      const next = l.filter((a) => a.id !== id);
      if (next.length > 0 && !next.some((a) => a.main)) next[0] = { ...next[0], main: true };
      return next;
    });

  const draft = (): PaySettings => normalisePay({ accounts, showOnLink, useInMessages, changedAt: saved.changedAt });
  const hasAccountsNow = draft().accounts.length > 0;

  function commit() {
    const next = draft();
    const changed = movesMoney(saved, next) || (saved.accounts.length === 0 && next.accounts.length > 0);
    const ok = savePay({ ...next, ...(changed ? { changedAt: Date.now() } : {}) });
    if (!ok) {
      setError("Could not save on this phone. Please try again.");
      setStep("edit");
      return;
    }
    onClose();
  }

  async function afterReview() {
    setError(null);
    const needsPassword = !!auth.account && movesMoney(saved, draft());
    if (needsPassword) {
      setPassword("");
      setStep("password");
      return;
    }
    commit();
  }

  async function checkPassword() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await confirmPassword(password);
      if (!r.ok) {
        setError(r.code === "offline" || r.code === "auth_required" ? "You need to be online to change saved account details." : r.message);
        return;
      }
      commit();
    } finally {
      setBusy(false);
    }
  }

  const shownAccounts = draft().accounts;

  return (
    <Panel title="Where customers should pay" backLabel="Back" onClose={onClose}>
      {step === "edit" ? (
        <form
          className="flex flex-col gap-4 pb-6"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            // A bank account is not saved until buyers can see who they are paying.
            if (hasAccountsNow && identityMissing(loadBusiness()).length > 0) {
              setStep("identity");
              return;
            }
            if (!hasAccountsNow && saved.accounts.length === 0) {
              // Nothing to save: save the switches only.
              commit();
              return;
            }
            setStep("review");
          }}
        >
          <p className="text-[14.5px] text-[#556259]">
            Type the account where you want customers to send money. OnRecord never connects to your bank and never asks for a PIN, a password or a card number.
          </p>
          {accounts.map((a, i) => {
            const hint = numberHint(a.number);
            const isOther = otherBank.has(a.id);
            return (
              <fieldset key={a.id} className="card flex flex-col gap-3 p-4">
                <legend className="sr-only">Account {i + 1}</legend>
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[15px] font-extrabold text-[#0F1A14]">Account {i + 1}</p>
                  <div className="flex items-center gap-1">
                    {accounts.length > 1 ? (
                      <button
                        type="button"
                        onClick={() => makeMain(a.id)}
                        aria-pressed={!!a.main}
                        className={`min-h-9 rounded-full px-3 text-[12.5px] font-extrabold ${a.main ? "bg-[#0B4D35] text-[#C8F169]" : "bg-[#EEF3F0] text-[#2F3D35]"}`}
                      >
                        {a.main ? "Main account" : "Make main"}
                      </button>
                    ) : null}
                    <button type="button" onClick={() => remove(a.id)} aria-label={`Remove account ${i + 1}`} className="icon-btn bg-[#FDECEC] text-[#B93A3A]">
                      <Trash2 className="size-[18px]" aria-hidden />
                    </button>
                  </div>
                </div>
                <div>
                  <p className="label">Bank or wallet</p>
                  <button
                    type="button"
                    onClick={() => setPickFor(a.id)}
                    className="field mt-1 flex items-center justify-between text-left"
                    aria-label={`Bank or wallet for account ${i + 1}`}
                  >
                    <span className={a.bank ? "text-[#0F1A14]" : "text-[#8B9890]"}>{a.bank && !isOther ? a.bank : isOther ? "Other" : "Choose"}</span>
                    <span aria-hidden className="text-[#556259]">▾</span>
                  </button>
                  {isOther ? (
                    <input
                      value={a.bank === OTHER_BANK ? "" : a.bank}
                      onChange={(e) => patch(a.id, { bank: e.target.value })}
                      className="field mt-2"
                      placeholder="Name of the bank or wallet"
                      aria-label="Name of the bank or wallet"
                      maxLength={40}
                    />
                  ) : null}
                </div>
                <label className="label">
                  Account number
                  <input
                    value={a.number}
                    onChange={(e) => patch(a.id, { number: e.target.value.replace(/[^\d\s]/g, "").slice(0, 20) })}
                    className="field mt-1"
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder="0123456789"
                    aria-invalid={!!hint}
                  />
                </label>
                {hint ? <Hint>{hint}</Hint> : null}
                <label className="label">
                  Account name
                  <input value={a.name} onChange={(e) => patch(a.id, { name: e.target.value })} className="field mt-1" placeholder="Goody Chops" autoComplete="off" maxLength={60} />
                </label>
              </fieldset>
            );
          })}
          {accounts.length < MAX_ACCOUNTS ? (
            <button type="button" onClick={() => setAccounts((l) => [...l, blank(l.length === 0)])} className="btn btn-quiet min-h-12">
              <Plus className="size-5" aria-hidden />
              Add another account
            </button>
          ) : null}

          <div className="card flex flex-col gap-4 p-4">
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-[15px] font-extrabold text-[#0F1A14]">Show on my shop link</p>
                <p className="text-[13px] text-[#556259]">Anyone who has your shop link can see these details. Only turn this on if you are happy for that.</p>
                {displayOff ? (
                  <p className="mt-1 text-[13px] font-bold text-[#7A4300]">
                    {"Not shown for now: your shop details are switched off on your shop link. Turn on 'Show these details on my shop link' in Business details first."}
                  </p>
                ) : null}
              </div>
              <Switch on={showOnLink && !displayOff} onChange={setShowOnLink} label="Show on my shop link" />
            </div>
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-[15px] font-extrabold text-[#0F1A14]">Use in payment messages</p>
                <p className="text-[13px] text-[#556259]">Adds your account to the messages you send to customers who have not paid.</p>
              </div>
              <Switch on={useInMessages} onChange={setUseInMessages} label="Use in payment messages" />
            </div>
          </div>

          {saved.changedAt ? (
            <p className="text-[13px] text-[#556259]">
              Last changed {new Date(saved.changedAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}
            </p>
          ) : null}
          {error ? <Hint>{error}</Hint> : null}
          <button type="submit" className="btn btn-primary min-h-[54px]">
            Save
          </button>
        </form>
      ) : null}

      {step === "identity" ? (
        <div className="flex flex-col gap-4 pb-6">
          <p className="rounded-2xl bg-[#FFF1D9] px-4 py-3 text-[15px] font-bold text-[#7A4300]">
            Add your shop details first, so buyers know who they are paying.
          </p>
          <p className="text-[14.5px] text-[#2F3D35]">Still needed: {missing.length ? missing.map((m) => MISSING_WORDS[m]).join(", ") : "nothing. You can save now."}.</p>
          {missing.length > 0 ? (
            <button
              type="button"
              className="btn btn-primary min-h-[54px]"
              onClick={() => {
                carried = { accounts, showOnLink, useInMessages };
                onOpenBusiness?.();
              }}
            >
              Add shop details
            </button>
          ) : (
            <button type="button" className="btn btn-primary min-h-[54px]" onClick={() => setStep("review")}>
              Continue
            </button>
          )}
          <button type="button" onClick={() => setStep("edit")} className="min-h-12 text-[15px] font-bold text-[#11674A]">
            Back
          </button>
        </div>
      ) : null}

      {step === "review" ? (
        <div className="flex flex-col gap-4 pb-6">
          <p className="rounded-2xl bg-[#FFF1D9] px-4 py-3 text-[14.5px] font-bold text-[#7A4300]">
            Check these carefully. A wrong number sends your customers&apos; money to someone else.
          </p>
          {shownAccounts.length === 0 ? (
            <p className="card px-4 py-4 text-[15px] text-[#556259]">No account will be saved. Your customers will not see payment details.</p>
          ) : (
            shownAccounts.map((a) => (
              <div key={a.id} className="card p-4" data-testid="review-account">
                {shownAccounts.length > 1 ? <p className="text-[12.5px] font-extrabold text-[#11674A]">{a.main ? "Main account" : "Other account"}</p> : null}
                {a.bank ? <p className="text-[17px] font-bold text-[#0F1A14]">{a.bank}</p> : null}
                {a.number ? <p className="break-all font-mono text-[30px] font-extrabold leading-tight tracking-wider text-[#0F1A14]">{a.number}</p> : null}
                {a.name ? <p className="text-[18px] font-bold text-[#2F3D35]">{a.name}</p> : null}
              </div>
            ))
          )}
          <button type="button" onClick={() => void afterReview()} className="btn btn-primary min-h-[56px] text-[17px]">
            Yes, these are correct
          </button>
          <button type="button" onClick={() => setStep("edit")} className="min-h-12 text-[15px] font-bold text-[#11674A]">
            Go back and change
          </button>
        </div>
      ) : null}

      {step === "password" ? (
        <form
          className="flex flex-col gap-4 pb-6"
          onSubmit={(e) => {
            e.preventDefault();
            void checkPassword();
          }}
        >
          <p className="text-[15px] text-[#2F3D35]">
            To protect your customers, type your OnRecord password to change or remove saved account details.
          </p>
          <label className="label">
            Password
            <input value={password} onChange={(e) => setPassword(e.target.value)} type="password" className="field mt-1" autoComplete="current-password" autoFocus />
          </label>
          {error ? <Hint>{error}</Hint> : null}
          <button type="submit" disabled={busy || !password} className="btn btn-primary min-h-[54px]">
            {busy ? "Checking…" : "Confirm and save"}
          </button>
          <button type="button" onClick={() => setStep("review")} className="min-h-12 text-[15px] font-bold text-[#11674A]">
            Back
          </button>
        </form>
      ) : null}

      {pickFor ? (
        <BankPicker
          onClose={() => setPickFor(null)}
          onPick={(name) => {
            const id = pickFor;
            setPickFor(null);
            setOtherBank((s) => {
              const n = new Set(s);
              if (name === OTHER_BANK) n.add(id);
              else n.delete(id);
              return n;
            });
            patch(id, { bank: name === OTHER_BANK ? "" : name });
          }}
        />
      ) : null}
    </Panel>
  );
}


