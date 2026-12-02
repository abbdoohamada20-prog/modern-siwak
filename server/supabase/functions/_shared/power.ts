// Power Express: دخول + قائمة المحافظات والمدن + إنشاء شحنة + سحب الحالات
// Secrets: POWER_EMAIL + POWER_PASSWORD (أو POWER_TOKEN)
// اختياري: POWER_MERCHANT_ID / POWER_PICKUP_ID (القيم الافتراضية من حساب مودرن سواك)
const BASE = Deno.env.get("POWER_BASE") || "https://power-xpress.com";
const MERCHANT = Deno.env.get("POWER_MERCHANT_ID") || "b678d3e5-92d8-0275-9e4b-205d17b271bb";
const PICKUP = Deno.env.get("POWER_PICKUP_ID") || "ADR-A00-0038";

let tok: { t: string; exp: number } | null = null;
export async function powerLogin(force = false): Promise<string> {
  if (!force && tok && tok.exp > Date.now()) return tok.t;
  const email = Deno.env.get("POWER_EMAIL"), password = Deno.env.get("POWER_PASSWORD");
  if (email && password) {
    for (const body of [{ email, password }, { identifier: email, password }, { username: email, password }, { phone: email, password }]) {
      const r = await fetch(`${BASE}/api/v1/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) });
      if (!r.ok) continue;
      const j = await r.json().catch(() => ({}));
      const d = j.data || j;
      const t = d.access_token || d.accessToken || d.token || d?.tokens?.access_token || d?.tokens?.accessToken;
      if (t) { tok = { t, exp: Date.now() + 50 * 60e3 }; return t; }
      const m = (r.headers.get("set-cookie") || "").match(/power-express-access-token=([^;]+)/);
      if (m) { tok = { t: decodeURIComponent(m[1]), exp: Date.now() + 50 * 60e3 }; return tok.t; }
    }
  }
  const fixed = Deno.env.get("POWER_TOKEN");
  if (fixed) return fixed;
  throw new Error("مش قادر أسجّل دخول باور — راجع POWER_EMAIL / POWER_PASSWORD");
}

export async function powerApi(path: string, init: RequestInit = {}, retry = true): Promise<any> {
  const r = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { Authorization: "Bearer " + (await powerLogin()), Accept: "application/json", "Content-Type": "application/json", ...(init.headers || {}) },
  });
  if (r.status === 401 && retry) { tok = null; await powerLogin(true); return powerApi(path, init, false); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Power ${r.status}: ${j?.message || ""}`);
  return j;
}

// ---------- المحافظات والمدن (من ملفات موقع باور نفسه) ----------
type Geo = { en: string; ar: string; subs: { en: string; ar: string }[] }[];
let geo: Geo | null = null;
export async function powerGeo(): Promise<Geo> {
  if (geo) return geo;
  const html = await (await fetch(`${BASE}/merchant/create`)).text();
  for (const m of html.matchAll(/src="([^"]+\.js)"/g)) {
    const js = await (await fetch(new URL(m[1], BASE))).text();
    const a = js.match(/assets\/addresses-[\w-]+\.js/);
    if (!a) continue;
    const t = await (await fetch(`${BASE}/${a[0]}`)).text();
    const i = t.indexOf("JSON.parse('") + 12, j = t.indexOf("')", i);
    const raw = JSON.parse(t.slice(i, j).replace(/\\'/g, "'"));
    geo = raw.map((g: any) => ({ en: g.name_en, ar: g.name_ar, subs: g.subregions.map((s: any) => ({ en: s.name_en, ar: s.name_ar })) }));
    return geo!;
  }
  throw new Error("مش لاقي قائمة المدن على باور");
}

const norm = (s: string) => String(s || "").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/[ً-ْ]/g, "").replace(/\s+/g, " ").trim();
const GOV_ALIAS: Record<string, string> = { "الاسكندريه": "الإسكندرية", "اسكندريه": "الإسكندرية", "6 اكتوبر": "الجيزة", "بورسعيد": "بورسعيد", "دمياط": "دمياط" };

/** يختار كود المحافظة والمدينة من المحافظة والعنوان */
export async function pickPlace(gov: string, address: string) {
  const G = await powerGeo();
  const ng = norm(GOV_ALIAS[norm(gov)] || gov);
  const g = G.find((x) => norm(x.ar) === ng) || G.find((x) => ng && (norm(x.ar).includes(ng) || ng.includes(norm(x.ar))));
  if (!g) return null;
  const na = norm(address);
  let best = null as null | { en: string; ar: string };
  for (const s of g.subs) { const n = norm(s.ar); if (n.length >= 3 && na.includes(n) && (!best || n.length > norm(best.ar).length)) best = s; }
  const fallback = g.subs.find((s) => norm(s.ar) === norm(g.ar)) || g.subs.find((s) => norm(s.ar).includes("مدينه " + norm(g.ar))) || g.subs[0];
  const city = best || fallback;
  return { governorate: g.en.toUpperCase().replace(/-/g, "_"), city: city.en, cityAr: city.ar, govAr: g.ar, guessed: !best };
}

export async function powerCreate(p: { name: string; phone: string; gov: string; address: string; items: string; cod: number; notes: string }) {
  const place = await pickPlace(p.gov, p.address);
  if (!place) throw new Error("المحافظة مش معروفة لباور: " + p.gov);
  const body = {
    merchantId: MERCHANT, pickupAddressId: PICKUP,
    deliveryAddress: { name: p.name, phone: p.phone, phone2: "", country: "EG", governorate: place.governorate, city: place.city, street: p.address },
    saveDeliveryAddress: false, deliveryAddressLabel: "",
    pieces: 1, weightKg: 1, codAmount: Math.max(0, Math.round(p.cod)), allowToOpenPackage: false,
    payoutMethod: "BANK_TRANSFER", currency: "EGP", notes: p.notes,
    items: [{ name: p.items || "سواك", sku: "", quantity: 0, declaredValue: 0 }],
  };
  const j = await powerApi("/api/v1/client/shipments", { method: "POST", body: JSON.stringify(body) });
  const d = j.data || {};
  return { ref: d.reference_code || "", shp: d.shipment_id || "", id: d.id || "", place };
}

export const POWER_AR: Record<string, string> = {
  DELIVERED: "تم التسليم", PARTIALLY_DELIVERED: "تم التسليم جزئي",
  RETURNED: "مرتجع", RETURNED_TO_SHIPPER: "مرتجع", RETURN_TO_SHIPPER: "مرتجع", RETURNING: "جاري الإرجاع مرتجع",
  CANCELLED: "ملغي", CANCELED: "ملغي",
  READY_FOR_CARRIER: "جاهز للشحن", PENDING: "جاهز للشحن", CREATED: "جاهز للشحن", NEW: "جاهز للشحن", DRAFT: "جاهز للشحن",
  OUT_FOR_DELIVERY: "خرج للتوصيل", IN_TRANSIT: "قيد الشحن", PICKED_UP: "تم الاستلام من التاجر", SHIPPED: "قيد الشحن",
  EXCEPTION: "مشكلة", FAILED_DELIVERY: "مشكلة - فشل التسليم", ON_HOLD: "مؤجل", POSTPONED: "مؤجل",
};

const FINAL = /DELIVERED|RETURN|CANCEL/;
/** كل الشحنات من تاريخ معيّن، بحالاتها بالعربي وأرقام J&T */
export async function powerShipments(since?: string | number, refs: string[] = []) {
  // سحب كل الشحنات من تاريخ معيّن (افتراضي: أول الشهر اللي فات)
  const from = since ? new Date(since) : new Date(Date.now() - 45 * 864e5);
  const wanted = new Set((refs as string[]).map((x) => String(x).toUpperCase()));
  const items: any[] = [];
  for (let page = 1; page <= 40; page++) {
    const j = await powerApi(`/api/v1/client/shipments?page=${page}&limit=100`);
    const list = j?.data?.items || [];
    items.push(...list);
    const oldest = list.length ? new Date(list[list.length - 1].created_at) : null;
    if (list.length < 100 || (oldest && oldest < from)) break;
  }

  const ships = [];
  let details = 0;
  for (const s of items) {
    if (s.created_at && new Date(s.created_at) < from) continue;
    let tracking = s?.carrier_shipments?.carrier_tracking_no || s?.carrier_shipments?.[0]?.carrier_tracking_no || "";
    // رقم J&T محتاج طلب تفاصيل — بنجيبه للشحنات اللي لسه ماشية أو المطلوبة بالاسم (حد أقصى 60 في المرة)
    const ref = String(s.reference_code || "").toUpperCase();
    if (!tracking && details < 60 && (!FINAL.test(s.status) || wanted.has(ref))) {
      try { const d = await powerApi(`/api/v1/client/shipments/${s.id}`); tracking = d?.data?.carrier_shipments?.carrier_tracking_no || d?.data?.carrier_shipments?.[0]?.carrier_tracking_no || ""; } catch { /* skip */ }
      details++;
    }
    ships.push({
      ref, shp: s.shipment_id || "",
      phone: String(s.delivery_contact_phone || "").replace(/\D/g, "").replace(/^20/, "0"),
      name: s.delivery_contact_name || "", cod: Number(s.cod_amount || 0), notes: s.notes || "",
      statusCode: s.status, statusRaw: POWER_AR[s.status] || s.status, abnormal: /EXCEPTION|FAILED|HOLD/.test(s.status) ? s.status : "",
      tracking, created: s.created_at, updated: s.updated_at,
    });
  }
  return ships;
}
