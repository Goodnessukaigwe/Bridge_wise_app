/**
 * Sign-in code emails through Resend's HTTP API. Server-only.
 * RESEND_FROM must be an address on a domain verified in Resend,
 * e.g. `OnRecord <no-reply@yourdomain.com>`.
 */
export function emailConfigured(): boolean {
  return !!process.env.RESEND_API_KEY?.trim() && !!process.env.RESEND_FROM?.trim();
}

export async function sendCodeEmail(to: string, code: string): Promise<{ ok: true } | { ok: false; status: number }> {
  const spaced = `${code.slice(0, 3)} ${code.slice(3)}`;
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY!.trim()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: process.env.RESEND_FROM!.trim(),
      to: [to],
      subject: `${code} is your OnRecord code`,
      text: `Your OnRecord sign-in code is ${spaced}.\n\nIt works for 10 minutes. If you did not ask for it, you can ignore this email.`,
      html: `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:420px;margin:0 auto;padding:24px;color:#0F0A2E">
  <p style="font-size:16px;margin:0 0 16px">Your OnRecord sign-in code is:</p>
  <p style="font-size:34px;font-weight:800;letter-spacing:6px;margin:0 0 16px">${spaced}</p>
  <p style="font-size:14px;color:#55517F;margin:0">It works for 10 minutes. If you did not ask for it, you can ignore this email.</p>
</div>`,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  return res.ok ? { ok: true } : { ok: false, status: res.status };
}
