import { GoogleGenAI } from "@google/genai";
import { NextResponse } from "next/server";
import { coerceAlert } from "@/lib/alert/coerce";
import { maskAlert } from "@/lib/alert/mask";
import { ALERT_RESPONSE_SCHEMA, ALERT_SYSTEM_INSTRUCTION, PARSE_MODEL, PARSE_MODEL_FALLBACK } from "@/lib/ai/prompts";
import { verifyAuth } from "@/lib/server/http";

export const runtime = "nodejs";

let activeModel = PARSE_MODEL;

/**
 * POST { text } → alert fields. The phone has already removed balances and
 * hidden account numbers; this route does it again in case it is called by
 * anything else. It reads only: it never touches orders, stock or money, and it
 * never stores or logs the text.
 */
export async function POST(request: Request) {
  if (!(await verifyAuth(request))) return NextResponse.json({ error: "auth_required" }, { status: 401 });
  let body: { text?: unknown };
  try {
    body = (await request.json()) as { text?: unknown };
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const raw = typeof body.text === "string" ? body.text : "";
  if (!raw.trim() || raw.length > 4000) return NextResponse.json({ error: "text_required" }, { status: 400 });
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return NextResponse.json({ error: "alert_unavailable" }, { status: 503 });

  const text = maskAlert(raw);
  const ai = new GoogleGenAI({ apiKey });
  const run = (model: string) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    return ai.models
      .generateContent({
        model,
        contents: `Alert:\n${text}`,
        config: {
          systemInstruction: ALERT_SYSTEM_INSTRUCTION,
          responseMimeType: "application/json",
          responseSchema: ALERT_RESPONSE_SCHEMA,
          thinkingConfig: { thinkingBudget: 0 },
          abortSignal: controller.signal,
        },
      })
      .finally(() => clearTimeout(timer));
  };
  try {
    const res = await run(activeModel).catch((e: unknown) => {
      const m = e instanceof Error ? e.message : String(e);
      if (activeModel === PARSE_MODEL_FALLBACK || !(m.includes('"code":404') || m.includes("no longer available"))) throw e;
      activeModel = PARSE_MODEL_FALLBACK;
      return run(activeModel);
    });
    const out = res.text?.trim();
    if (!out) return NextResponse.json({ error: "empty_model_response" }, { status: 502 });
    return NextResponse.json({ fields: coerceAlert(JSON.parse(out) as unknown) });
  } catch (e) {
    console.error("alert_read_failed", e instanceof Error ? e.message.slice(0, 60) : "unknown");
    return NextResponse.json({ error: "alert_failed" }, { status: 502 });
  }
}
