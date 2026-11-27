import nodemailer, { type Transporter } from "nodemailer";

/**
 * Sign-in code emails through a Gmail account and a Google App Password
 * (Google Account → Security → 2-Step Verification → App passwords). Server-only.
 * Gmail allows about 500 emails a day from a normal account.
 */
function config() {
  const user = process.env.GMAIL_USER?.trim();
  // Google shows the app password in groups of four; spaces are not part of it.
  const pass = process.env.GMAIL_APP_PASSWORD?.replace(/\s+/g, "");
  return user && pass ? { user, pass } : null;
}

export function emailConfigured(): boolean {
  return config() !== null;
}

let transport: Transporter | null = null;

function getTransport(): Transporter {
  const c = config();
  if (!c) throw new Error("GMAIL_USER / GMAIL_APP_PASSWORD missing");
  transport ??= nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: { user: c.user, pass: c.pass },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });
  return transport;
}

export async function sendCodeEmail(to: string, code: string): Promise<{ ok: true } | { ok: false; status: string }> {
  const c = config();
  if (!c) return { ok: false, status: "not_configured" };
  const spaced = `${code.slice(0, 3)} ${code.slice(3)}`;
  try {
    await getTransport().sendMail({
      // Gmail only sends as the signed-in account; the display name is ours.
      from: { name: "OnRecord", address: c.user },
      to,
      subject: `${code} is your OnRecord code`,
      text: `Your OnRecord sign-in code is ${spaced}.\n\nIt works for 10 minutes. If you did not ask for it, you can ignore this email.`,
      html: `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:420px;margin:0 auto;padding:24px;color:#0F0A2E">
  <p style="font-size:16px;margin:0 0 16px">Your OnRecord sign-in code is:</p>
  <p style="font-size:34px;font-weight:800;letter-spacing:6px;margin:0 0 16px">${spaced}</p>
  <p style="font-size:14px;color:#55517F;margin:0">It works for 10 minutes. If you did not ask for it, you can ignore this email.</p>
</div>`,
    });
    return { ok: true };
  } catch (e) {
    // SMTP response code only (e.g. 535 bad password, 550 daily limit); never the address.
    const err = e as { responseCode?: number; code?: string };
    return { ok: false, status: String(err.responseCode ?? err.code ?? "unknown") };
  }
}
