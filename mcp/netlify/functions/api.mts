// Modern Siwak — Egypt branch · read-only MCP server with OAuth 2.1 (PKCE + dynamic client registration)
// Login = the same accounts as the management system (Supabase Auth). Data is read with the
// signed-in user's own Supabase session, so the database's row-level security decides what they see.
// Nothing here writes to the database or to Shopify.
import type { Config, Context } from "@netlify/functions";

const SB_URL = "https://jhrivsfmeysqxagksqiv.supabase.co";
const SB_ANON =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Impocml2c2ZtZXlzcXhhZ2tzcWl2Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTUzMDU0MzYsImV4cCI6MjExMDg4MTQzNn0.9narfVW-LKZWuOF9lUvyjSe0CfAheghh04Oy6haqM1A";
const USER_DOMAIN = "modernsiwak.com";
const ALLOWED_ROLES = ["admin", "manager", "viewer"];
const ACCESS_TTL = 3600; // seconds
const CODE_TTL = 300;
const START = "2026-12-01";

// ───────────────────────── crypto helpers (stateless tokens) ─────────────────────────
const enc = new TextEncoder(), dec = new TextDecoder();
const b64u = (b: ArrayBuffer | Uint8Array) =>
  Buffer.from(b instanceof Uint8Array ? b : new Uint8Array(b)).toString("base64url");
const unb64u = (s: string) => new Uint8Array(Buffer.from(s, "base64url"));
let _key: CryptoKey | null = null;
async function key() {
  if (_key) return _key;
  const secret = Netlify.env.get("MCP_SECRET");
  if (!secret || secret.length < 32) throw new Error("MCP_SECRET is not configured");
  const raw = await crypto.subtle.digest("SHA-256", enc.encode(secret));
  _key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  return _key;
}
async function seal(kind: string, obj: unknown) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(kind) }, await key(), enc.encode(JSON.stringify(obj)));
  return kind + "." + b64u(iv) + "." + b64u(ct);
}
async function open<T = any>(kind: string, tok: string): Promise<T | null> {
  try {
    const [k, iv, ct] = String(tok || "").split(".");
    if (k !== kind || !iv || !ct) return null;
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64u(iv), additionalData: enc.encode(kind) }, await key(), unb64u(ct));
    return JSON.parse(dec.decode(pt));
  } catch { return null; }
}
const now = () => Math.floor(Date.now() / 1000);
async function sha256b64u(s: string) { return b64u(await crypto.subtle.digest("SHA-256", enc.encode(s))); }

// ───────────────────────── HTTP helpers ─────────────────────────
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, mcp-protocol-version, mcp-session-id",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id",
};
const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store", ...extra } });
const oauthErr = (error: string, desc: string, status = 400) => json({ error, error_description: desc }, status);
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
function base(req: Request) { const u = new URL(req.url); return `${u.protocol}//${u.host}`; }

