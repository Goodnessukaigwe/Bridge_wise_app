import { GoogleGenAI } from "@google/genai";
import { createThrottle } from "@/lib/agent/throttle";
import {
  buildReportPrompt,
  REPORT_MODEL,
  REPORT_MODEL_FALLBACK,
  REPORT_RESPONSE_SCHEMA,
  REPORT_SYSTEM_INSTRUCTION,
} from "@/lib/report/prompt";
import { coerceAdvice, validateSummary } from "@/lib/report/summary";
import { clientIp, fail, ok, verifyAuth } from "@/lib/server/http";

export const runtime = "nodejs";
export const maxDuration = 60;

/** An aggregated summary is a few kilobytes. Anything bigger is not one. */
const MAX_BODY_BYTES = 12_000;
const TIMEOUT_MS = 40_000;

// A few reports an hour per device is plenty; this stops a runaway client.
const allow = createThrottle(8, 60 * 60_000);

let activeModel = REPORT_MODEL;

function unavailable(error: unknown): boolean {
  const m = error instanceof Error ? error.message : String(error);
  return m.includes('"code":404') || m.includes("no longer available");
}

/**
 * POST { summary } → { advice }. The summary is totals and product names only.
 * The model writes the words; it does no arithmetic. Nothing is stored and the
 * request body is never logged.
 */
export async function POST(request: Request) {
  // Only signed-in vendors can spend the Gemini quota.
  if (!(await verifyAuth(request))) return fail("auth_required", 401);
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return fail("unavailable", 503);

  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) return fail("too_large", 413);

  const device = request.headers.get("x-onrecord-device")?.slice(0, 64) || clientIp(request);
  if (!allow(device)) return fail("throttled", 429);

  const text = await request.text().catch(() => "");
  if (!text || text.length > MAX_BODY_BYTES) return fail("too_large", 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return fail("bad_request", 400);
  }
  const summary = validateSummary((body as { summary?: unknown } | null)?.summary);
  if (!summary) return fail("bad_request", 400);

  const ai = new GoogleGenAI({ apiKey });
  const prompt = buildReportPrompt(summary);

  async function run(model: string) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      return await ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          systemInstruction: REPORT_SYSTEM_INSTRUCTION,
          responseMimeType: "application/json",
          responseSchema: REPORT_RESPONSE_SCHEMA,
          temperature: 0.4,
          maxOutputTokens: 1200,
          thinkingConfig: { thinkingBudget: 0 },
          abortSignal: controller.signal,
        },
      });
    } finally {
      clearTimeout(timer);
    }
  }

  try {
    let response;
    try {
      response = await run(activeModel);
    } catch (e) {
      if (activeModel === REPORT_MODEL_FALLBACK || !unavailable(e)) throw e;
      activeModel = REPORT_MODEL_FALLBACK;
      response = await run(activeModel);
    }
    const raw = response.text?.trim();
    if (!raw) return fail("model_failed", 502);
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return fail("model_failed", 502);
    }
    const advice = coerceAdvice(parsed);
    if (!advice) return fail("model_failed", 502);
    return ok({ ok: true, advice });
  } catch (e) {
    // The kind of failure only, never content.
    console.error("report_failed", e instanceof Error ? e.message.slice(0, 80) : "");
    return fail("model_failed", 502);
  }
}
