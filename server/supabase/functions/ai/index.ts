// المساعد الذكي + ترجمة العناوين — بيكلم Anthropic API من السيرفر
// Secret: ANTHROPIC_API_KEY
import { handler, json, requireUser } from "../_shared/auth.ts";

const MODELS: Record<string, string> = {
  quick: Deno.env.get("AI_MODEL_QUICK") || "claude-haiku-5-5",
  default: Deno.env.get("AI_MODEL") || "claude-sonnet-5-5",
};

Deno.serve(handler(async (req) => {
  await requireUser(req, ["admin", "manager"]);
  const { messages, tools, system, tier, max_tokens } = await req.json();
  if (!Array.isArray(messages) || !messages.length) return json({ code: "invalid_argument", message: "messages مطلوبة" }, 400);

  const body: Record<string, unknown> = {
    model: MODELS[tier] || MODELS.default,
    max_tokens: Math.min(Number(max_tokens) || 2048, 8000),
    messages,
  };
  if (system) body.system = system;
  if (Array.isArray(tools) && tools.length) body.tools = tools;

  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": Deno.env.get("ANTHROPIC_API_KEY")!,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify(body),
  });
  const j = await r.json();
  if (!r.ok) return json({ code: "ai_error", message: j?.error?.message || "خطأ من الذكاء الاصطناعي" }, 502);
  return json(j);
}));