// ───────────────────────── Supabase ─────────────────────────
async function sbToken(grant: "password" | "refresh_token", body: Record<string, string>) {
  const r = await fetch(`${SB_URL}/auth/v1/token?grant_type=${grant}`, {
    method: "POST", headers: { apikey: SB_ANON, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(j.error_description || j.msg || j.error || "auth failed");
  return j as { access_token: string; refresh_token: string; expires_in: number; user: { id: string; email: string } };
}
async function sbRole(accessToken: string): Promise<string | null> {
  const r = await fetch(`${SB_URL}/rest/v1/rpc/ms_role`, {
    method: "POST", headers: { apikey: SB_ANON, Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" }, body: "{}",
  });
  if (!r.ok) return null;
  const v = await r.json().catch(() => null);
  return typeof v === "string" ? v : null;
}
async function sbGet(path: string, accessToken: string) {
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, { headers: { apikey: SB_ANON, Authorization: `Bearer ${accessToken}`, Accept: "application/json" } });
  if (!r.ok) throw new Error(`database ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
}
/** All docs of a collection, optional PostgREST filters on data fields, paginated. */
async function docs(coll: string, at: string, filters: string[] = []): Promise<any[]> {
  const out: any[] = []; const N = 1000;
  for (let off = 0; off < 50000; off += N) {
    const q = [`collection=eq.${encodeURIComponent(coll)}`, "select=id,data", ...filters, "order=id", `limit=${N}`, `offset=${off}`].join("&");
    const rows: any[] = await sbGet(`ms_docs?${q}`, at);
    for (const r of rows) out.push({ ...(r.data || {}), id: r.data?.id || r.id });
    if (rows.length < N) break;
  }
  return out;
}
async function shopifyQuery(at: string, query: string, variables: Record<string, unknown> = {}) {
  if (/^\s*mutation\b/i.test(query)) throw new Error("read-only");
  const r = await fetch(`${SB_URL}/functions/v1/shopify`, {
    method: "POST", headers: { apikey: SB_ANON, Authorization: `Bearer ${at}`, "Content-Type": "application/json" },
    body: JSON.stringify({ tool: "graphql_query", query, variables }),
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || j.isError) throw new Error("Shopify: " + (j.message || j.content?.[0]?.text || r.status));
  return JSON.parse(j.content?.[0]?.text || "{}");
}

// ───────────────────────── business logic (mirrors the management system) ─────────────────────────
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const r2 = (n: number) => Math.round(n * 100) / 100;
const CAR: Record<string, string> = { fabrizio: "فابريزيو", power: "باور", fincart: "فين كارت", other: "غير محدد" };
const STATUS_AR: Record<string, string> = { new: "جديد", confirmed: "مؤكد", ready: "جاهز للشحن", shipped: "مع شركة الشحن", problem: "بها مشكلة", delivered: "اتسلّم", returned: "مرتجع", cancelled: "ملغي" };
const UNIT_LABEL: Record<string, string> = { std: "سواك عصري", mini: "ميني عصري", arak: "أراك طبيعي", musk: "مسك", sc: "مقص كبير", scm: "مقص صغير/ميني", box: "بوكس/هدية" };
const EXP_LABEL: Record<string, string> = {
  ads_meta: "إعلانات ميتا / سوشيال", ads_influencer: "مؤثرين وفيديوهات", packaging: "تغليف وفلايرات", printing: "طباعة ومطبوعات",
  shipping: "شحن ورسوم شركة الشحن", returns_fee: "رسوم مرتجعات", salaries: "مرتبات", software: "اشتراكات وبرامج", transport: "مواصلات",
  telecom: "خطوط واتصالات", stock: "مشتريات بضاعة", wallet: "تسويات أوردرات المحفظة", other: "أخرى",
  branch_fee: "سداد مستحقات الفرع", transfer_ksa: "تحويلات لفرع السعودية", owner: "سحب / تحويلات شخصية",
};
const BELOW_LINE = new Set(["branch_fee", "transfer_ksa", "owner"]);
const carOf = (o: any) => (o.dispatch && o.dispatch.carrier) ||
  (/فابريزيو|fabrizio/i.test((o.courier || "") + " " + (o.shopifyTags || "")) ? "fabrizio"
    : /باور|power/i.test(o.courier || "") ? "power"
    : /فين ?كارت|fincart/i.test((o.courier || "") + " " + (o.shopifyTags || "")) ? "fincart" : "other");
const revenue = (o: any) => Math.max(0, num(o.subtotal) - num(o.discount));
const depositAmt = (o: any) => num(o.deposit && typeof o.deposit === "object" ? o.deposit.amount : o.deposit);
const dueOf = (o: any) => (o.pay === "card" ? 0 : Math.max(0, r2(revenue(o) - depositAmt(o))));
const isPending = (o: any) => !!o.pendingDelivery && !["delivered", "returned", "cancelled"].includes(o.status);
function bucket(o: any) {
  if (o.status === "cancelled") return "cancelled";
  if (o.status === "returned") return "returned";
  if (o.status === "delivered") return o.collectedAt || dueOf(o) === 0 ? "collected" : "due";
  if (o.dispatch || o.status === "shipped") return "shipped";
  return "open";
}
function consumption(u: any = {}, returned = false) {
  const out: Record<string, number> = {
    holder_std: num(u.std), holder_mini: num(u.mini), arak_stick: num(u.arak) + num(u.std) + num(u.mini),
    musk: num(u.musk), sc: num(u.sc), scm: num(u.scm), box: num(u.box),
  };
  if (returned) for (const k of ["holder_std", "holder_mini", "musk", "sc", "scm", "box"]) out[k] = 0;
  return out;
}
const shipRef = (o: any) => o.tracking || o.dispatch?.fincartRef || o.dispatch?.powerRef || o.dispatch?.boulise || "";
function orderRow(o: any) {
  return {
    num: o.num, id: o.id, date: o.date, customer: o.customer, phone: o.phone, gov: o.gov,
    status: o.status, status_ar: STATUS_AR[o.status] || o.status, source: o.source,
    items: o.itemsText || "", total: num(o.total), products_value: revenue(o), shipping: num(o.shipping), discount: num(o.discount),
    deposit: depositAmt(o), cod: o.dispatch?.cod ?? null, carrier: CAR[carOf(o)], shipment_ref: shipRef(o),
    delivered_at: o.deliveredAt || null, returned_at: o.returnDate || null, collected_at: o.collectedAt || null,
  };
}
function inRange(d: string | undefined, from?: string, to?: string) {
  if (!d) return false; const x = d.slice(0, 10);
  return (!from || x >= from) && (!to || x <= to);
}
function monthsBetween(from: string, to: string) {
  const out: string[] = []; let [y, m] = from.slice(0, 7).split("-").map(Number); const [ty, tm] = to.slice(0, 7).split("-").map(Number);
  while (y < ty || (y === ty && m <= tm)) { out.push(`${y}-${String(m).padStart(2, "0")}`); m++; if (m > 12) { m = 1; y++; } if (out.length > 36) break; }
  return out;
}
const today = () => new Date(Date.now() + 2 * 3600e3).toISOString().slice(0, 10); // Cairo
function period(a: any) {
  const to = (a.to || today()).slice(0, 10);
  const from = (a.from || (a.month ? a.month + "-01" : to.slice(0, 7) + "-01")).slice(0, 10);
  const toEff = a.month && !a.to ? lastDay(a.month) : to;
  return { from, to: toEff };
}
function lastDay(month: string) { const [y, m] = month.split("-").map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); }

// ───────────────────────── tools ─────────────────────────
const PERIOD_PROPS = {
  from: { type: "string", description: "Start date YYYY-MM-DD (inclusive). Defaults to the first day of the current month." },
  to: { type: "string", description: "End date YYYY-MM-DD (inclusive). Defaults to today (Cairo)." },
  month: { type: "string", description: "Shortcut for a whole month, YYYY-MM. Ignored when from/to are given." },
};
type Tool = { name: string; title: string; description: string; inputSchema: any; run: (a: any, at: string) => Promise<any> };
const TOOLS: Tool[] = [
  {
    name: "list_orders", title: "الطلبات",
    description: "List orders of the Modern Siwak Egypt branch in a date range (by order date), with status, amounts, carrier and shipment reference. Filters: status (new, confirmed, ready, shipped, problem, delivered, returned, cancelled), carrier (power, fincart, fabrizio, other), search (name, phone or order number).",
    inputSchema: { type: "object", properties: { ...PERIOD_PROPS, status: { type: "string" }, carrier: { type: "string" }, search: { type: "string" }, limit: { type: "integer", default: 200, maximum: 1000 } } },
    run: async (a, at) => {
      const { from, to } = period(a);
      let os = (await docs("orders", at, [`data->>date=gte.${from}`, `data->>date=lte.${to}`]));
      if (a.status) os = os.filter((o) => o.status === a.status);
      if (a.carrier) os = os.filter((o) => carOf(o) === a.carrier);
      if (a.search) { const s = String(a.search).toLowerCase(); os = os.filter((o) => [o.num, o.customer, o.phone, o.id].some((v) => String(v || "").toLowerCase().includes(s))); }
      os.sort((x, y) => (y.date || "").localeCompare(x.date || "") || String(y.num).localeCompare(String(x.num)));
      const lim = Math.min(num(a.limit) || 200, 1000);
      return { period: { from, to }, count: os.length, returned_rows: Math.min(lim, os.length), total_value: r2(os.reduce((s, o) => s + num(o.total), 0)), orders: os.slice(0, lim).map(orderRow) };
    },
  },
  {
    name: "get_order", title: "تفاصيل طلب",
    description: "Full details of one order by order number (e.g. #2437 or 2437, WA-F148) or system id, including its change history from the audit log.",
    inputSchema: { type: "object", properties: { order: { type: "string" } }, required: ["order"] },
    run: async (a, at) => {
      const q = String(a.order || "").trim(); const n = /^\d+$/.test(q) ? "#" + q : q;
      let rows = await docs("orders", at, [`data->>num=eq.${encodeURIComponent(n)}`]);
      if (!rows.length) rows = (await sbGet(`ms_docs?collection=eq.orders&id=eq.${encodeURIComponent(q)}&select=id,data`, at)).map((r: any) => ({ ...r.data, id: r.id }));
      if (!rows.length) return { found: false, message: "No order with that number or id" };
      const o = rows[0];
      const hist = await docs("audit", at, [`data->>ref=eq.${encodeURIComponent(o.id)}`]).catch(() => []);
      return { found: true, summary: orderRow(o), order: o, history: hist.sort((x, y) => num(x.at) - num(y.at)) };
    },
  },
  {
    name: "shipping_report", title: "الشحن والتسليم والمرتجعات",
    description: "Shipping, delivery and returns for orders in a date range: counts and values per carrier and status, return rate, return fees, and the list of returned orders.",
    inputSchema: { type: "object", properties: { ...PERIOD_PROPS } },
    run: async (a, at) => {
      const { from, to } = period(a);
      const os = (await docs("orders", at, [`data->>date=gte.${from}`, `data->>date=lte.${to}`])).filter((o) => o.status !== "cancelled");
      const by: Record<string, any> = {};
      for (const o of os) {
        const c = CAR[carOf(o)]; const s = o.status; const b = (by[c] ||= { orders: 0, value: 0, by_status: {} as any });
        b.orders++; b.value = r2(b.value + num(o.total)); b.by_status[s] = (b.by_status[s] || 0) + 1;
      }
      const ret = os.filter((o) => o.status === "returned");
      const closed = os.filter((o) => ["delivered", "returned"].includes(o.status)).length;
      return {
        period: { from, to }, orders_excluding_cancelled: os.length, by_carrier: by,
        delivered: os.filter((o) => o.status === "delivered").length, returned: ret.length,
        return_rate_of_closed: closed ? r2(ret.length / closed) : 0, return_fees: r2(ret.reduce((s, o) => s + num(o.returnFee), 0)),
        still_with_courier: os.filter((o) => bucket(o) === "shipped").length,
        returned_orders: ret.map(orderRow),
      };
    },
  },
  {
    name: "courier_collections", title: "التحصيل وتسويات شركات الشحن",
    description: "Money with the couriers (Power, Fincart, Fabrizio): delivered but not yet settled (due), still out for delivery (with courier), and settlements received into the cash box in the period. Amounts are product value only (no shipping), after deposits, as the system books them.",
    inputSchema: { type: "object", properties: { ...PERIOD_PROPS } },
    run: async (a, at) => {
      const { from, to } = period(a);
      const os = await docs("orders", at, [`data->>date=gte.${START}`]);
      const agg = (b: string) => {
        const out: Record<string, any> = {};
        for (const o of os.filter((o) => bucket(o) === b)) { const c = CAR[carOf(o)]; const x = (out[c] ||= { orders: 0, amount: 0, list: [] as any[] }); x.orders++; x.amount = r2(x.amount + dueOf(o)); x.list.push({ num: o.num, amount: dueOf(o), delivered_at: o.deliveredAt || null, ref: shipRef(o) }); }
        return out;
      };
      const cash = (await docs("cash", at)).filter((c) => /تحصيل/.test(c.category || "") && inRange(c.date, from, to));
      return {
        due_delivered_not_settled: agg("due"), with_courier_not_delivered: agg("shipped"),
        settlements_received: { period: { from, to }, total: r2(cash.reduce((s, c) => s + num(c.amount), 0)), entries: cash.map((c) => ({ id: c.id, date: c.date, category: c.category, amount: num(c.amount), note: c.note || "" })) },
      };
    },
  },
  {
    name: "cash_box", title: "الصندوق",
    description: "Cash box ledger: all money in/out entries in a period with category and note, period totals, and the current running balance.",
    inputSchema: { type: "object", properties: { ...PERIOD_PROPS, category: { type: "string" } } },
    run: async (a, at) => {
      const { from, to } = period(a);
      const all = (await docs("cash", at)).sort((x, y) => (x.date || "").localeCompare(y.date || "") || (x.type === "opening" ? -1 : y.type === "opening" ? 1 : 0) || num(x.createdAt) - num(y.createdAt));
      let bal = 0; for (const r of all) { bal += r.type === "out" ? -num(r.amount) : num(r.amount); r._balance = r2(bal); }
      let rows = all.filter((r) => inRange(r.date, from, to)); if (a.category) rows = rows.filter((r) => r.category === a.category || r.cat === a.category);
      const tin = rows.filter((r) => r.type !== "out").reduce((s, r) => s + num(r.amount), 0), tout = rows.filter((r) => r.type === "out").reduce((s, r) => s + num(r.amount), 0);
      const byCat: Record<string, number> = {}; for (const r of rows) { const k = (r.type === "out" ? "out:" : "in:") + (r.category || r.cat || "—"); byCat[k] = r2((byCat[k] || 0) + num(r.amount)); }
      return { period: { from, to }, money_in: r2(tin), money_out: r2(tout), net: r2(tin - tout), current_balance: r2(bal), by_category: byCat, entries: rows.map((r) => ({ id: r.id, date: r.date, type: r.type, category: r.category || r.cat, amount: num(r.amount), note: r.note || "", balance_after: r._balance })) };
    },
  },
  {
    name: "expenses", title: "المصروفات",
    description: "Business expenses in a period by category (ads, packaging, shipping fees, salaries, etc.). Categories marked below_the_line (branch fees, transfers to KSA, owner withdrawals) are not operating expenses.",
    inputSchema: { type: "object", properties: { ...PERIOD_PROPS } },
    run: async (a, at) => {
      const { from, to } = period(a); const ms = monthsBetween(from, to);
      const ex = (await docs("expenses", at)).filter((e) => (e.date ? inRange(e.date, from, to) : ms.includes(e.month)));
      const by: Record<string, any> = {};
      for (const e of ex) { const k = e.cat || "other"; const b = (by[k] ||= { label: EXP_LABEL[k] || k, below_the_line: BELOW_LINE.has(k), total: 0, count: 0 }); b.total = r2(b.total + num(e.amount)); b.count++; }
      const opex = ex.filter((e) => !BELOW_LINE.has(e.cat)).reduce((s, e) => s + num(e.amount), 0);
      return { period: { from, to }, operating_expenses: r2(opex), below_the_line: r2(ex.reduce((s, e) => s + num(e.amount), 0) - opex), by_category: by, entries: ex.map((e) => ({ id: e.id, date: e.date || e.month, category: EXP_LABEL[e.cat] || e.cat, amount: num(e.amount), note: e.note || e.desc || "" })) };
    },
  },
  {
    name: "profit_and_loss", title: "الأرباح والخسائر",
    description: "Profit and loss per month, computed the same way as the management system's monthly report: gross product sales, returns, net sales, cost of goods (from unit costs in settings), operating expenses, sales commission, estimated profit, ad spend and ROAS. Orders still pending delivery are reported separately.",
    inputSchema: { type: "object", properties: { ...PERIOD_PROPS } },
    run: async (a, at) => {
      const { from, to } = period(a); const ms = monthsBetween(from, to);
      const [os, ex, cfg] = await Promise.all([
        docs("orders", at, [`data->>month=gte.${ms[0]}`, `data->>month=lte.${ms[ms.length - 1]}`]),
        docs("expenses", at),
        sbGet(`ms_docs?collection=eq.config&id=eq.settings&select=data`, at).then((r: any[]) => r[0]?.data || {}),
      ]);
      const pct = num(cfg.commissionPct) / 100, costs = cfg.unitCosts || {};
      const months = ms.map((m) => {
        const r: any = { month: m, orders: 0, cancelled: 0, delivered: 0, returned: 0, pending: 0, pending_value: 0, gross: 0, returns_value: 0, net: 0, shipping_charged: 0, cogs: 0, opex: 0, commission: 0, profit: 0, by_expense: {}, below_the_line: {}, by_source: {} };
        for (const o of os.filter((o) => o.month === m)) {
          if (o.status === "cancelled") { r.cancelled++; continue; }
          if (isPending(o)) { r.pending++; r.pending_value += num(o.remaining ?? o.total); continue; }
          r.orders++; const rev = revenue(o); r.gross += rev;
          if (o.status === "returned") { r.returned++; r.returns_value += rev; }
          else { r.shipping_charged += num(o.shipping); if (o.status === "delivered") r.delivered++; const s = o.source || "other"; const b = (r.by_source[s] ||= { orders: 0, revenue: 0 }); b.orders++; b.revenue += rev; }
          for (const [k, q] of Object.entries(consumption(o.units, o.status === "returned"))) r.cogs += q * num(costs[k]);
        }
        r.net = r.gross - r.returns_value;
        for (const e of ex.filter((e) => e.month === m)) { const k = e.cat || "other"; const v = num(e.amount); if (BELOW_LINE.has(k)) r.below_the_line[k] = (r.below_the_line[k] || 0) + v; else { r.by_expense[k] = (r.by_expense[k] || 0) + v; r.opex += v; } }
        r.commission = r.net * pct; r.profit = r.net - r.cogs - r.opex - r.commission;
        r.ads = (r.by_expense.ads_meta || 0) + (r.by_expense.ads_influencer || 0); r.roas = r.ads ? r2(r.net / r.ads) : null;
        r.return_rate = r.orders ? r2(r.returned / r.orders) : 0; r.aov = r.orders ? r2(r.gross / r.orders) : 0;
        for (const k of ["pending_value", "gross", "returns_value", "net", "shipping_charged", "cogs", "opex", "commission", "profit", "ads"]) r[k] = r2(r[k]);
        return r;
      });
      const sum = (k: string) => r2(months.reduce((s, r) => s + num(r[k]), 0));
      return { period: { from, to }, note: "Sales figures are product value (subtotal − discount) without shipping. COGS uses unitCosts from the system settings.", settings_used: { commissionPct: cfg.commissionPct ?? 0, unitCosts: costs }, totals: { gross: sum("gross"), returns_value: sum("returns_value"), net: sum("net"), cogs: sum("cogs"), opex: sum("opex"), commission: sum("commission"), profit: sum("profit") }, months };
    },
  },
  {
    name: "products_sold", title: "المنتجات والكميات المباعة",
    description: "Units sold per product line (modern siwak, mini, natural arak, musk, scissors, boxes) for orders in a period, excluding cancelled and returned orders, plus the product catalog and stock records.",
    inputSchema: { type: "object", properties: { ...PERIOD_PROPS } },
    run: async (a, at) => {
      const { from, to } = period(a);
      const os = (await docs("orders", at, [`data->>date=gte.${from}`, `data->>date=lte.${to}`])).filter((o) => !["cancelled", "returned"].includes(o.status));
      const units: Record<string, number> = {}; const delivered: Record<string, number> = {};
      for (const o of os) for (const [k, v] of Object.entries(o.units || {})) { const l = UNIT_LABEL[k] || k; units[l] = (units[l] || 0) + num(v); if (o.status === "delivered") delivered[l] = (delivered[l] || 0) + num(v); }
      const [products, stock] = await Promise.all([docs("products", at).catch(() => []), docs("stock", at).catch(() => [])]);
      return { period: { from, to }, orders_counted: os.length, units_sold: units, units_delivered: delivered, products, stock_records: stock };
    },
  },
  {
    name: "shopify_reconciliation", title: "مطابقة السيستم مع شوبيفاي",
    description: "Compares Shopify orders created in a period with the management system: orders missing from the system, and orders whose cancellation, fulfillment or total differs between the two.",
    inputSchema: { type: "object", properties: { ...PERIOD_PROPS } },
    run: async (a, at) => {
      const { from, to } = period(a);
      const shop: any[] = []; let after: string | null = null;
      for (let i = 0; i < 20; i++) {
        const d = await shopifyQuery(at, `query($q:String,$after:String){orders(first:100,after:$after,query:$q,sortKey:CREATED_AT){pageInfo{hasNextPage endCursor} nodes{id name createdAt cancelledAt displayFulfillmentStatus displayFinancialStatus totalPriceSet{shopMoney{amount}} tags}}}`, { q: `created_at:>=${from} created_at:<=${to}T23:59:59`, after });
        const c = d?.data?.orders; if (!c) break; shop.push(...c.nodes); if (!c.pageInfo.hasNextPage) break; after = c.pageInfo.endCursor;
      }
      const sys = await docs("orders", at, [`data->>origin=eq.shopify`]);
      const byId = new Map(sys.map((o) => [String(o.shopifyId || "").split("/").pop() || String(o.id).replace(/^sh-/, ""), o]));
      const missing: any[] = [], mismatch: any[] = [];
      for (const s of shop) {
        const nid = s.id.split("/").pop(); const o = byId.get(nid);
        if (!o) { missing.push({ name: s.name, created: s.createdAt, total: num(s.totalPriceSet?.shopMoney?.amount), cancelled: !!s.cancelledAt }); continue; }
        const issues: string[] = [];
        if (!!s.cancelledAt !== (o.status === "cancelled")) issues.push(`cancelled on Shopify=${!!s.cancelledAt}, system status=${o.status}`);
        const shipped = ["FULFILLED", "PARTIALLY_FULFILLED"].includes(s.displayFulfillmentStatus);
        const sysShipped = ["shipped", "delivered", "returned"].includes(o.status) || !!o.dispatch;
        if (!s.cancelledAt && shipped !== sysShipped) issues.push(`Shopify fulfillment=${s.displayFulfillmentStatus}, system status=${o.status}`);
        const st = num(s.totalPriceSet?.shopMoney?.amount); if (Math.abs(st - num(o.total)) > 1) issues.push(`total Shopify=${st} system=${num(o.total)}`);
        if (issues.length) mismatch.push({ name: s.name, system_status: o.status, shopify_financial: s.displayFinancialStatus, issues });
      }
      return { period: { from, to }, shopify_orders: shop.length, matched: shop.length - missing.length, missing_in_system: missing, differences: mismatch };
    },
  },
  {
    name: "audit_log", title: "سجل العمليات والتعديلات",
    description: "The system's operations log (confirmations, deposits, shipping, deliveries, returns, cancellations, edits, settlements) in a period, optionally for one order number or one action.",
    inputSchema: { type: "object", properties: { ...PERIOD_PROPS, order: { type: "string" }, action: { type: "string" }, limit: { type: "integer", default: 500 } } },
    run: async (a, at) => {
      const { from, to } = period(a);
      let rows = await docs("audit", at, [`data->>date=gte.${from}`, `data->>date=lte.${to}`]);
      if (a.order) { const n = /^\d+$/.test(a.order) ? "#" + a.order : a.order; rows = rows.filter((r) => r.num === n || r.ref === a.order); }
      if (a.action) rows = rows.filter((r) => r.action === a.action);
      rows.sort((x, y) => num(y.at) - num(x.at));
      return { period: { from, to }, count: rows.length, entries: rows.slice(0, Math.min(num(a.limit) || 500, 2000)).map((r) => ({ at: r.at ? new Date(num(r.at)).toISOString() : null, date: r.date, by: r.by, order: r.num, ref: r.ref, action: r.action, detail: r.detail })) };
    },
  },
];

// ───────────────────────── OAuth endpoints ─────────────────────────
function asMeta(b: string) {
  return {
    issuer: b, authorization_endpoint: `${b}/authorize`, token_endpoint: `${b}/token`, registration_endpoint: `${b}/register`,
    response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"], scopes_supported: ["read"],
  };
}
function prMeta(b: string) { return { resource: `${b}/mcp`, authorization_servers: [b], scopes_supported: ["read"], bearer_methods_supported: ["header"], resource_name: "Modern Siwak Egypt (read-only)" }; }

async function register(req: Request) {
  const body: any = await req.json().catch(() => ({}));
  const uris: string[] = Array.isArray(body.redirect_uris) ? body.redirect_uris.filter((u: any) => typeof u === "string") : [];
  if (!uris.length) return oauthErr("invalid_redirect_uri", "redirect_uris required");
  for (const u of uris) { try { const x = new URL(u); if (x.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(x.hostname)) throw 0; } catch { return oauthErr("invalid_redirect_uri", "redirect URIs must be https"); } }
  const name = String(body.client_name || "MCP client").slice(0, 80);
  const client_id = await seal("cid", { ru: uris, n: name, t: now() });
  return json({ client_id, client_name: name, redirect_uris: uris, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none", client_id_issued_at: now() }, 201);
}

function loginPage(p: Record<string, string>, clientName: string, error = "") {
  const hidden = Object.entries(p).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join("");
  return new Response(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>دخول — مودرن سواك</title>
<style>body{font-family:system-ui,Segoe UI,Tahoma;background:#f6f5f0;margin:0;display:grid;place-items:center;min-height:100vh}.c{background:#fff;padding:28px;border-radius:14px;box-shadow:0 2px 12px #0001;width:min(380px,92vw)}h1{font-size:19px;margin:0 0 6px}p{color:#555;font-size:14px;margin:0 0 16px}label{display:block;font-size:14px;margin:12px 0 4px}input[type=text],input[type=password]{width:100%;box-sizing:border-box;padding:10px;border:1px solid #ccc;border-radius:8px;font-size:15px}button{margin-top:18px;width:100%;padding:11px;border:0;border-radius:8px;background:#1f5130;color:#fff;font-size:15px;cursor:pointer}.e{color:#b00020;font-size:14px;margin-top:10px}</style></head>
<body><form class="c" method="post" action="/authorize"><h1>مودرن سواك — فرع مصر</h1><p>«${esc(clientName)}» عايز يقرا بيانات سيستم الإدارة (قراءة بس، من غير أي تعديل). ادخل بحساب السيستم.</p>
${hidden}<label>اسم الدخول</label><input type="text" name="username" autocomplete="username" required><label>كلمة السر</label><input type="password" name="password" autocomplete="current-password" required>
<button type="submit">دخول والسماح بالقراءة</button>${error ? `<div class="e">${esc(error)}</div>` : ""}</form></body></html>`,
    { status: error ? 401 : 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY", "Content-Security-Policy": "frame-ancestors 'none'" } });
}

const AUTH_KEYS = ["client_id", "redirect_uri", "state", "code_challenge", "code_challenge_method", "scope", "resource", "response_type"];
async function authorize(req: Request) {
  const src = req.method === "POST" ? Object.fromEntries((await req.formData()).entries()) as Record<string, string> : Object.fromEntries(new URL(req.url).searchParams.entries());
  const p: Record<string, string> = {}; for (const k of AUTH_KEYS) if (src[k] != null) p[k] = String(src[k]);
  const client = await open<{ ru: string[]; n: string }>("cid", p.client_id);
  if (!client) return new Response("Unknown client_id", { status: 400 });
  if (!p.redirect_uri || !client.ru.includes(p.redirect_uri)) return new Response("redirect_uri does not match the registered client", { status: 400 });
  const back = (params: Record<string, string>) => { const u = new URL(p.redirect_uri); for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v); if (p.state) u.searchParams.set("state", p.state); return Response.redirect(u.toString(), 302); };
  if (p.response_type !== "code") return back({ error: "unsupported_response_type" });
  if (!p.code_challenge || p.code_challenge_method !== "S256") return back({ error: "invalid_request", error_description: "PKCE S256 required" });
  if (req.method !== "POST") return loginPage(p, client.n);

  const user = String(src.username || "").trim().toLowerCase(); const pass = String(src.password || "");
  const email = user.includes("@") ? user : `${user}@${USER_DOMAIN}`;
  let sess;
  try { sess = await sbToken("password", { email, password: pass }); } catch { return loginPage(p, client.n, "اسم الدخول أو كلمة السر غلط"); }
  const role = await sbRole(sess.access_token);
  if (!role || !ALLOWED_ROLES.includes(role)) return loginPage(p, client.n, "الحساب ده مالوش صلاحية قراءة بيانات الإدارة");
  const code = await seal("code", { rt: sess.refresh_token, ch: p.code_challenge, cid: p.client_id, ru: p.redirect_uri, res: p.resource || "", exp: now() + CODE_TTL });
  return back({ code });
}

async function issue(b: string, sbRefresh: string, cid: string) {
  const s = await sbToken("refresh_token", { refresh_token: sbRefresh });
  const role = await sbRole(s.access_token);
  if (!role || !ALLOWED_ROLES.includes(role)) return oauthErr("access_denied", "account has no read access", 403);
  const access_token = await seal("at", { sat: s.access_token, aud: `${b}/mcp`, cid, exp: now() + Math.min(ACCESS_TTL, s.expires_in || ACCESS_TTL) - 30 });
  const refresh_token = await seal("rt", { srt: s.refresh_token, cid });
  return json({ access_token, token_type: "Bearer", expires_in: Math.min(ACCESS_TTL, s.expires_in || ACCESS_TTL) - 30, refresh_token, scope: "read" });
}
async function token(req: Request) {
  const ct = req.headers.get("content-type") || "";
  const f: Record<string, string> = ct.includes("json") ? await req.json().catch(() => ({})) : Object.fromEntries((await req.formData()).entries()) as any;
  const b = base(req);
  try {
    if (f.grant_type === "authorization_code") {
      const c = await open<any>("code", f.code);
      if (!c || c.exp < now()) return oauthErr("invalid_grant", "code expired or invalid");
      if (f.client_id && f.client_id !== c.cid) return oauthErr("invalid_grant", "client mismatch");
      if (f.redirect_uri && f.redirect_uri !== c.ru) return oauthErr("invalid_grant", "redirect_uri mismatch");
      if (!f.code_verifier || (await sha256b64u(f.code_verifier)) !== c.ch) return oauthErr("invalid_grant", "PKCE verification failed");
      return await issue(b, c.rt, c.cid);
    }
    if (f.grant_type === "refresh_token") {
      const r = await open<any>("rt", f.refresh_token);
      if (!r) return oauthErr("invalid_grant", "invalid refresh token");
      return await issue(b, r.srt, r.cid);
    }
    return oauthErr("unsupported_grant_type", "use authorization_code or refresh_token");
  } catch (e) { return oauthErr("invalid_grant", String((e as Error).message || e)); }
}

// ───────────────────────── MCP endpoint (Streamable HTTP, JSON responses) ─────────────────────────
const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
function unauthorized(b: string, desc = "authentication required") {
  return json({ error: "invalid_token", error_description: desc }, 401, {
    "WWW-Authenticate": `Bearer realm="modern-siwak", error="invalid_token", error_description="${desc}", resource_metadata="${b}/.well-known/oauth-protected-resource/mcp"`,
  });
}
async function mcp(req: Request) {
  const b = base(req);
  if (req.method === "GET") return json({ error: "use POST" }, 405, { Allow: "POST" });
  const tok = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  const at = await open<any>("at", tok);
  if (!at || at.exp < now() || at.aud !== `${b}/mcp`) return unauthorized(b, at ? "token expired" : "missing or invalid token");
  const sat = at.sat as string;

  const msg: any = await req.json().catch(() => null);
  if (!msg) return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  const batch = Array.isArray(msg) ? msg : [msg];
  const out: any[] = [];
  for (const m of batch) {
    if (m.id === undefined || m.id === null) continue; // notification
    const reply = (result: any) => out.push({ jsonrpc: "2.0", id: m.id, result });
    const fail = (code: number, message: string) => out.push({ jsonrpc: "2.0", id: m.id, error: { code, message } });
    try {
      switch (m.method) {
        case "initialize": {
          const v = PROTOCOLS.includes(m.params?.protocolVersion) ? m.params.protocolVersion : PROTOCOLS[1];
          reply({ protocolVersion: v, capabilities: { tools: { listChanged: false } }, serverInfo: { name: "modern-siwak-egypt", title: "Modern Siwak — Egypt branch (read-only)", version: "1.0.0" },
            instructions: "Read-only access to the Modern Siwak Egypt branch management system (orders, shipping, courier settlements, cash box, expenses, P&L, products, Shopify reconciliation, audit log). Amounts are EGP. Dates are YYYY-MM-DD in Cairo time. Sales figures are product value without shipping unless stated." });
          break;
        }
        case "ping": reply({}); break;
        case "tools/list":
          reply({ tools: TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } })) });
          break;
        case "tools/call": {
          const t = TOOLS.find((x) => x.name === m.params?.name);
          if (!t) { fail(-32602, "Unknown tool"); break; }
          try {
            const data = await t.run(m.params?.arguments || {}, sat);
            reply({ content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data, isError: false });
          } catch (e) {
            const s = String((e as Error).message || e);
            if (/database 401|JWT/i.test(s)) return unauthorized(b, "session expired");
            reply({ content: [{ type: "text", text: "Error: " + s }], isError: true });
          }
          break;
        }
        default: fail(-32601, "Method not found");
      }
    } catch (e) { fail(-32603, String((e as Error).message || e)); }
  }
  if (!out.length) return new Response(null, { status: 202, headers: CORS });
  return json(Array.isArray(msg) ? out : out[0]);
}

// ───────────────────────── router ─────────────────────────
export default async (req: Request, _ctx: Context) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const path = new URL(req.url).pathname.replace(/\/+$/, "") || "/";
  const b = base(req);
  try {
    if (path.startsWith("/.well-known/oauth-protected-resource")) return json(prMeta(b));
    if (path.startsWith("/.well-known/oauth-authorization-server") || path.startsWith("/.well-known/openid-configuration")) return json(asMeta(b));
    if (path === "/register" && req.method === "POST") return await register(req);
    if (path === "/authorize") return await authorize(req);
    if (path === "/token" && req.method === "POST") return await token(req);
    if (path === "/mcp") return await mcp(req);
    return json({ error: "not_found" }, 404);
  } catch (e) {
    console.error(e);
    return json({ error: "server_error", error_description: String((e as Error).message || e) }, 500);
  }
};

export const config: Config = {
  path: ["/mcp", "/authorize", "/token", "/register", "/.well-known/*"],
};
