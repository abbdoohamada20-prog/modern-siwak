// اتصال شوبيفاي المشترك (التوكن على السيرفر بس)
const SHOP = Deno.env.get("SHOPIFY_SHOP") || "modern-siwak";
const VER = Deno.env.get("SHOPIFY_API_VERSION") || "2025-10";

let cached: { token: string; exp: number } | null = null;
export async function shopToken(): Promise<string> {
  const fixed = Deno.env.get("SHOPIFY_ADMIN_TOKEN");
  if (fixed) return fixed;
  if (cached && cached.exp > Date.now() + 60_000) return cached.token;
  const r = await fetch(`https://${SHOP}.myshopify.com/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: Deno.env.get("SHOPIFY_CLIENT_ID")!,
      client_secret: Deno.env.get("SHOPIFY_CLIENT_SECRET")!,
    }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error("فشل الحصول على توكن شوبيفاي: " + JSON.stringify(j).slice(0, 200));
  cached = { token: j.access_token, exp: Date.now() + (j.expires_in || 86399) * 1000 };
  return cached.token;
}

export async function shopRaw(query: string, variables: Record<string, unknown> = {}): Promise<{ ok: boolean; status: number; text: string }> {
  const r = await fetch(`https://${SHOP}.myshopify.com/admin/api/${VER}/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": await shopToken() },
    body: JSON.stringify({ query, variables }),
  });
  return { ok: r.ok, status: r.status, text: await r.text() };
}

/** يرجّع data أو يرمي خطأ (بما فيها userErrors) */
export async function gql(query: string, variables: Record<string, unknown> = {}): Promise<any> {
  const r = await shopRaw(query, variables);
  if (!r.ok) throw new Error(`Shopify ${r.status}: ${r.text.slice(0, 300)}`);
  const j = JSON.parse(r.text);
  if (j.errors) throw new Error("Shopify: " + JSON.stringify(j.errors).slice(0, 300));
  for (const v of Object.values(j.data || {})) {
    const ue = (v as any)?.userErrors || (v as any)?.orderCancelUserErrors;
    if (ue && ue.length) throw new Error("Shopify: " + ue.map((e: any) => e.message).join(" · "));
  }
  return j.data;
}
