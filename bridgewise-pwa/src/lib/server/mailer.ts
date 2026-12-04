import nodemailer, { type Transporter } from "nodemailer";
import type { ServerStore } from "@/lib/server/store";

/**
 * Emails go out through Gmail SMTP with an app password. A normal Gmail
 * account can send about 500 a day, so there is a global daily limit below
 * that and a per-address limit. Only the error type is ever logged.
 */
export const GLOBAL_DAILY_LIMIT = 450;
export const PER_ADDRESS_HOURLY_LIMIT = 5;

export type MailKind = "verify" | "reset" | "already_registered" | "report" | "shop_orders";
export type Mail = { to: string; kind: MailKind; code?: string; body?: string };
export type SendResult = { ok: true } | { ok: false; reason: "limit" | "failed" };

type Sender = (m: { to: string; subject: string; text: string; html: string }) => Promise<void>;

let testSender: ((m: Mail) => void) | null = null;

/** Tests only: capture emails instead of sending them. */
export function setMailerForTests(fn: ((m: Mail) => void) | null) {
  testSender = fn;
}

export function emailConfigured(): boolean {
  return !!process.env.GMAIL_USER?.trim() && !!process.env.GMAIL_APP_PASSWORD?.trim();
}

let transport: Transporter | null = null;

function gmailSender(): Sender {
  const user = process.env.GMAIL_USER!.trim();
  // Google shows the app password in groups of four; the spaces are not part of it.
  const pass = process.env.GMAIL_APP_PASSWORD!.replace(/\s+/g, "");
  const name = process.env.MAIL_FROM_NAME?.trim() || "OnRecord";
  transport ??= nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: { user, pass },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });
  return async (m) => {
    await transport!.sendMail({ from: { name, address: user }, ...m });
  };
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function wrap(lines: string[], code?: string): string {
  const big = code
    ? `<p style="font-size:36px;font-weight:800;letter-spacing:8px;margin:8px 0 20px;color:#0B4D35">${esc(code)}</p>`
    : "";
  const [first, ...rest] = lines;
  return `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:440px;margin:0 auto;padding:24px;color:#0F1A14">
  <p style="font-size:20px;font-weight:800;margin:0 0 16px;color:#0B4D35">OnRecord</p>
  <p style="font-size:16px;margin:0 0 8px">${esc(first)}</p>${big}
  ${rest.map((l) => `<p style="font-size:14px;color:#5D6B63;margin:0 0 8px">${esc(l)}</p>`).join("\n  ")}
</div>`;
}

export function composeMail(m: Mail): { subject: string; text: string; html: string } {
  if (m.kind === "shop_orders") {
    const body = (m.body ?? "").slice(0, 400);
    return {
      subject: "New orders from your OnRecord shop link",
      text: `${body}\n\nYou can turn this email off in OnRecord, under Shop link.`,
      html: wrap([body, "You can turn this email off in OnRecord, under Shop link."]),
    };
  }
  if (m.kind === "report") {
    const body = (m.body ?? "").slice(0, 6000);
    const lines = body.split("\n").filter((l) => l.trim() !== "");
    return {
      subject: "Your OnRecord business report",
      text: `${body}\n\nSent from OnRecord at your request.`,
      html: wrap(lines.length ? lines : ["Your OnRecord business report"]),
    };
  }
  const footer = "If you did not ask for this, you can ignore this email. Your account is safe.";
  if (m.kind === "verify") {
    const lines = ["Here is your code to finish creating your OnRecord account:", "The code works for 15 minutes.", footer];
    return { subject: `Your OnRecord code: ${m.code}`, text: `${lines[0]}\n\n${m.code}\n\n${lines[1]}\n${lines[2]}`, html: wrap(lines, m.code) };
  }
  if (m.kind === "reset") {
    const lines = ["Here is your code to set a new OnRecord password:", "The code works for 15 minutes.", footer];
    return { subject: `Reset your OnRecord password: ${m.code}`, text: `${lines[0]}\n\n${m.code}\n\n${lines[1]}\n${lines[2]}`, html: wrap(lines, m.code) };
  }
  const lines = [
    "Someone tried to create an OnRecord account with this email, but you already have one.",
    "Open OnRecord and log in. If you have forgotten your password, tap “Forgot password”.",
    footer,
  ];
  return { subject: "You already have an OnRecord account", text: lines.join("\n\n"), html: wrap(lines) };
}

/** Sends one email if the global and per-address limits allow it. */
export async function sendMail(store: ServerStore, m: Mail): Promise<SendResult> {
  const day = new Date().toISOString().slice(0, 10);
  if (!(await store.hitRateLimit(`mail:to:${m.to}`, PER_ADDRESS_HOURLY_LIMIT, 3600))) return { ok: false, reason: "limit" };
  if (!(await store.hitRateLimit(`mail:all:${day}`, GLOBAL_DAILY_LIMIT, 86_400))) {
    console.error("mail_daily_limit_reached");
    return { ok: false, reason: "limit" };
  }
  if (testSender) {
    testSender(m);
    return { ok: true };
  }
  if (!emailConfigured()) {
    console.error("mail_not_configured");
    return { ok: false, reason: "failed" };
  }
  try {
    await gmailSender()({ to: m.to, ...composeMail(m) });
    return { ok: true };
  } catch (e) {
    const err = e as { responseCode?: number; code?: string };
    console.error("mail_send_failed", String(err.responseCode ?? err.code ?? "unknown"));
    return { ok: false, reason: "failed" };
  }
}
