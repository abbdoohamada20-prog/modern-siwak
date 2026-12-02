// بروكسي آمن لـ Shopify Admin GraphQL — التوكن بيفضل على السيرفر بس
// Secrets المطلوبة:
//   SHOPIFY_SHOP            = modern-siwak            (من modern-siwak.myshopify.com)
//   واحد من الاتنين:
//   SHOPIFY_ADMIN_TOKEN     = shpat_...               (تطبيق مخصص قديم من الأدمن)
//   SHOPIFY_CLIENT_ID + SHOPIFY_CLIENT_SECRET          (تطبيق من Dev Dashboard — التوكن بيتجدد لوحده)
//   SHOPIFY_API_VERSION     = 2025-10  (اختياري)
import { handler, json, requireUser } from "../_shared/auth.ts";
import { shopRaw } from "../_shared/shopify.ts";

// العمليات المسموح بيها بس (نفس اللي السيستم بيستخدمه)
const ALLOWED_MUTATIONS = new Set([
  "orderUpdate", "tagsAdd", "orderMarkAsPaid", "orderCancel",
  "fulfillmentCreate", "fulfillmentTrackingInfoUpdate", "fulfillmentEventCreate",
]);
const COURIER_MUTATIONS = new Set(["tagsAdd", "orderUpdate"]);

function mutationNames(q: string): string[] {
  // أول حقل بعد { في كل mutation
  const out: string[] = [];
  const re = /mutation[^{]*\{\s*([A-Za-z_]\w*)/g;
  let m; while ((m = re.exec(q))) out.push(m[1]);
  return out;
}

Deno.serve(handler(async (req) => {
  const me = await requireUser(req, ["admin", "manager", "viewer", "courier"]);
  const { tool, query, variables } = await req.json();
  if (typeof query !== "string") return json({ code: "invalid_argument", message: "query مطلوب" }, 400);

  const isMut = /^\s*mutation\b/.test(query) || tool === "graphql_mutation";
  if (isMut) {
    if (me.role === "viewer") return json({ code: "permission_denied", message: "عرض فقط" }, 403);
    const names = mutationNames(query);
    const allow = me.role === "courier" ? COURIER_MUTATIONS : ALLOWED_MUTATIONS;
    if (!names.length || names.some((n) => !allow.has(n)))
      return json({ code: "permission_denied", message: "عملية شوبيفاي مش مسموحة: " + names.join(",") }, 403);
  } else if (me.role === "courier") {
    return json({ code: "permission_denied", message: "المندوب ما يقراش من شوبيفاي مباشرة" }, 403);
  }

  const r = await shopRaw(query, variables || {});
  const text = r.text;
  if (!r.ok) return json({ isError: true, content: [{ type: "text", text: `Shopify ${r.status}: ${text.slice(0, 500)}` }] }, 200);
  // نفس شكل رد موصل Claude عشان الكود الحالي يشتغل زي ما هو
  return json({ content: [{ type: "text", text }] });
}));
