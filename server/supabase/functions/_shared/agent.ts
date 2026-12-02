// =====================================================================
// الـ Agent: عربون ← تأكيد ← شوبيفاي ← شحن — بنفس منطق السيستم بالظبط
// =====================================================================
import { admin } from "./auth.ts";
import { gql } from "./shopify.ts";
import { powerCreate, powerShipments } from "./power.ts";
// @ts-ignore: ملف JS متولّد
import * as C from "./core.js";

type Doc = Record<string, any>;
// deno-lint-ignore no-explicit-any
let sb: any = null;
const db = () => (sb ||= admin());
/** للاختبار بس */
export function __setDb(x: unknown) { sb = x; }
const AGENT = "Agent";

// ---------------- قاعدة البيانات ----------------
async function getDoc(coll: string, id: string): Promise<Doc | null> {
  const { data } = await db().from("ms_docs").select("data").eq("collection", coll).eq("id", id).maybeSingle();
  return data ? { ...data.data, id } : null;
}
async function setDoc(coll: string, id: string, data: Doc) {
  const { id: _x, ...d } = data;
  const { error } = await db().from("ms_docs").upsert({ collection: coll, id, data: d });
  if (error) throw new Error(error.message);
}
async function patch(coll: string, id: string, p: Doc) {
  const { error } = await db().rpc("ms_patch", { p_collection: coll, p_id: id, p_patch: p });
  if (error) throw new Error(error.message);
}
async function list(coll: string, months?: string[]): Promise<Doc[]> {
  const out: Doc[] = [];
  for (let f = 0; ; f += 1000) {
    let q = db().from("ms_docs").select("id,data").eq("collection", coll).order("id").range(f, f + 999);
    if (months) q = q.in("month", months);
    const { data, error } = await q; if (error) throw new Error(error.message);
    out.push(...data.map((r: any) => ({ ...r.data, id: r.id }))); if (data.length < 1000) break;
  }
  return out;
}
const today = () => C.cairoDate(new Date().toISOString());
const months = () => { const t = today().slice(0, 7); const [y, m] = t.split("-").map(Number); const p = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`; return [p, t]; };

async function audit(num: string, action: string, detail: string, ref = "") {
  await setDoc("audit", "a" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), { at: Date.now(), date: today(), by: AGENT, ref, num, action, detail: detail.slice(0, 300) }).catch(() => {});
}
/** مهمة محتاجة قرار منك — مرة واحدة لكل (نوع × أوردر) */
async function task(type: string, o: Doc | null, reason: string, extra: Doc = {}) {
  const id = `${type}-${o ? o.id : extra.payId || Date.now()}`;
  const ex = await getDoc("agent_tasks", id);
  if (ex && ex.status === "open") return;
  if (ex && ex.status === "done" && !extra.reopen) return;
  await setDoc("agent_tasks", id, { type, orderId: o?.id || null, num: o?.num || "", customer: o?.customer || "", reason, status: "open", at: Date.now(), date: today(), ...extra });
}

// ---------------- الإعدادات ----------------
export async function agentConfig(): Promise<Doc> {
  let c = await getDoc("config", "agent");
  if (!c) {
    c = { enabled: true, since: Date.now(), depositAmount: 100, cgWaitMin: 60, govWaitHours: 24, wallet: "01002266236", instapay: "", shipFabrizio: true, shipPower: true };
    await setDoc("config", "agent", c);
  }
  return c;
}
async function loadCore() {
  const st = await getDoc("config", "settings");
  C.S.settings = { ...C.DEFAULT_SETTINGS, ...(st || {}) };
  C.S.products = (await list("products")).sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
}

// ---------------- شوبيفاي ← السيستم ----------------
export async function syncShopify(): Promise<number> {
  await loadCore();
  const sync = (await getDoc("config", "sync")) || {};
  const START = "2026-11-30T22:00:00Z"; // ١ ديسمبر بتوقيت القاهرة — اللي قبله مش بيدخل
  const since = sync.cursorUpdatedAt;
  const q = since ? `updated_at:>'${since}' created_at:>='${START}'` : `created_at:>='${START}'`;
  let after: string | null = null, maxUpd = since || "", n = 0, pages = 0;
  do {
    const d = await gql(C.ORDER_Q, { first: 100, after, q });
    const o = d.orders;
    for (const node of o.nodes) {
      if (node.updatedAt > maxUpd) maxUpd = node.updatedAt;
      if (node.createdAt && node.createdAt < START) continue;
      const id = "sh-" + String(node.id).split("/").pop();
      const ex = await getDoc("orders", id);
      const doc = C.mapShopifyOrder(node, ex);
      if (ex && ex.shopifyUpdatedAt === doc.shopifyUpdatedAt && ex.status === doc.status) continue;
      if (ex) { const { id: _i, ...rest } = ex; await setDoc("orders", id, { ...rest, ...doc }); } else await setDoc("orders", id, doc);
      n++;
    }
    after = o.pageInfo.hasNextPage ? o.pageInfo.endCursor : null; pages++;
  } while (after && pages < 30);
  await setDoc("config", "sync", { ...sync, lastSyncAt: Date.now(), cursorUpdatedAt: maxUpd || since || null, lastCount: n, by: AGENT });
  return n;
}

// ---------------- السيستم ← شوبيفاي ----------------
async function shopNote(o: Doc, line: string, tags: string[]) {
  if (!o.shopifyId) return;
  try {
    if (tags.length) await gql(`mutation($id:ID!,$tags:[String!]!){tagsAdd(id:$id,tags:$tags){userErrors{field message}}}`, { id: o.shopifyId, tags });
    const note = [o.shopNote || "", `[${today()}] ${line}`].filter(Boolean).join("\n").slice(-4000);
    await gql(`mutation($input:OrderInput!){orderUpdate(input:$input){userErrors{field message}}}`, { input: { id: o.shopifyId, note } });
    await patch("orders", o.id, { shopNote: note });
    o.shopNote = note;
  } catch (e) { await patch("orders", o.id, { shopPushErr: String((e as Error).message).slice(0, 200) }).catch(() => {}); }
}
async function shopFulfill(o: Doc, number: string, company: string) {
  if (!o.shopifyId) return;
  try {
    const q = await gql(`query($id:ID!){order(id:$id){fulfillmentOrders(first:10){nodes{id status}}}}`, { id: o.shopifyId });
    const fos = (q?.order?.fulfillmentOrders?.nodes || []).filter((f: any) => ["OPEN", "IN_PROGRESS", "SCHEDULED"].includes(f.status));
    if (!fos.length) return;
    const r = await gql(`mutation($f:FulfillmentInput!){fulfillmentCreate(fulfillment:$f){fulfillment{id} userErrors{field message}}}`,
      { f: { lineItemsByFulfillmentOrder: fos.map((f: any) => ({ fulfillmentOrderId: f.id })), notifyCustomer: false, trackingInfo: { number, company } } });
    const fid = r?.fulfillmentCreate?.fulfillment?.id;
    if (fid) await patch("orders", o.id, { shopFulfillmentId: fid });
  } catch (e) { await patch("orders", o.id, { shopPushErr: "تم الشحن: " + String((e as Error).message).slice(0, 180) }).catch(() => {}); }
}

// ---------------- قراءة رسايل المحفظة والبنك ----------------
const enDigits = (s: string) => String(s || "").replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
export function parseSms(raw: string): Doc | null {
  const t = enDigits(raw).replace(/\s+/g, " ").trim();
  // فودافون كاش (استلام)
  let m = t.match(/تم استلام مبلغ\s*([\d,.]+)\s*جنيه\s*من رقم\s*(01\d{9})(?:\s*المسجل بإسم\s*(.+?)\s*على رقم)?/);
  if (m) {
    const ref = (t.match(/رقم العملية:?\s*(\d+)/) || [])[1] || "";
    const dt = t.match(/تاريخ العملية:?\s*(\d{1,2}):(\d{2})\s*(\d{2})-(\d{2})-(\d{2})/);
    const at = dt ? Date.parse(`20${dt[3]}-${dt[4]}-${dt[5]}T${dt[1].padStart(2, "0")}:${dt[2]}:00+02:00`) : Date.now();
    return { kind: "vodafone", direction: "in", amount: Number(m[1].replace(/,/g, "")), from: m[2], name: (m[3] || "").trim(), ref, at };
  }
  // إنستاباي (رسالة البنك بالإنجليزي)
  m = t.match(/IPN transfer (received|sent|credited)[^.]*?(?:EGP|جنيه)\s*([\d,.]+)/i);
  if (m) {
    const ref = (t.match(/Ref#?\s*:?\s*([\w-]+)/i) || [])[1] || "";
    const from = (t.match(/from\s+([^\s.]+(?:\s[^\s.]+)?)\s+on/i) || [])[1] || "";
    return { kind: "instapay", direction: /sent/i.test(m[1]) ? "out" : "in", amount: Number(m[2].replace(/,/g, "")), from, name: "", ref, at: Date.now() };
  }
  // إنستاباي/بنك بالعربي
  m = t.match(/(?:تم (?:إضافة|اضافة|إيداع|ايداع|استلام)|تحويل وارد)[^0-9]{0,30}([\d,.]+)\s*(?:جنيه|EGP)/);
  if (m && /انستا|إنستا|IPN|instapay|لحظي/i.test(t)) {
    const ref = (t.match(/(?:مرجع|رقم العملية|Ref#?)\s*:?\s*([\w-]+)/i) || [])[1] || "";
    return { kind: "instapay", direction: "in", amount: Number(m[1].replace(/,/g, "")), from: "", name: "", ref, at: Date.now() };
  }
  return null;
}
async function aiParse(raw: string): Promise<Doc | null> {
  const key = Deno.env.get("ANTHROPIC_API_KEY"); if (!key) return null;
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST", headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: Deno.env.get("AI_MODEL_QUICK") || "claude-haiku-5-5", max_tokens: 300, messages: [{ role: "user", content:
      `دي رسالة SMS من محفظة أو بنك مصري. رجّع JSON بس من غير أي كلام: {"is_payment":bool,"direction":"in"|"out","kind":"vodafone"|"instapay"|"other","amount":number,"from":"رقم أو اسم المحوّل أو فاضي","name":"","ref":""}\n\n${raw}` }] }),
  });
  const j = await r.json().catch(() => null);
  const txt = j?.content?.[0]?.text || "";
  try { const p = JSON.parse(txt.slice(txt.indexOf("{"), txt.lastIndexOf("}") + 1)); if (!p.is_payment) return null; return { ...p, at: Date.now(), ai: true }; } catch { return null; }
}

// ---------------- المطابقة ----------------
const OPEN = ["confirm", "deposit", "ready"];
async function openOrders(): Promise<Doc[]> {
  const st = C.S.settings.ops?.start || C.OPS.start;
  return (await list("orders", months())).filter((o) => (o.date || "") >= st && o.origin !== "import" && o.status !== "cancelled");
}
const canTakeDeposit = (o: Doc) => !C.depositOf(o) && (OPEN.includes(C.opsStage(o)) || (o.dispatch?.carrier === "fabrizio" && !["delivered", "returned", "cancelled"].includes(o.status)));

export async function ingestSms(raw: string, sender = "") {
  let p = parseSms(raw);
  if (!p && /جنيه|EGP|ج\.م/i.test(raw)) p = await aiParse(raw);
  const id = "p" + (p?.ref || Math.abs([...raw].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7)).toString(36));
  if (await getDoc("payments", id)) return { dup: true, id };
  if (!p || p.direction !== "in" || !(p.amount > 0)) {
    await setDoc("payments", id, { raw: raw.slice(0, 600), sender, status: "ignored", at: Date.now(), date: today(), month: today().slice(0, 7), reason: p ? "تحويل صادر" : "مش رسالة دفع" });
    return { ignored: true, id };
  }
  const pay = { ...p, raw: raw.slice(0, 600), sender, status: "new", at: p.at || Date.now(), date: today(), month: today().slice(0, 7), id };
  await setDoc("payments", id, pay);
  await loadCore();
  await matchPayment(pay, await openOrders());
  return { id, parsed: p };
}

async function matchPayment(pay: Doc, orders: Doc[]) {
  const cands = orders.filter(canTakeDeposit);
  let hit: Doc[] = [];
  const near = (o: Doc) => o.depositClaim && Math.abs((o.depositClaim.at || 0) - pay.at) < 12 * 3600e3;
  if (pay.kind === "vodafone" && pay.from) {
    const ph = C.normPhone(pay.from);
    hit = cands.filter((o) => o.phone === ph || C.normPhone(o.depositClaim?.from || "") === ph);
  }
  if (!hit.length) {
    // من غير رقم: لازم العميل يكون بلّغ من صفحة الدفع بنفس المبلغ وفي نفس الوقت تقريباً
    hit = cands.filter((o) => near(o) && Math.abs(Number(o.depositClaim.amount || 0) - pay.amount) < 1 && (!o.depositClaim.method || o.depositClaim.method === pay.kind));
  }
  if (hit.length > 1) {
    const recent = hit.filter((o) => near(o));
    if (recent.length === 1) hit = recent;
  }
  if (hit.length === 1) { await applyDeposit(hit[0], pay); return true; }
  await patch("payments", pay.id, { status: "unmatched", candidates: hit.map((o) => o.num) });
  await task("payment", null, hit.length ? `تحويل ${pay.amount} ج ممكن يكون لأكتر من أوردر: ${hit.map((o) => o.num).join(" ")}` : `تحويل ${pay.amount} ج من ${pay.from || pay.name || "غير معروف"} — مش لاقي أوردر ليه`, { payId: pay.id, amount: pay.amount, from: pay.from || pay.name || "" });
  return false;
}

export async function applyDeposit(o: Doc, pay: Doc, by = AGENT) {
  const fresh = (await getDoc("orders", o.id))!;
  if (C.depositOf(fresh)) return;
  const amount = Math.min(Number(pay.amount), Number(fresh.total) || Number(pay.amount));
  const full = amount >= Number(fresh.total) - 1;
  const deposit = { amount, method: pay.kind === "instapay" ? "instapay" : "vodafone", ref: pay.ref || "", from: pay.from || pay.name || "", at: pay.at || Date.now(), by, payId: pay.id || "", shotId: fresh.depositClaim?.shotId || "" };
  const upd: Doc = { deposit, opsConfirmed: true, confirmedAt: fresh.confirmedAt || Date.now(), confirmedBy: fresh.confirmedBy || by, paid: amount, remaining: Math.max(0, Number(fresh.total) - amount), updatedAt: Date.now() };
  if (full) upd.fullyPaid = true;
  await patch("orders", o.id, upd);
  if (pay.id) await patch("payments", pay.id, { status: "matched", orderId: o.id, num: o.num }).catch(() => {});
  const no = { ...fresh, ...upd };
  await audit(o.num, "deposit", `${amount} ج ${deposit.method === "instapay" ? "إنستاباي" : "فودافون كاش"} من ${deposit.from} ${deposit.ref}`, o.id);
  await shopNote(no, `${full ? "مدفوع بالكامل" : "عربون"} ${amount} ج — ${deposit.method === "instapay" ? "إنستاباي" : "فودافون كاش"} ${deposit.ref} (تأكيد تلقائي)`, [full ? "Paid-Full" : `عربون ${amount}`, "Deposit-Paid"]);
  // لو اتشحن على فابريزيو قبل العربون: نعدّل التحصيل على البوليصة
  if (no.dispatch?.carrier === "fabrizio" && no.dispatch.boulise) {
    const cod = C.opsCod(no);
    const b = await getDoc("boulises", no.dispatch.boulise);
    if (b && ["new", "out", "postponed"].includes(b.status)) {
      await patch("boulises", b.id, { cod, noDeposit: false, history: [...(b.history || []), { s: b.status, at: Date.now(), by, note: `عربون ${amount} — التحصيل بقى ${cod}` }] });
      await patch("orders", o.id, { dispatch: { ...no.dispatch, cod, noDeposit: false } });
    }
  }
}

// ---------------- الشحن ----------------
const GIZA_RE = /الجيزة|الجيزه|جيزة|زايد|اكتوبر|أكتوبر|الهرم|فيصل|الدقي|المهندسين|العجوزة|العجوزه|حدائق الاهرام|حدائق الأهرام|امبابة|إمبابة|بولاق الدكرور|الوراق|الحوامدية|البدرشين|العياط|كرداسة|ابو النمرس|أبو النمرس|المنيب|giza|zayed|october/i;
export const isGiza = (o: Doc) => o.gov === "الجيزة" || (o.gov !== "القاهرة" && GIZA_RE.test(o.address || "")) || /زايد|اكتوبر|أكتوبر|zayed|october/i.test(o.address || "");

async function nextBouliseId(): Promise<string> {
  const d = today().slice(2).replace(/-/g, ""), pre = `MS-${d}-`;
  const { data } = await db().from("ms_docs").select("id").eq("collection", "boulises").like("id", pre + "%");
  let n = (data || []).reduce((m: number, r: any) => Math.max(m, +r.id.slice(pre.length) || 0), 0) + 1;
  return pre + String(n).padStart(3, "0");
}
async function translateAddr(addr: string, gov: string): Promise<string | null> {
  const key = Deno.env.get("ANTHROPIC_API_KEY"); if (!key) return null;
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST", headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: Deno.env.get("AI_MODEL_QUICK") || "claude-haiku-5-5", max_tokens: 300, messages: [{ role: "user", content:
      `حوّل عنوان الشحن ده لعنوان مصري مكتوب بالعربي بشكل واضح لمندوب شركة شحن. حافظ على كل الأرقام (عمارة، دور، شقة، فيلا، بلوك، بوابة) وأسماء الكمباوندات والشوارع (اكتبها بحروف عربية). ما تضيفش معلومات من عندك. رجّع العنوان بس.\nالمحافظة: ${gov}\nالعنوان: ${addr}` }] }),
  });
  const j = await r.json().catch(() => null);
  const t = String(j?.content?.[0]?.text || "").trim();
  return t && !C.hasLatin(t) ? t : null;
}

async function shipFabrizio(o: Doc, agent: "hossam" | "new") {
  const live = await list("boulises");
  const dup = live.find((b) => b.orderId === o.id && b.status !== "cancelled");
  if (dup) { await patch("orders", o.id, { dispatch: { carrier: "fabrizio", boulise: dup.id, agent: dup.agent, cod: dup.cod, at: Date.now(), date: today(), by: AGENT }, status: "shipped" }); return; }
  const id = await nextBouliseId();
  const cod = C.opsCod(o), noDeposit = !C.depositOf(o) && !o.fullyPaid, items = C.unitsText(o.units) || o.itemsText || "";
  await setDoc("boulises", id, { id, orderId: o.id, num: o.num, customer: o.customer, phone: o.phone, gov: o.gov, address: o.address, items, cod, agent, status: "new", noDeposit, date: today(), createdAt: Date.now(), by: AGENT, history: [{ s: "new", at: Date.now(), by: AGENT }] });
  const dispatch = { carrier: "fabrizio", cod, discount: 0, items, at: Date.now(), date: today(), by: AGENT, agent, boulise: id, noDeposit };
  await patch("orders", o.id, { dispatch, status: "shipped", pendingDelivery: true, courier: "فابريزيو", tracking: id, sheetDone: false, opsConfirmed: true, updatedAt: Date.now() });
  const no = { ...o, dispatch };
  await audit(o.num, "ship", `فابريزيو ${C.OPS.agents[agent]} ${id} — تحصيل ${cod}${C.depositOf(o) ? " (بعد العربون)" : " (من غير عربون)"}`, o.id);
  await shopNote(no, `شحن: فابريزيو ${C.OPS.agents[agent]} ${id} — تحصيل ${cod}`, ["Fabrizio"]);
  await shopFulfill(no, id, "Modern Siwak Courier");
}

async function shipPower(o: Doc) {
  const cod = C.opsCod(o), items = C.unitsText(o.units) || o.itemsText || "سواك";
  const r = await powerCreate({ name: o.customer, phone: o.phone, gov: o.gov, address: o.address, items, cod, notes: o.num });
  const dispatch = { carrier: "power", cod, discount: 0, items, at: Date.now(), date: today(), by: AGENT, powerRef: r.ref, powerShp: r.shp, powerCity: r.place.cityAr, jt: "" };
  await patch("orders", o.id, { dispatch, status: "shipped", pendingDelivery: true, courier: "باور", tracking: r.ref, sheetDone: false, opsConfirmed: true, updatedAt: Date.now() });
  const no = { ...o, dispatch };
  await audit(o.num, "ship", `باور ${r.ref} (${r.place.govAr} / ${r.place.cityAr}${r.place.guessed ? " — المدينة متخمّنة" : ""}) — تحصيل ${cod}`, o.id);
  await shopNote(no, `شحن: باور ${r.ref} — تحصيل ${cod}`, ["Power"]);
  await shopFulfill(no, r.ref, "Power Express");
  if (r.place.guessed) await task("power_city", o, `اتشحن على باور ${r.ref} بس المدينة متخمّنة (${r.place.cityAr}) — راجعها على باور`);
}

const REFUSED = /cancel|ملغ|رفض|declin|not.?confirm|لغى/i;
const isConfirmed = (o: Doc) => o.opsConfirmed || /confirm/i.test(o.shopifyTags || "") && !REFUSED.test((o.shopifyTags || "").replace(/Confirmed✅?/g, ""));

/** يقرر الأوردر يتشحن ولا لأ — ولو فيه مشكلة يعمل مهمة ليك */
async function consider(o: Doc, all: Doc[], cfg: Doc) {
  if ((o.ts || 0) < (cfg.since || 0)) return;        // الأوردرات اللي قبل تشغيل الـ Agent: إنت اللي بتمشّيها
  if (o.agentHold) return;
  const stage = C.opsStage(o);
  if (!["confirm", "deposit", "ready"].includes(stage)) return;
  const paid = C.depositOf(o) > 0 || o.fullyPaid;
  if (REFUSED.test((o.shopifyTags || "").replace(/Confirmed✅?/g, ""))) { await task("refused", o, "العميل رفض/لغى على الواتساب — تلغيه؟"); return; }
  if (!paid && !isConfirmed(o)) return;              // لسه ما أكدش
  const cg = C.isCairoGiza(o), giza = isGiza(o);
  const confAt = o.confirmedAt || Date.parse(o.shopifyUpdatedAt || "") || o.ts;
  if (!paid) {
    // المحافظات من غير عربون: ما بتتشحنش — بعد مدة بتبقى مهمة ليك
    if (!cg) { if (Date.now() - confAt > (cfg.govWaitHours ?? 24) * 3600e3) await task("no_deposit", o, `محافظات ومفيش تحويل من ${cfg.govWaitHours ?? 24} ساعة — تشحنه على باور من غير عربون ولا تلغيه؟`); return; }
    // القاهرة والجيزة: نستنى شوية يمكن يحوّل، وبعدين فابريزيو من غير عربون
    if (Date.now() - confAt < (cfg.cgWaitMin ?? 60) * 60e3) return;
  }
  // فحوصات قبل الشحن
  if (!C.phoneValid(o.phone || "")) { await task("bad_phone", o, `الرقم غلط/ناقص: ${o.phone || "—"}`); return; }
  if (!o.address || o.address.replace(/[\d\s،,.-]/g, "").length < 8) { await task("bad_address", o, "العنوان ناقص"); return; }
  const dup = all.filter((x) => x.id !== o.id && x.phone && x.phone === o.phone && !["cancelled", "returned", "delivered"].includes(x.status) && Math.abs(Date.parse(x.date) - Date.parse(o.date)) <= 7 * 864e5);
  if (dup.length) { await task("duplicate", o, `مكرر مع ${dup.map((x) => x.num).join(" ")} — نفس الرقم`); return; }
  if (C.hasLatin(o.address)) {
    const ar = await translateAddr(o.address, o.gov || "");
    if (!ar) { await task("latin_address", o, "العنوان إنجليزي ومعرفتش أترجمه"); return; }
    await patch("orders", o.id, { address: ar, addressEn: o.address }); o.address = ar;
  }
  if (!o.gov) { await task("no_gov", o, "المحافظة مش معروفة من العنوان"); return; }
  // القواعد: الجيزة ← فابريزيو حسام (بعربون أو من غيره) · القاهرة: حوّل ← باور، ما حوّلش ← فابريزيو نيو · المحافظات ← باور بعد التحويل
  try {
    if (giza) { if (cfg.shipFabrizio !== false) await shipFabrizio(o, "hossam"); }
    else if (cg && !paid) { if (cfg.shipFabrizio !== false) await shipFabrizio(o, "new"); }
    else if (cfg.shipPower !== false) await shipPower(o);
  } catch (e) {
    await task("ship_error", o, `ما عرفتش أشحن: ${(e as Error).message}`.slice(0, 250));
    await patch("orders", o.id, { agentHold: true }).catch(() => {});
  }
}

// ---------------- دورة كاملة ----------------
export async function tick(opts: { sync?: boolean } = {}) {
  const { data: locked } = await db().rpc("ms_try_lock", { p_name: "agent", p_seconds: 240 });
  if (!locked) return { skipped: "شغال بالفعل" };
  const res: Doc = { synced: 0, matched: 0, considered: 0 };
  try {
    const cfg = await agentConfig();
    if (opts.sync !== false) res.synced = await syncShopify().catch((e) => { res.syncErr = String(e.message || e); return 0; });
    if (!cfg.enabled) return { ...res, disabled: true };
    await loadCore();
    let orders = await openOrders();
    // تحويلات لسه ما اتطابقتش (آخر ٣ أيام) — يمكن العميل بلّغ دلوقتي
    const pend = (await list("payments", months())).filter((p) => ["new", "unmatched"].includes(p.status) && Date.now() - (p.at || 0) < 3 * 864e5);
    for (const p of pend) if (await matchPayment(p, orders)) res.matched++;
    if (pend.length) orders = await openOrders();
    for (const o of orders) { await consider(o, orders, cfg); res.considered++; }
    await setDoc("config", "agent_status", { lastTick: Date.now(), ...res });
    return res;
  } finally { await db().rpc("ms_unlock", { p_name: "agent" }); }
}

// ---------------- قراءة صورة التحويل (Claude بيشوف الصورة) ----------------
export async function readReceipt(b64: string, mediaType: string): Promise<Doc | null> {
  const key = Deno.env.get("ANTHROPIC_API_KEY"); if (!key) return null;
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST", headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: Deno.env.get("AI_MODEL") || "claude-sonnet-5-5", max_tokens: 400, messages: [{ role: "user", content: [
      { type: "image", source: { type: "base64", media_type: mediaType, data: b64 } },
      { type: "text", text: `دي صورة المفروض تكون إيصال تحويل فلوس في مصر (فودافون كاش أو إنستاباي أو محفظة أو بنك). اقرا اللي مكتوب فيها بالظبط من غير تخمين. رجّع JSON بس:
{"is_receipt":bool,"successful":bool,"kind":"vodafone"|"instapay"|"other","amount":number,"currency":"EGP","from":"رقم أو حساب المحوّل لو ظاهر","from_name":"","to":"رقم أو حساب المستلم لو ظاهر","to_name":"","ref":"رقم العملية لو ظاهر","datetime":"ISO لو ظاهر وإلا فاضي","edited_suspected":bool,"notes":""}` },
    ] }] }),
  });
  const j = await r.json().catch(() => null);
  const txt = j?.content?.[0]?.text || "";
  try { return JSON.parse(txt.slice(txt.indexOf("{"), txt.lastIndexOf("}") + 1)); } catch { return null; }
}

// ---------------- العميل بعت صورة التحويل (من صفحة الدفع) ----------------
export async function claim(input: { num: string; phone: string; method?: string; from?: string; amount?: number; shotId?: string; shotB64?: string; shotType?: string }) {
  await loadCore();
  const cfg = await agentConfig();
  const num = "#" + String(input.num || "").replace(/\D/g, "");
  const phone = C.normPhone(input.phone || "");
  const o = (await openOrders()).find((x) => x.num === num && x.phone === phone);
  if (!o) return { ok: false, msg: "رقم الأوردر أو الموبايل مش مظبوط" };
  if (C.depositOf(o)) return { ok: true, already: true, msg: "التحويل متسجل بالفعل — شكراً ليك" };
  const depositClaim = { method: input.method === "instapay" ? "instapay" : "vodafone", from: String(input.from || "").slice(0, 60), amount: Number(input.amount) || 0, at: Date.now(), shotId: input.shotId || "" };
  await patch("orders", o.id, { depositClaim });
  if (!input.shotB64) return { ok: false, msg: "ارفع صورة التحويل" };

  const rc = await readReceipt(input.shotB64, input.shotType || "image/jpeg");
  const fail = async (why: string, msg: string) => {
    await patch("orders", o.id, { depositClaim: { ...depositClaim, rejected: why, receipt: rc } });
    await task("receipt", o, `صورة التحويل: ${why}`, { shotId: input.shotId || "", reopen: true });
    return { ok: false, msg };
  };
  if (!rc) return fail("ما عرفتش أقرا الصورة", "مش قادرين نقرا الصورة — ابعتها تاني أوضح");
  if (!rc.is_receipt || rc.successful === false) return fail("الصورة مش إيصال تحويل ناجح", "الصورة دي مش إيصال تحويل — ابعت صورة إيصال التحويل");
  const amount = Number(rc.amount) || 0;
  if (amount <= 0) return fail("المبلغ مش ظاهر", "المبلغ مش ظاهر في الصورة — ابعت صورة أوضح");
  // لازم يكون محوّل لحسابنا (لو المستلم ظاهر في الصورة)
  const wallet = String(cfg.wallet || "").replace(/\D/g, "").slice(-9);
  const toTxt = `${rc.to || ""} ${rc.to_name || ""}`;
  if (toTxt.trim() && wallet && !toTxt.replace(/\D/g, "").includes(wallet) && !/عبد ?الرحمن|abd ?el ?rahman|abdelrahman/i.test(toTxt) && !(cfg.instapay && toTxt.toLowerCase().includes(String(cfg.instapay).toLowerCase().split("@")[0])))
    return fail(`المستلم في الصورة (${toTxt.trim()}) مش حسابنا`, "التحويل ده مش على حسابنا — راجع الرقم وابعت تاني");
  if (rc.edited_suspected) return fail("الصورة شكلها متعدّلة", "هنراجع التحويل ونأكدلك");
  const at = Date.parse(rc.datetime || "") || Date.now();
  if (Date.now() - at > 4 * 864e5) return fail("التحويل قديم (أكتر من ٤ أيام)", "هنراجع التحويل ونأكدلك");
  // نفس رقم العملية اتستخدم قبل كده؟
  const ref = String(rc.ref || "").replace(/\s/g, "");
  const pid = ref ? "p" + ref : "s" + Date.now().toString(36);
  if (ref && (await getDoc("payments", pid))) return fail(`رقم العملية ${ref} اتستخدم قبل كده`, "التحويل ده متسجل قبل كده — كلّمنا");
  const pay = { id: pid, kind: rc.kind === "instapay" ? "instapay" : "vodafone", direction: "in", amount, from: rc.from || depositClaim.from, name: rc.from_name || "", ref, at, source: "screenshot", shotId: input.shotId || "", status: "new", date: today(), month: today().slice(0, 7), receipt: rc };
  await setDoc("payments", pid, pay);
  await applyDeposit(o, pay);
  return { ok: true, matched: true, msg: `وصلنا تحويل ${amount} ج ✅ أوردرك اتأكد وهيتشحن` };
}

export async function orderInfo(num: string, phone: string) {
  const cfg = await agentConfig();
  await loadCore();
  const n = "#" + String(num || "").replace(/\D/g, "");
  const o = (await openOrders()).find((x) => x.num === n && x.phone === C.normPhone(phone || ""));
  if (!o) return { ok: false };
  return { ok: true, num: o.num, total: o.total, deposit: cfg.depositAmount || 100, paid: C.depositOf(o), wallet: cfg.wallet, instapay: cfg.instapay, customer: String(o.customer || "").split(" ")[0] };
}

/** تحويل ما اتطابقش: إنت بتقول هو لأنهي أوردر */
export async function assignPayment(payId: string, num: string, by: string) {
  await loadCore();
  const pay = await getDoc("payments", payId);
  if (!pay) return { ok: false, msg: "التحويل مش موجود" };
  const n = "#" + String(num || "").replace(/\D/g, "");
  const o = (await openOrders()).find((x) => x.num === n);
  if (!o) return { ok: false, msg: "الأوردر مش موجود أو مقفول" };
  if (C.depositOf(o)) return { ok: false, msg: "الأوردر ده عليه عربون بالفعل" };
  await applyDeposit(o, { ...pay, id: payId }, by);
  await patch("agent_tasks", "payment-" + payId, { status: "done", doneBy: by, doneAt: Date.now() }).catch(() => {});
  return { ok: true, msg: `اتسجل على ${o.num}` };
}

// =====================================================================
// كل ساعة: متابعة التوصيل (فابريزيو + باور) وتحديث شوبيفاي
// =====================================================================
async function shopDelivered(o: Doc) {
  if (!o.shopifyId) return;
  const errs: string[] = [];
  try { await gql(`mutation($input:OrderMarkAsPaidInput!){orderMarkAsPaid(input:$input){userErrors{field message}}}`, { input: { id: o.shopifyId } }); } catch (e) { if (!/already|paid/i.test(String((e as Error).message))) errs.push("paid: " + (e as Error).message); }
  try {
    let fid = o.shopFulfillmentId;
    if (!fid) { const q = await gql(`query($id:ID!){order(id:$id){fulfillments(first:5){id}}}`, { id: o.shopifyId }); fid = q?.order?.fulfillments?.[0]?.id; }
    if (fid) await gql(`mutation($e:FulfillmentEventInput!){fulfillmentEventCreate(fulfillmentEvent:$e){userErrors{field message}}}`, { e: { fulfillmentId: fid, status: "DELIVERED" } });
  } catch (e) { errs.push("delivered: " + (e as Error).message); }
  await patch("orders", o.id, errs.length ? { shopPushErr: errs.join(" · ").slice(0, 250) } : { shopifyTodo: null, shopPushErr: null, shopDeliveredSynced: true });
}

async function closeOrder(o: Doc, mode: "delivered" | "returned", source: string) {
  const d = today();
  await patch("orders", o.id, mode === "delivered"
    ? { status: "delivered", statusLocked: true, pendingDelivery: false, deliveredAt: d, closedAt: Date.now(), shopifyTodo: "paid_delivered", updatedAt: Date.now() }
    : { status: "returned", statusLocked: true, pendingDelivery: false, returnDate: d, closedAt: Date.now(), updatedAt: Date.now() });
  if (o.dispatch?.boulise) {
    const b = await getDoc("boulises", o.dispatch.boulise);
    if (b && b.status !== mode) await patch("boulises", b.id, { status: mode, history: [...(b.history || []), { s: mode, at: Date.now(), by: AGENT }], ...(mode === "delivered" ? { deliveredAt: d } : {}) });
  }
  const no = { ...o, status: mode };
  await audit(o.num, mode, `${source} — ${mode === "delivered" ? "اتسلّم، تحصيل " + (o.dispatch?.cod ?? "") : "مرتجع"}`, o.id);
  await shopNote(no, mode === "delivered" ? `اتسلّم (${source})` : `مرتجع (${source})`, [mode === "delivered" ? "Delivered" : "Returned"]);
  if (mode === "delivered") await shopDelivered(no);
}

export async function trackDeliveries() {
  await loadCore();
  const st = C.S.settings.ops?.start || C.OPS.start;
  const orders = (await list("orders", months())).filter((o) => (o.date || "") >= st && o.dispatch);
  const res: Doc = { power: 0, powerDelivered: 0, powerReturned: 0, fabDelivered: 0, fabReturned: 0, shopifyFixed: 0, problems: 0 };
  // باور
  const pw = orders.filter((o) => o.dispatch.carrier === "power" && !["delivered", "returned", "cancelled"].includes(o.status));
  if (pw.length) {
    const ships = await powerShipments(st, pw.map((o) => o.dispatch.powerRef).filter(Boolean));
    for (const o of pw) {
      const sh = ships.find((x: Doc) => x.ref && x.ref === String(o.dispatch.powerRef || "").toUpperCase());
      if (!sh) continue;
      res.power++;
      const stt = C.courierStatus(sh.statusRaw, sh.abnormal);
      if (sh.statusRaw !== o.dispatch.powerStatus || (sh.tracking && !o.dispatch.jt)) {
        await patch("orders", o.id, { dispatch: { ...o.dispatch, powerStatus: sh.statusRaw, powerStatusAt: Date.now(), jt: o.dispatch.jt || sh.tracking || "" }, shipStatusRaw: sh.statusRaw, shipAbnormal: stt === "problem" ? sh.statusRaw : null });
        if (stt === "problem") { res.problems++; await task("power_problem", o, `باور: ${sh.statusRaw} — ${o.dispatch.powerRef}`); }
      }
      if (/DELIVERED/.test(sh.statusCode)) { await closeOrder(o, "delivered", "باور " + o.dispatch.powerRef); res.powerDelivered++; }
      else if (/RETURN/.test(sh.statusCode)) { await closeOrder(o, "returned", "باور " + o.dispatch.powerRef); res.powerReturned++; }
    }
  }
  // فابريزيو: المندوب علّم البوليصة اتسلمت/رجعت والأوردر لسه مفتوح
  const bs = await list("boulises");
  for (const o of orders.filter((o) => o.dispatch.carrier === "fabrizio" && !["delivered", "returned", "cancelled"].includes(o.status))) {
    const b = bs.find((x) => x.id === o.dispatch.boulise);
    if (b?.status === "delivered") { await closeOrder(o, "delivered", "فابريزيو " + b.id); res.fabDelivered++; }
    else if (b?.status === "returned") { await closeOrder(o, "returned", "فابريزيو " + b.id); res.fabReturned++; }
  }
  // أوردرات اتقفلت في السيستم وشوبيفاي لسه ما اتحدّثش (مثلاً المندوب قفلها من موبايله)
  for (const o of orders.filter((o) => o.status === "delivered" && o.shopifyTodo === "paid_delivered" && !o.shopDeliveredSynced)) { await shopDelivered(o); res.shopifyFixed++; }
  await setDoc("config", "track_status", { lastTrack: Date.now(), ...res });
  return res;
}

// =====================================================================
// التقرير اليومي
// =====================================================================
export async function dailyReport(date = today()) {
  await loadCore();
  const orders = await list("orders", months());
  const pays = (await list("payments", months())).filter((p) => p.date === date && p.status !== "ignored");
  const bs = (await list("boulises")).filter((b) => b.date === date);
  const tasks = (await list("agent_tasks")).filter((t) => t.status === "open");
  const auditToday = (await list("audit")).filter((a) => a.date === date);
  const created = orders.filter((o) => o.date === date);
  const dayOf = (t: number) => t ? C.cairoDate(new Date(t).toISOString()) : "";
  const shipped = orders.filter((o) => o.dispatch && o.dispatch.date === date);
  const fab = shipped.filter((o) => o.dispatch.carrier === "fabrizio"), pw = shipped.filter((o) => o.dispatch.carrier === "power");
  const delivered = orders.filter((o) => o.status === "delivered" && o.deliveredAt === date);
  const returned = orders.filter((o) => o.status === "returned" && o.returnDate === date);
  const cancelled = orders.filter((o) => o.status === "cancelled" && dayOf(Date.parse(o.shopifyUpdatedAt || "") || 0) === date);
  const deps = pays.filter((p) => p.status === "matched");
  const sum = (a: Doc[], f: (x: Doc) => number) => Math.round(a.reduce((s, x) => s + (Number(f(x)) || 0), 0));
  const stats = {
    date, newOrders: created.length, newValue: sum(created, (o) => o.total),
    confirmed: created.filter((o) => o.opsConfirmed || /confirm/i.test(o.shopifyTags || "")).length,
    deposits: deps.length, depositsSum: sum(deps, (p) => p.amount), unmatched: pays.filter((p) => p.status === "unmatched").length,
    fabHossam: fab.filter((o) => o.dispatch.agent === "hossam").length, fabNew: fab.filter((o) => o.dispatch.agent === "new").length,
    fabNoDeposit: fab.filter((o) => o.dispatch.noDeposit).length, power: pw.length,
    delivered: delivered.length, deliveredCod: sum(delivered, (o) => o.dispatch?.cod), returned: returned.length, cancelled: cancelled.length,
    openTasks: tasks.length, boulises: bs.length, actions: auditToday.length,
  };
  const L = [
    `📊 تقرير ${date}`,
    `🛒 أوردرات جديدة: ${stats.newOrders} (${stats.newValue} ج) — أكّد منهم ${stats.confirmed}`,
    `💰 تحويلات: ${stats.deposits} بإجمالي ${stats.depositsSum} ج${stats.unmatched ? ` — ${stats.unmatched} تحويل مش متطابق` : ""}`,
    `🚚 اتشحن: فابريزيو ${fab.length} (حسام ${stats.fabHossam} · نيو ${stats.fabNew} · منهم ${stats.fabNoDeposit} من غير عربون) — باور ${stats.power}`,
    `✅ اتسلّم: ${stats.delivered} (تحصيل ${stats.deliveredCod} ج)   ↩️ مرتجع: ${stats.returned}   ✖️ ملغي: ${stats.cancelled}`,
    stats.openTasks ? `⚠️ محتاج قرارك: ${stats.openTasks}\n` + tasks.slice(0, 15).map((t) => `• ${t.num || ""} ${t.reason}`).join("\n") : "👌 مفيش حاجة مستنياك",
  ];
  const text = L.join("\n");
  await setDoc("reports", date, { ...stats, text, at: Date.now() });
  return { text, stats };
}

/** صورة اترفضت وإنت راجعتها واعتمدتها */
export async function approveReceipt(orderId: string, amount: number, by: string) {
  await loadCore();
  const o = await getDoc("orders", orderId);
  if (!o) return { ok: false, msg: "الأوردر مش موجود" };
  if (C.depositOf(o)) return { ok: false, msg: "عليه تحويل متسجل بالفعل" };
  const rc = o.depositClaim?.receipt || {};
  const amt = Number(amount) || Number(rc.amount) || 0;
  if (amt <= 0) return { ok: false, msg: "اكتب المبلغ" };
  const pid = "m" + Date.now().toString(36);
  const pay = { id: pid, kind: rc.kind === "instapay" ? "instapay" : "vodafone", direction: "in", amount: amt, from: rc.from || "", ref: rc.ref || "", at: Date.now(), source: "manual", shotId: o.depositClaim?.shotId || "", status: "new", date: today(), month: today().slice(0, 7), approvedBy: by };
  await setDoc("payments", pid, pay);
  await applyDeposit(o, pay, by);
  await patch("agent_tasks", "receipt-" + orderId, { status: "done", doneBy: by, doneAt: Date.now() }).catch(() => {});
  return { ok: true, msg: `اتسجل ${amt} ج على ${o.num}` };
}
