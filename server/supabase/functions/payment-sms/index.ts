// استقبال رسايل SMS من موبايل المحفظة (تطبيق SMS Forwarder)
// الرابط:  https://<project>.supabase.co/functions/v1/payment-sms?k=<AGENT_SMS_KEY>
// Secret: AGENT_SMS_KEY = كلمة سر طويلة إنت بتختارها وبتحطها في التطبيق
// ديبلوي بـ --no-verify-jwt
import { cors, json } from "../_shared/auth.ts";
import { ingestSms } from "../_shared/agent.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const url = new URL(req.url);
  const key = url.searchParams.get("k") || req.headers.get("x-agent-key") || "";
  if (!Deno.env.get("AGENT_SMS_KEY") || key !== Deno.env.get("AGENT_SMS_KEY")) return json({ error: "unauthorized" }, 401);
  const ct = req.headers.get("content-type") || "";
  let text = "", sender = "";
  if (ct.includes("json")) {
    const b = await req.json().catch(() => ({}));
    text = b.text || b.message || b.msg || b.body || b.content || "";
    sender = b.from || b.sender || b.phone || b.address || "";
  } else if (ct.includes("form")) {
    const f = await req.formData();
    text = String(f.get("text") || f.get("message") || f.get("msg") || f.get("content") || "");
    sender = String(f.get("from") || f.get("sender") || "");
  } else text = await req.text();
  text = String(text).trim();
  if (!text) return json({ error: "no text" }, 400);
  try { return json(await ingestSms(text, sender)); }
  catch (e) { console.error(e); return json({ error: String((e as Error).message) }, 500); }
});
