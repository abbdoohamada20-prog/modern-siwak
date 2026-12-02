// ويب هوك شوبيفاي: أي أوردر يتعمل أو يتعدل أو يتلغي → السيستم المفتوح يسحبه فوراً
// Secret: SHOPIFY_WEBHOOK_SECRET  (من Settings → Notifications → Webhooks، أو client secret بتاع التطبيق)
// اعمل الديبلوي بـ: supabase functions deploy shopify-webhook --no-verify-jwt
import { admin } from "../_shared/auth.ts";
import { tick } from "../_shared/agent.ts";
declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void };

async function validHmac(raw: Uint8Array<ArrayBuffer>, header: string | null) {
  const secret = Deno.env.get("SHOPIFY_WEBHOOK_SECRET");
  if (!secret || !header) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, raw));
  const b64 = btoa(String.fromCharCode(...sig));
  return b64 === header;
}

Deno.serve(async (req) => {
  const raw = new Uint8Array(await req.arrayBuffer());
  if (!(await validHmac(raw, req.headers.get("x-shopify-hmac-sha256")))) return new Response("bad hmac", { status: 401 });
  const topic = req.headers.get("x-shopify-topic") || "";
  let o: any = {};
  try { o = JSON.parse(new TextDecoder().decode(raw)); } catch { /* ignore */ }
  const id = String(o.admin_graphql_api_id || o.id || crypto.randomUUID()).split("/").pop()!;
  await admin().from("ms_docs").upsert({
    collection: "shopify_inbox", id,
    data: { topic, name: o.name || "", at: Date.now(), updatedAt: o.updated_at || null },
  });
  // الـ Agent يسحب التعديل ويتصرف فوراً (من غير ما يأخر رد شوبيفاي)
  const job = tick().catch((e) => console.error("tick", e));
  try { EdgeRuntime.waitUntil(job); } catch { /* local */ }
  return new Response("ok");
});
