// صفحة الدفع العامة (للعميل): بيانات التحويل + بلاغ "حوّلت" + رفع السكرين
// ديبلوي بـ --no-verify-jwt
import { admin, cors, json } from "../_shared/auth.ts";
import { orderInfo, claim } from "../_shared/agent.ts";

const hits = new Map<string, number[]>();
function limited(ip: string) { const now = Date.now(); const a = (hits.get(ip) || []).filter((t) => now - t < 10 * 60e3); a.push(now); hits.set(ip, a); return a.length > 20; }

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const ip = req.headers.get("x-forwarded-for") || "x";
  if (limited(ip)) return json({ ok: false, msg: "محاولات كتير — جرب بعد شوية" }, 429);
  const b = await req.json().catch(() => ({}));
  try {
    if (b.action === "info") return json(await orderInfo(b.num, b.phone));
    if (b.action === "claim") {
      let shotId = "", shotB64 = "", shotType = "";
      if (typeof b.shot === "string" && b.shot.startsWith("data:image/")) {
        const [meta, data] = b.shot.split(",");
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        if (bytes.length > 4 * 1024 * 1024) return json({ ok: false, msg: "الصورة كبيرة — ابعت صورة أصغر" });
        const ext = (meta.match(/image\/(\w+)/) || [])[1] || "jpg";
        shotB64 = data; shotType = "image/" + (ext === "jpg" ? "jpeg" : ext);
        shotId = `claims/${new Date().toISOString().slice(0, 7)}/${Date.now()}-${String(b.num).replace(/\D/g, "")}.${ext}`;
        const { error } = await admin().storage.from("ms-assets").upload(shotId, bytes, { contentType: "image/" + ext });
        if (error) shotId = "";
      }
      return json(await claim({ num: b.num, phone: b.phone, method: b.method, from: b.from, amount: b.amount, shotId, shotB64, shotType }));
    }
    return json({ ok: false }, 400);
  } catch (e) { console.error(e); return json({ ok: false, msg: "حصل خطأ — جرب تاني" }, 500); }
});
