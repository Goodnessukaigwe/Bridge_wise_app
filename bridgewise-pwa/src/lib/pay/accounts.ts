import { naira } from "@/lib/stock/model";
import { summariseLines } from "@/lib/orders/lines";

/** Where customers should pay. Typed by the vendor; the app never connects to a bank. */
export type PayAccount = { id: string; bank: string; number: string; name: string; main?: boolean };

export type PaySettings = {
  accounts: PayAccount[];
  /** Show the accounts that are switched on to anyone who has the shop link. */
  showOnLink: boolean;
  /** Use the accounts in the payment messages the vendor sends. */
  useInMessages: boolean;
  /** When an account number, bank or name last changed (ms). */
  changedAt?: number;
};

export const MAX_ACCOUNTS = 3;

export const EMPTY_PAY: PaySettings = { accounts: [], showOnLink: true, useInMessages: true };

export const digitsOnly = (s: string) => s.replace(/\D/g, "");

/** A gentle hint, never a block. Null when there is nothing to say. */
export function numberHint(raw: string): string | null {
  const d = digitsOnly(raw);
  if (!raw.trim()) return null;
  if (d.length === 0) return "Account numbers are made of digits only.";
  if (d.length !== 10) return "Nigerian account numbers have 10 digits. Check this one.";
  return null;
}

export const hasContent = (a: PayAccount) => !!(a.bank.trim() || a.number.trim() || a.name.trim());

/** Tidy stored or typed settings: at most three accounts, empty ones dropped, exactly one main. */
export function normalisePay(raw: unknown): PaySettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<PaySettings>;
  const list = Array.isArray(r.accounts) ? r.accounts : [];
  const accounts: PayAccount[] = list
    .filter((a): a is PayAccount => !!a && typeof a === "object")
    .map((a, i) => ({
      id: typeof a.id === "string" && a.id ? a.id.slice(0, 40) : `acc${i + 1}`,
      bank: typeof a.bank === "string" ? a.bank.trim().slice(0, 40) : "",
      number: typeof a.number === "string" ? digitsOnly(a.number).slice(0, 20) : "",
      name: typeof a.name === "string" ? a.name.trim().slice(0, 60) : "",
      main: a.main === true,
    }))
    .filter(hasContent)
    .slice(0, MAX_ACCOUNTS);
  const mainIdx = accounts.findIndex((a) => a.main);
  accounts.forEach((a, i) => (a.main = accounts.length > 0 && i === (mainIdx >= 0 ? mainIdx : 0)));
  return {
    accounts,
    showOnLink: r.showOnLink !== false,
    useInMessages: r.useInMessages !== false,
    ...(typeof r.changedAt === "number" ? { changedAt: r.changedAt } : {}),
  };
}

/** The main account first, then the others in the order saved. */
export function ordered(p: PaySettings): PayAccount[] {
  return [...p.accounts.filter((a) => a.main), ...p.accounts.filter((a) => !a.main)];
}

/** True when saving would change where money goes: a number, bank or name edited, or an account removed. */
export function movesMoney(before: PaySettings, after: PaySettings): boolean {
  for (const b of before.accounts) {
    const a = after.accounts.find((x) => x.id === b.id);
    if (!a) return true;
    if (a.number !== b.number || a.bank !== b.bank || a.name !== b.name) return true;
  }
  return false;
}

/** 'GTBank, 0123456789, Goody Chops' */
export function payLine(a: Pick<PayAccount, "bank" | "number" | "name">): string {
  return [a.bank, a.number, a.name].map((s) => s.trim()).filter(Boolean).join(", ");
}

/** What the shop link publishes: only when the switch is on, and only the three public fields. */
export type PublicAccount = { bank: string; number: string; name: string };
export function publicAccounts(p: PaySettings | undefined | null): PublicAccount[] {
  if (!p || !p.showOnLink) return [];
  return ordered(p)
    .filter((a) => a.number.trim() || a.name.trim())
    .map((a) => ({ bank: a.bank, number: a.number, name: a.name }));
}

/**
 * The message the vendor sends to a customer who has not paid yet. Null when
 * the vendor has no account to share or has switched the messages off.
 */
export function paymentDetailsMessage(input: { customer?: string | null; total: number | null; settings: PaySettings | null | undefined; shopName?: string | null; lines?: Array<{ product_name: string; quantity: number }> }): string | null {
  const s = input.settings;
  if (!s || !s.useInMessages) return null;
  const accs = ordered(s).filter((a) => a.number.trim() || a.name.trim());
  if (accs.length === 0) return null;
  const who = (input.customer ?? "").trim();
  const shop = (input.shopName ?? "").trim();
  const order = shop ? `thank you for your order from ${shop}.` : "thank you for your order.";
  const hello = who ? `Hello ${who}, ${order}` : `Hello, ${order}`;
  const items = input.lines && input.lines.length > 0 ? ` ${linesSentence(input.lines)}` : "";
  const total = input.total && input.total > 0 ? ` Your total is ${naira(input.total)}.` : "";
  const [first, ...rest] = accs;
  const more = rest.length ? ` You can also pay to ${rest.map(payLine).join(" or ")}.` : "";
  return `${hello}${items}${total} Please pay to ${payLine(first)}.${more} Please confirm with me on this chat before you pay. Send the alert here after paying.`;
}

/** 'You ordered Jollof rice x2, Chicken x1 and Zobo x3.' Shortened with '+N more' when there are more than six. */
export function linesSentence(lines: Array<{ product_name: string; quantity: number }>): string {
  return `You ordered ${summariseLines(lines, 6)}.`;
}
