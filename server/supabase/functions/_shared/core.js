// ملف متولّد تلقائي من web/index.html — ما تعدلوش بإيدك (شغّل tools/build-core.py)
// deno-lint-ignore-file
/** @type {{settings: any, products: any[]}} */
export const S = { settings: {}, products: [] };
// ===== Modern Siwak — core logic (pure functions, no DOM) =====
const UNIT_KEYS = ['std', 'mini', 'arak', 'musk', 'sc', 'scm', 'box'];
const UNIT_LABEL = { std: 'سواك عصري', mini: 'ميني عصري', arak: 'أراك طبيعي', musk: 'مسك', sc: 'مقص كبير', scm: 'مقص ميني', box: 'بوكس/هدية' };

// Physical stock items and how each sold unit consumes them
const STOCK_ITEMS = {
  holder_std: { label: 'حافظة عصري', unit: 'قطعة' },
  holder_mini: { label: 'حافظة ميني', unit: 'قطعة' },
  arak_stick: { label: 'أعواد أراك (ربطات)', unit: 'عود' },
  musk: { label: 'مسك', unit: 'قطعة' },
  sc: { label: 'مقص كبير', unit: 'قطعة' },
  scm: { label: 'مقص ميني', unit: 'قطعة' },
  box: { label: 'بوكسات / توزيعات', unit: 'قطعة' },
  packaging: { label: 'تغليف (فلايرات/بابلز)', unit: 'قطعة' },
};
// returns {stockItem: qty} consumed by a units object
function consumption(units, opts = {}) {
  const u = units || {};
  const out = {
    holder_std: u.std || 0,
    holder_mini: u.mini || 0,
    arak_stick: (u.arak || 0) + (u.std || 0) + (u.mini || 0),
    musk: u.musk || 0, sc: u.sc || 0, scm: u.scm || 0, box: u.box || 0,
  };
  if (opts.returned) { // returned order: holders & accessories come back, fresh sticks don't
    for (const k of ['holder_std', 'holder_mini', 'musk', 'sc', 'scm', 'box']) out[k] = 0;
  }
  return out;
}

const SOURCES = [
  ['meta_ads', 'إعلانات ميتا (المتجر)'],
  ['social_store', 'سوشيال عضوي (المتجر)'],
  ['store_direct', 'المتجر - مباشر'],
  ['google', 'جوجل / يوتيوب'],
  ['tiktok', 'تيك توك'],
  ['instagram_dm', 'انستجرام (رسائل)'],
  ['facebook_dm', 'فيسبوك / ماسنجر'],
  ['whatsapp', 'واتساب'],
  ['phone', 'مكالمة تليفون'],
  ['influencer', 'مؤثر / كود خصم'],
  ['amazon', 'أمازون'],
  ['noon', 'نون'],
  ['jumia', 'جوميا'],
  ['b2b', 'جملة / شركات'],
  ['referral', 'ترشيح / عميل قديم'],
  ['legacy', 'الشيت القديم (غير محدد)'],
  ['other', 'أخرى'],
];
const SOURCE_LABEL = Object.fromEntries(SOURCES);

const STATUSES = [
  ['new', 'جديد'], ['confirmed', 'مؤكد'], ['ready', 'جاهز للشحن'], ['shipped', 'مع شركة الشحن'],
  ['delivered', 'تم التسليم'], ['problem', 'بها مشكلة'], ['returned', 'مرتجع'], ['cancelled', 'ملغي'],
];
const STATUS_LABEL = Object.fromEntries(STATUSES);
const STATUS_RANK = { new: 0, confirmed: 1, ready: 2, shipped: 3, problem: 3, delivered: 4, returned: 5, cancelled: 5 };

const PAY = [['cod', 'دفع عند الاستلام'], ['instapay', 'انستاباي'], ['wallet', 'محفظة إلكترونية'], ['card', 'كارت (أونلاين)'], ['cash', 'كاش'], ['transfer', 'تحويل بنكي']];
const PAY_LABEL = Object.fromEntries(PAY);

const EXP_CATS = [
  ['ads_meta', 'إعلانات ميتا / سوشيال'],
  ['ads_influencer', 'مؤثرين وفيديوهات'],
  ['packaging', 'تغليف وفلايرات'],
  ['printing', 'طباعة ومطبوعات'],
  ['shipping', 'شحن ورسوم شركة الشحن'],
  ['returns_fee', 'رسوم مرتجعات'],
  ['salaries', 'مرتبات'],
  ['software', 'اشتراكات وبرامج'],
  ['transport', 'مواصلات / أوبر / مطار'],
  ['telecom', 'خطوط واتصالات'],
  ['stock', 'مشتريات بضاعة'],
  ['wallet', 'تسويات أوردرات المحفظة'],
  ['other', 'أخرى'],
  ['branch_fee', 'سداد مستحقات الفرع'],
  ['transfer_ksa', 'تحويلات لفرع السعودية'],
  ['owner', 'سحب / تحويلات شخصية'],
];
const EXP_LABEL = Object.fromEntries(EXP_CATS);
// these are not operating expenses — shown below the line in P&L
const BELOW_LINE = new Set(['branch_fee', 'transfer_ksa', 'owner']);

const GOVS = [
  ['الإسكندرية', /alex|اسكندري|إسكندري|الاسكندري|العجمي|سموحة|سموحه|ستانلي|استانلي|المنتزه|سيدي بشر|البيطاش|الدخيله|الدخيلة|برج العرب|العامرية|العامريه|لوران|ميامي|العصافرة/i],
  ['القليوبية', /qalyub|qaliub|القليوب|قليوب|بنها|شبرا الخيمة|شبرا الخيمه|ابو زعبل|أبو زعبل|شبين القناطر|الخانكة|الخانكه|طوخ|العبور|كفر شكر|القناطر/i],
  ['الجيزة', /giza|جيز|اكتوبر|أكتوبر|october|زايد|zayed|الهرم|فيصل|المريوطي|حدائق الاهرام|حدائق الأهرام|الوراق|المنيب|الدقي|المهندسين|العمرانيه|العمرانية|البراجيل|امبابه|إمبابة|بولاق الدكرور|العياط|الحوامدية|البدرشين|الصف|اطفيح|اوسيم|أوسيم|كرداسة|الشيخ زايد/i],
  ['الشرقية', /sharq|sharkia|الشرقي|الزقازيق|ههيا|العاشر من رمضان|بلبيس|منيا القمح|ابو كبير|أبو كبير|فاقوس|ابو حماد|كفر صقر|الحسينية/i],
  ['الدقهلية', /dakahl|dakahlia|الدقهلي|المنصور|ميت غمر|منيه النصر|منية النصر|طلخا|السنبلاوين|اجا|أجا|دكرنس|بلقاس|شربين|المطرية دقهلية|كفر الحصه/i],
  ['الغربية', /gharb|الغربي|طنطا|المحلة|المحله|كفر الزيات|زفتى|السنطة|قطور|بسيون|سمنود/i],
  ['المنوفية', /menof|monuf|المنوفي|شبين الكوم|منوف|السادات|اشمون|أشمون|قويسنا|الباجور|بركة السبع|تلا/i],
  ['البحيرة', /behira|beheira|البحير|البحيره|دمنهور|كفر الدوار|رشيد|ادكو|إدكو|ابو حمص|أبو حمص|كوم حمادة|ايتاي البارود|وادي النطرون/i],
  ['كفر الشيخ', /kafr el.?sheikh|كفر الشيخ|دسوق|بلطيم|سيدي سالم|فوه|قلين|الحامول|بيلا/i],
  ['دمياط', /damiet|damiett|دمياط|راس البر|رأس البر|فارسكور|كفر سعد|الزرقا/i],
  ['بورسعيد', /port.?said|بورسعيد|بور سعيد|بورفؤاد/i],
  ['الإسماعيلية', /ismail|الاسماعيلي|الإسماعيلي|الاسماعيليه|القنطرة|فايد|التل الكبير/i],
  ['السويس', /suez|السويس/i],
  ['الفيوم', /fayoum|faiyum|الفيوم|سنورس|اطسا|طامية/i],
  ['بني سويف', /beni.?suef|بني سويف|بنى سويف|الواسطى|ناصر|ببا|الفشن|اهناسيا/i],
  ['المنيا', /minya|المنيا|ملوي|مغاغة|بني مزار|سمالوط|مطاي|ابو قرقاص|العدوة|دير مواس/i],
  ['أسيوط', /assiut|asyut|اسيوط|أسيوط|ابو تيج|أبو تيج|منفلوط|ديروط|القوصية|ابنوب|صدفا|الغنايم/i],
  ['سوهاج', /sohag|سوهاج|طهطا|جرجا|اخميم|أخميم|المراغة|البلينا|طما|ساقلته|دار السلام/i],
  ['قنا', /qena|قنا|نجع حمادي|قوص|دشنا|ابو تشت|فرشوط|نقادة/i],
  ['الأقصر', /luxor|الاقصر|الأقصر|اسنا|إسنا|ارمنت|أرمنت/i],
  ['أسوان', /aswan|اسوان|أسوان|كوم امبو|كوم أمبو|ادفو|إدفو|دراو|نصر النوبة/i],
  ['البحر الأحمر', /red sea|hurghada|gouna|الغردقة|الغردقه|الجونة|الجونه|سفاجا|القصير|مرسى علم|البحر الاحمر|البحر الأحمر|رأس غارب/i],
  ['الوادي الجديد', /new valley|الوادي الجديد|الخارجة|الداخلة|الفرافرة/i],
  ['مطروح', /matrouh|matruh|مطروح|العلمين|الساحل الشمالي|سيوة|الضبعة/i],
  ['شمال سيناء', /north sinai|العريش|شمال سيناء|بئر العبد|رفح/i],
  ['جنوب سيناء', /south sinai|شرم|دهب|جنوب سيناء|طور سيناء|نويبع/i],
  ['القاهرة', /cairo|القاهر|مدينة نصر|مدينه نصر|التجمع|المعادي|حلوان|المقطم|الرحاب|مدينتي|الشروق|بدر|مصر الجديدة|مصر الجديده|عين شمس|المطرية|المرج|شبرا|السيدة زينب|الزيتون|حدائق القبة|الزمالك|وسط البلد|العباسية|العباسيه|المستقبل|القطامية|القطاميه|التبين|15 مايو|دار السلام|الوايلي|باب الشعرية|السلام|النزهة|العاصمة الإدارية|العاصمه الاداريه|helwan|maadi|nasr|rehab|madinaty|new cairo|fifth|settlement|tagamo|shorouk|zamalek|heliopolis|future/i],
];
const GOV_NAMES = GOVS.map(g => g[0]);
function normalizeGov(...texts) {
  for (const t of texts) {
    if (!t) continue;
    for (const [name, re] of GOVS) if (re.test(t)) return name;
  }
  return '';
}

// ---------- text helpers ----------
function arDigits(s) {
  return String(s ?? '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d));
}
function num(v) {
  if (v == null) return 0;
  if (typeof v === 'number') return isFinite(v) ? v : 0;
  const s = arDigits(v).replace(/EGP|£|ج\.?م|جنيه|,/gi, '').replace(/[^\d.\-]/g, '');
  const n = parseFloat(s);
  return isFinite(n) ? n : 0;
}
function normPhone(v) {
  let d = arDigits(v).replace(/\D/g, '');
  if (d.startsWith('0020')) d = d.slice(4);
  else if (d.startsWith('20') && d.length === 12) d = d.slice(2);
  if (d.length === 10 && d[0] === '1') d = '0' + d;
  return d;
}
function phoneValid(p) { return /^01[0125]\d{8}$/.test(p); }
function pad2(n) { return String(n).padStart(2, '0'); }
function monthOf(dateStr) { return (dateStr || '').slice(0, 7); }
function cairoDate(iso) {
  try { return new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' }); } catch { return (iso || '').slice(0, 10); }
}
function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }

// parse "6/11", "8\06", "31//5", "02/05" → YYYY-MM-DD
function parseDM(s, year, refMonth) {
  const t = arDigits(s).replace(/\\/g, '/').replace(/\/+/g, '/').trim();
  const m = t.match(/^(\d{1,2})\s*[\/\-.]\s*(\d{1,2})(?:\s*[\/\-.]\s*(\d{2,4}))?$/);
  if (!m) return null;
  let d = +m[1], mo = +m[2], y = m[3] ? +m[3] : year;
  if (y < 100) y += 2000;
  if (mo > 12 && d <= 12) [d, mo] = [mo, d];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  if (!m[3] && refMonth && mo > refMonth + 1) y -= 1; // e.g. December rows read in January
  return `${y}-${pad2(mo)}-${pad2(d)}`;
}

// ---------- product text → units ----------
const WORD_NUM = { 'واحد': 1, 'واحده': 1, 'اتنين': 2, 'اثنين': 2, 'اثنان': 2, 'تلاته': 3, 'ثلاثة': 3, 'ثلاثه': 3, 'اربعه': 4, 'أربعة': 4, 'اربعة': 4, 'خمسه': 5, 'خمسة': 5, 'سته': 6, 'ستة': 6, 'عشره': 10, 'عشرة': 10 };
function segKind(seg) {
  if (/مقص|مققص|scissor/i.test(seg)) return /ميني|مينى|مييني|مين|صغير|small|mini/i.test(seg) ? 'scm' : 'sc';
  if (/مسك|توله|تولة|musk/i.test(seg)) return 'musk';
  if (/توزيع|بوكس|box|باكدج|package|gift/i.test(seg)) return 'box';
  if (/ميني|مينى|منيى|مييني|مينني|مينيي|ميتي|مينس|mini/i.test(seg)) return 'mini';
  if (/عصري|عصرى|عصرس|عصر |modern/i.test(seg)) return 'std';
  if (/اراك|أراك|إراك|الارك|ارك|طبيعي|طبعي|طبيعى|طبعيعي|natural|arak/i.test(seg)) return 'arak';
  if (/حافظ/.test(seg)) return 'std';
  if (/سواك|مسواك/.test(seg)) return 'std';
  return null;
}
function parseUnits(text) {
  const units = {};
  let ok = false;
  const t = arDigits(text || '').replace(/[ـ]/g, '');
  const raw = t.split(/\+|،|,|\n|&|\s+و(?=\S)|\s+-\s+/);
  const segs = [];
  for (const part of raw) { // "1 سواك عصري 5 سواك طبيعي" → split where a new count starts
    const pieces = part.split(/(?<=\D)\s+(?=\d)/);
    for (const pc of pieces) {
      if (segs.length && pieces.indexOf(pc) > 0 && !segKind(pc)) segs[segs.length - 1] += ' ' + pc;
      else segs.push(pc);
    }
  }
  for (let seg of segs) {
    seg = seg.trim();
    if (!seg) continue;
    const kind = segKind(seg);
    if (!kind) continue;
    let n = 1;
    const m = seg.match(/\d+/);
    if (m) n = +m[0];
    else { for (const [w, v] of Object.entries(WORD_NUM)) if (seg.includes(w)) { n = v; break; } }
    if (n > 500) n = 1; // a stray phone/amount
    units[kind] = (units[kind] || 0) + n;
    ok = true;
  }
  return ok ? units : null;
}
function addUnits(a, b, k = 1) {
  const o = { ...(a || {}) };
  for (const key of UNIT_KEYS) if (b && b[key]) o[key] = (o[key] || 0) + b[key] * k;
  return o;
}
function unitsText(u) {
  return UNIT_KEYS.filter(k => u && u[k]).map(k => `${u[k]} ${UNIT_LABEL[k]}`).join(' + ');
}

// Shopify English title → units (fallback when not mapped in catalog)
function unitsFromTitle(title) {
  const t = (title || '').toLowerCase();
  const u = {};
  const parts = t.split('+');
  for (const p of parts) {
    const m = p.match(/(\d+)/);
    const n = m ? +m[1] : 1;
    if (/scissor/.test(p)) u[/small|mini/.test(p) ? 'scm' : 'sc'] = (u[/small|mini/.test(p) ? 'scm' : 'sc'] || 0) + n;
    else if (/musk/.test(p)) u.musk = (u.musk || 0) + (/two/.test(p) ? 2 : n);
    else if (/box|package|gift/.test(p)) u.box = (u.box || 0) + 1;
    else if (/mini/.test(p)) u.mini = (u.mini || 0) + n;
    else if (/natural|arak miswak/.test(p) && !/modern siwak(?! \+)/.test(p.replace(/natural arak miswak/, ''))) u.arak = (u.arak || 0) + n;
    else if (/modern|siwak/.test(p)) u.std = (u.std || 0) + n;
  }
  return u;
}

// ---------- source classification for Shopify orders ----------
function classifyShopify(n, influencerCodes = []) {
  const lv = n.customerJourneySummary && n.customerJourneySummary.lastVisit || {};
  const utm = lv.utmParameters || {};
  const us = (utm.source || '').toLowerCase(), um = (utm.medium || '').toLowerCase(), uc = utm.campaign || '';
  const ref = (lv.source || '').toLowerCase();
  const codes = (n.discountCodes || []).map(c => String(c).toLowerCase());
  const infl = influencerCodes.map(c => c.toLowerCase());
  const hitCode = codes.find(c => infl.includes(c));
  if (us.startsWith('inf-') || um === 'influencer' || hitCode) return { source: 'influencer', campaign: hitCode || us.replace(/^inf-/, '') || uc };
  const all = us + ' ' + ref;
  if (/meta|fb|facebook|ig|instagram/.test(us) && /ads|paid|cpc|sales|website/.test(us + ' ' + um)) return { source: 'meta_ads', campaign: uc };
  if (/tiktok/.test(all)) return { source: 'tiktok', campaign: uc };
  if (/google|youtube|bing/.test(all)) return { source: 'google', campaign: uc };
  if (/whatsapp|wa\.me/.test(all)) return { source: 'whatsapp', campaign: uc };
  if (/instagram|facebook|fb\.|social|threads|snapchat/.test(all)) return { source: 'social_store', campaign: uc };
  if (n.sourceName && n.sourceName !== 'web') return { source: 'phone', campaign: n.sourceName };
  return { source: 'store_direct', campaign: uc };
}
function statusFromShopify(n) {
  const tags = (n.tags || []).join(' ').toLowerCase();
  if (n.cancelledAt || n.displayFinancialStatus === 'VOIDED' || /cancel|الغاء|إلغاء/.test(tags)) return 'cancelled';
  if (n.displayFinancialStatus === 'REFUNDED') return 'returned';
  const f = n.displayFulfillmentStatus;
  if (f === 'FULFILLED') return 'shipped';
  if (f === 'IN_PROGRESS' || f === 'PARTIALLY_FULFILLED') return 'ready';
  if (/confirm/.test(tags)) return 'confirmed';
  if (/support|مشكل/.test(tags)) return 'problem';
  return 'new';
}

// ---------- legacy Google Sheet import ----------
const MONTHS_AR = { 'يناير': 1, 'فبراير': 2, 'مارس': 3, 'ابريل': 4, 'أبريل': 4, 'مايو': 5, 'يونيو': 6, 'يوليو': 7, 'اغسطس': 8, 'أغسطس': 8, 'سبتمبر': 9, 'اكتوبر': 10, 'أكتوبر': 10, 'نوفمبر': 11, 'ديسمبر': 12 };
function monthFromText(t) { for (const [k, v] of Object.entries(MONTHS_AR)) if (t.includes(k)) return v; return 0; }
const PRODUCT_RE = /عصري|عصرى|عصرس|ميني|مينى|اراك|أراك|الارك|ارك|طبيعي|طبعي|مسك|مقص|توزيع|حافظ|سواك|توله|بوكس/;
const PAYNOTE_RE = /دفع|متبق|كامل|مدفوع|محول|تحويل/;
const LEGACY_STATUS = { 'تم التسليم': 'delivered', 'مرتجع': 'returned', 'جاهزة للشحن': 'ready', 'قيد النقل': 'shipped', 'بها مشكلة': 'problem', 'غير موجود عند شركة الشحن': 'problem', 'ملغي': 'cancelled', 'لسه': 'new' };

function parseLegacyOrders(rows, opts = {}) {
  const year = opts.year || 2026;
  const defaultStatus = opts.defaultStatus || 'delivered';
  const out = new Map();
  const stats = { rows: 0, imported: 0, duplicates: 0, merged: 0, noDate: 0, noPhone: 0, unparsedItems: 0, skipped: 0 };
  let lastDate = null, section = 'main', sectionMonth = 0;
  for (let i = 1; i < rows.length; i++) {
    const r = (rows[i] || []).map(x => String(x ?? '').trim());
    const c = k => r[k] || '';
    const joined = r.slice(0, 13).join(' ');
    if (!joined.trim()) continue;
    if (/بالترتيب الجديد/.test(c(0))) { section = 'tail'; continue; }
    if (/^\s*(اجمالي|إجمالي)/.test(c(0)) || (/شهر/.test(c(0)) && !c(1))) {
      const m = monthFromText(c(0));
      if (m && !/اجمالي|إجمالي/.test(c(0))) sectionMonth = m;
      else if (m) sectionMonth = m === 12 ? 1 : m + 1;
      continue;
    }
    if (/توتال/.test(joined) && !c(1)) continue;
    if (!c(1) && !c(2) && !num(c(7))) { stats.skipped++; continue; }
    stats.rows++;
    let date = c(0) ? parseDM(c(0), year) : null;
    if (date) lastDate = date; else { date = lastDate; stats.noDate++; }
    if (!sectionMonth && date) sectionMonth = +date.slice(5, 7);
    const name = c(1).replace(/^~/, '').replace(/^\s*اسم\s+/, '').trim();
    const phone = normPhone(c(2));
    if (!phone) stats.noPhone++;
    const address = c(3);
    const cand = [c(4), c(5)];
    let itemsText = '';
    if (/^\d+$/.test(arDigits(c(5))) && PRODUCT_RE.test(c(4)) && !/\d/.test(arDigits(c(4)))) itemsText = arDigits(c(5)) + ' ' + c(4);
    else itemsText = cand.filter(x => x && PRODUCT_RE.test(x) && !(PAYNOTE_RE.test(x) && !PRODUCT_RE.test(x))).join(' + ');
    const payNote = cand.concat([c(6), c(9)]).find(x => x && PAYNOTE_RE.test(x) && !PRODUCT_RE.test(x)) || '';
    const units = parseUnits(itemsText);
    if (!units) stats.unparsedItems++;
    const value = num(c(7));
    let remaining = c(8) !== '' ? num(c(8)) : null;
    const mRem = arDigits(payNote).match(/متبق[ىي]?\s*(\d+)/);
    if (remaining == null && mRem) remaining = +mRem[1];
    let pay = 'cod';
    if (/محفظ/.test(c(6))) pay = 'wallet';
    else if (/انستا/.test(c(6))) pay = 'instapay';
    if (/دفع كامل/.test(payNote)) { pay = pay === 'cod' ? 'instapay' : pay; if (remaining == null) remaining = 0; }
    let status = LEGACY_STATUS[c(12)] || LEGACY_STATUS[c(9)] || (c(9) === 'مرتجع' ? 'returned' : null);
    let key = (phone || name) + '|' + date + '|' + value;
    let dupNote = '';
    if (out.has(key)) {
      const ex = out.get(key);
      if (section === 'tail' || status) { if (status) ex.status = status; if (c(28)) ex.ref = c(28); stats.merged++; continue; }
      // same customer/date/amount twice in the main list: keep it (the sheet counts it) but flag it
      let k = 2; while (out.has(key + '#' + k)) k++;
      key = key + '#' + k; dupNote = 'مكرر محتمل في الشيت — راجعه'; stats.duplicates++;
    }
    const sub = value;
    const order = {
      num: 'L-' + hashStr(key).slice(0, 6).toUpperCase(),
      date: date || `${year}-${pad2(sectionMonth || 1)}-01`,
      customer: name, phone, address, gov: normalizeGov(address),
      itemsText: itemsText || cand.filter(Boolean).join(' | '),
      units: units || {},
      subtotal: sub, shipping: 0, discount: 0, total: sub,
      paid: remaining != null ? Math.max(0, sub - remaining) : (pay === 'cod' ? 0 : sub),
      remaining: remaining != null ? remaining : (pay === 'cod' ? sub : 0),
      pay, source: 'legacy', campaign: '', status: status || defaultStatus,
      notes: [dupNote, payNote, c(9) && !LEGACY_STATUS[c(9)] ? c(9) : ''].filter(Boolean).join(' — '),
      ref: c(28) || '', origin: 'import',
    };
    // the sheet's own accounting month = the section the row sits in (so monthly totals match the sheet)
    const dm = order.date ? +order.date.slice(5, 7) : 0;
    const useSection = section === 'main' && sectionMonth && (!dm || Math.abs(sectionMonth - dm) <= 1);
    order.month = useSection ? `${year}-${pad2(sectionMonth)}` : monthOf(order.date);
    out.set(key, order);
  }
  const orders = [...out.entries()].map(([key, o]) => ({ id: 'lg-' + hashStr(key), ...o }));
  stats.imported = orders.length;
  return { orders, stats };
}

function guessExpenseCat(reason) {
  const t = reason || '';
  if (/تحويل (ال[يى]|إل[يى]|ل)\s*فرع السعود|فرع السعودي/.test(t)) return 'transfer_ksa';
  if (/تحويل شخصي|تحويل ال[يى] محمد|سحب/.test(t)) return 'owner';
  if (/مستحقات/.test(t)) return 'branch_fee';
  if (/مرتب|موديريتور|موديتور/.test(t)) return 'salaries';
  if (/اوردر مدفوع من المحفظ/.test(t)) return 'wallet';
  if (/رسوم مرتجع/.test(t)) return 'returns_fee';
  if (/اعلان|إعلان|فيديو|مونتاج|ديبوزيت|ديبوريت|مسابقة/.test(t)) return 'ads_influencer';
  if (/ميتا|فيسبوك|ممول|meta/i.test(t)) return 'ads_meta';
  if (/فلاير|بابلز|اكياس|أكياس|ستريتش|تغليف|باكيج|شطرطون|شنط|ورق حراري|حامل/.test(t)) return 'packaging';
  if (/رسوم التحويل لشركة الشحن|بوليص|شحن/.test(t)) return 'shipping';
  if (/طباع|مطبوع|باطن الارض|المطبع|تولات|ثلاثي ابعاد|عينات/.test(t)) return 'printing';
  if (/اوبر|أوبر|المطار|مواصلات/.test(t)) return 'transport';
  if (/اشتراك|confirm|شوبيفاي|shopify/i.test(t)) return 'software';
  if (/خط|فودافون|اتصالات|تليفون/.test(t)) return 'telecom';
  if (/عربون|شراء|الاراك|الأراك/.test(t)) return 'stock';
  return 'other';
}

function parseLegacyExpenses(rows, opts = {}) {
  const year = opts.year || 2026;
  let curMonth = 0;
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const r = (rows[i] || []).map(x => String(x ?? '').trim());
    const amtRaw = r[0] || '', reason = r[1] || '';
    const hm = monthFromText(amtRaw + ' ' + reason);
    if (/اجمالي|إجمالي/.test(reason) || /اجمالي|إجمالي/.test(amtRaw)) { if (hm) curMonth = hm === 12 ? 1 : hm + 1; continue; }
    if (i === 0 || (hm && !reason) || (!num(amtRaw) && hm)) { if (hm) curMonth = hm; continue; }
    const amount = num(amtRaw);
    if (!amount || !reason) continue;
    const dateCell = [r[2], r[3], r[4]].find(x => x && parseDM(x, year));
    let date = dateCell ? parseDM(dateCell, year) : null;
    if (!date) date = `${year}-${pad2(curMonth || 1)}-01`;
    const dm = +date.slice(5, 7);
    const month = curMonth && Math.abs(curMonth - dm) <= 1 ? `${year}-${pad2(curMonth)}` : monthOf(date);
    out.push({ id: 'lx-' + hashStr(i + '|' + amtRaw + '|' + reason + '|' + date), date, month, amount, cat: guessExpenseCat(reason), note: reason, origin: 'import' });
  }
  return out;
}

function parseLegacyStock(rows) {
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const r = (rows[i] || []).map(x => String(x ?? '').trim());
    const ref = r[1];
    if (!/^R\s*\d+/i.test(ref || '')) continue;
    const qty = num(r[2]);
    if (!qty) continue;
    out.push({ id: 'ls-' + hashStr(ref + '|' + i), date: parseDM(r[0], 2026) || '', item: 'arak_stick', ref: ref.replace(/\s+/g, ' '), qty, damaged: num(r[3]), cost: 0, note: /mini/i.test(ref) ? 'ربطة ميني' : (r[0] && !parseDM(r[0], 2026) ? r[0] : ''), origin: 'import' });
  }
  return out;
}

function parseLegacyGifts(rows) {
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const r = (rows[i] || []).map(x => String(x ?? '').trim());
    const item = r[0], qty = r[1], reason = r[2], rec = r[3];
    if (!item && !qty) continue;
    const units = parseUnits((qty ? arDigits(qty) + ' ' : '') + item) || parseUnits(item) || {};
    out.push({ id: 'lgf-' + hashStr(i + '|' + item + '|' + reason), date: '', month: '', units, itemsText: [qty, item].filter(Boolean).join(' '), reason, recipient: rec || (reason || '').replace(/^(اعلان|هديه|هدية)\s*(التاني|الثاني)?\s*/, ''), cost: 0, origin: 'import' });
  }
  return out;
}

function parseLegacyReturns(rows, year = 2026) {
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const r = (rows[i] || []).map(x => String(x ?? '').trim());
    if (!r[1]) continue;
    out.push({ date: parseDM(r[0], year) || '', customer: r[1], phone: normPhone(r[2]), address: r[3], itemsText: r[4], fee: num(r[5]) });
  }
  return out;
}

function parseLegacySummary(rows, year = 2026) {
  const out = [];
  for (const r0 of rows) {
    const r = (r0 || []).map(x => String(x ?? '').trim());
    const m = monthFromText(r[0] || '');
    if (!m || /اجمالي|إجمالي|رصيد/.test(r[0])) continue;
    out.push({ month: `${year}-${pad2(m)}`, orders: num(r[1]), sales: num(r[2]), expenses: num(r[6] || r[4]), net: num(r[7]), commission: num(r[8]) });
  }
  return out;
}


// ---------- courier (Power Express) export ----------
function normName(n) {
  return arDigits(n || '').toLowerCase().replace(/[ًٌٍَُِّْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\b(ال)/g, '').replace(/\s+/g, ' ').trim();
}
function nameScore(a, b) {
  const x = normName(a), y = normName(b);
  if (!x || !y) return 0;
  if (x === y) return 3;
  const tx = x.split(' '), ty = y.split(' ');
  if (tx.length > 1 && ty.length > 1 && tx[0] === ty[0] && tx[1] === ty[1]) return 2.5;
  if (x.replace(/\s/g, '') === y.replace(/\s/g, '')) return 3;
  if (tx[0] === ty[0] && tx[0].length >= 3) return 1.5;
  const common = tx.filter(t => t.length >= 3 && ty.includes(t)).length;
  return common >= 2 ? 2 : common ? 1 : 0;
}
function courierStatus(raw, abnormal) {
  const t = (raw || '') + ' ' + (abnormal || '');
  if (/تم التسليم|سلمت|delivered/i.test(raw)) return 'delivered';
  if (/مرتجع|ارجاع|إرجاع|returned|return/i.test(raw)) return 'returned';
  if (/ملغ|cancel/i.test(raw)) return 'cancelled';
  if (/مشكل|غير موجود|مؤجل|رفض|exception|abnormal/i.test(t) && !/تم التسليم/.test(raw)) return 'problem';
  if (/جاهز/.test(raw)) return 'ready';
  if (/قيد|نقل|الطريق|مندوب|خرج|استلام|شحن|transit|picked|out for/i.test(raw)) return 'shipped';
  return null;
}
function parseCourierExport(rows) {
  const hi = rows.findIndex(r => (r || []).some(c => /رقم التتبع|الحالة/.test(String(c))));
  if (hi < 0) return [];
  const H = rows[hi].map(c => String(c).trim());
  const col = re => H.findIndex(h => re.test(h));
  const ci = { ref: col(/مرجع/), shp: col(/رقم الشحنة/), cod: col(/قيمة التحصيل|التحصيل/), trk: col(/رقم التتبع|tracking/i), st: col(/^الحالة$|status/i), addr: col(/العنوان/), name: col(/اسم المستلم|المستلم|الاسم/), abn: col(/رسالة الحالة غير الطبيعية|غير الطبيعية/), created: col(/تاريخ الإنشاء/), delivered: col(/تاريخ التسليم/), returned: col(/تاريخ الإرجاع/), phone: col(/موبايل|هاتف|تليفون|phone|mobile/i), net: col(/الصافي/) };
  const g = (r, k) => ci[k] >= 0 ? String(r[ci[k]] ?? '').trim() : '';
  const out = [];
  for (const r of rows.slice(hi + 1)) {
    if (!r || !g(r, 'trk') && !g(r, 'shp')) continue;
    const created = g(r, 'created').slice(0, 10);
    out.push({ ref: g(r, 'ref'), shp: g(r, 'shp'), tracking: g(r, 'trk'), cod: num(g(r, 'cod')), statusRaw: g(r, 'st'), abnormal: g(r, 'abn'), name: g(r, 'name'), address: g(r, 'addr'), phone: normPhone(g(r, 'phone')), created, deliveredAt: g(r, 'delivered').slice(0, 10), returnedAt: g(r, 'returned').slice(0, 10), net: num(g(r, 'net')), status: courierStatus(g(r, 'st'), g(r, 'abn')), gov: normalizeGov(g(r, 'addr')) });
  }
  return out;
}
// match shipments to orders: tracking → phone → name+amount+date
function matchShipments(ships, orders) {
  const byTrk = new Map(); const byPhone = new Map();
  for (const o of orders) { if (o.tracking) byTrk.set(o.tracking, o); if (o.phone) { const a = byPhone.get(o.phone) || []; a.push(o); byPhone.set(o.phone, a); } }
  const used = new Set(); const res = [];
  const days = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 86400000);
  const sorted = ships.slice().sort((a, b) => (a.created || '').localeCompare(b.created || ''));
  for (const s of sorted) {
    let hit = s.tracking && byTrk.get(s.tracking), how = hit ? 'tracking' : '';
    if (!hit && s.phone) { const c = (byPhone.get(s.phone) || []).filter(o => !used.has(o.id) && o.status !== 'cancelled' && (!s.created || (days(s.created, o.date) >= -1 && days(s.created, o.date) <= 15))); c.sort((a, b) => Math.abs(days(s.created, a.date)) - Math.abs(days(s.created, b.date))); hit = c[0]; how = hit ? 'phone' : ''; }
    if (!hit) {
      let best = null, bs = 0;
      for (const o of orders) {
        if (used.has(o.id) || o.status === 'cancelled' || (o.tracking && o.tracking !== s.tracking)) continue;
        const d = s.created && o.date ? days(s.created, o.date) : 0;
        if (d < -1 || d > 15) continue;
        const ns = nameScore(s.name, o.customer); if (ns < 1) continue;
        const amt = s.cod && [o.total, o.remaining, o.subtotal].some(v => Math.abs(num(v) - s.cod) < 1) ? 2 : 0;
        const gov = s.gov && o.gov && s.gov === o.gov ? 0.5 : 0;
        const sc = ns + amt + gov - Math.abs(d) * 0.05;
        if ((ns >= 2 || (ns >= 1 && amt)) && sc > bs) { bs = sc; best = o; }
      }
      hit = best; how = hit ? 'name' : '';
    }
    if (hit) used.add(hit.id);
    res.push({ ship: s, order: hit || null, how });
  }
  return res;
}

// ---------- reporting ----------
function isPendingDelivery(o) { return !!(o && o.pendingDelivery) && !['delivered', 'returned', 'cancelled'].includes(o.status); }
function orderRevenue(o) { return Math.max(0, num(o.subtotal) - num(o.discount)); }
function monthReport(orders, expenses, settings) {
  const pct = num(settings.commissionPct) / 100;
  const costs = settings.unitCosts || {};
  const r = { pending: 0, pendingValue: 0, orders: 0, cancelled: 0, returned: 0, delivered: 0, gross: 0, returnsValue: 0, net: 0, shipping: 0, cogs: 0, opex: 0, byCat: {}, below: {}, commission: 0, profit: 0, bySource: {} };
  for (const o of orders) {
    if (o.status === 'cancelled') { r.cancelled++; continue; }
    if (isPendingDelivery(o)) { r.pending++; r.pendingValue += num(o.remaining != null ? o.remaining : o.total); continue; }
    r.orders++;
    const rev = orderRevenue(o);
    r.gross += rev;
    if (o.status === 'returned') { r.returned++; r.returnsValue += rev; }
    else {
      r.shipping += num(o.shipping);
      if (o.status === 'delivered') r.delivered++;
      const s = o.source || 'other';
      r.bySource[s] = r.bySource[s] || { orders: 0, revenue: 0 };
      r.bySource[s].orders++; r.bySource[s].revenue += rev;
    }
    const cons = consumption(o.units, { returned: o.status === 'returned' });
    for (const [k, q] of Object.entries(cons)) r.cogs += q * num(costs[k]);
  }
  r.net = r.gross - r.returnsValue;
  for (const e of expenses) {
    const a = num(e.amount);
    if (BELOW_LINE.has(e.cat)) r.below[e.cat] = (r.below[e.cat] || 0) + a;
    else { r.byCat[e.cat] = (r.byCat[e.cat] || 0) + a; r.opex += a; }
  }
  r.commission = r.net * pct;
  r.profit = r.net - r.cogs - r.opex - r.commission;
  r.ads = (r.byCat.ads_meta || 0) + (r.byCat.ads_influencer || 0);
  r.roas = r.ads ? r.net / r.ads : 0;
  r.returnRate = r.orders ? r.returned / r.orders : 0;
  r.aov = r.orders ? r.gross / r.orders : 0;
  return r;
}

if (false) module.exports = { parseUnits, parseDM, normPhone, normalizeGov, parseLegacyOrders, parseLegacyExpenses, parseLegacyStock, parseLegacyGifts, parseLegacyReturns, parseLegacySummary, parseCourierExport, matchShipments, courierStatus, nameScore, unitsFromTitle, classifyShopify, statusFromShopify, monthReport, consumption, guessExpenseCat, unitsText };

const DEFAULT_SETTINGS = {
  commissionPct: 20, startMonth: '2026-05', legacyYear: 2026,
  unitCosts: {}, lowStock: { holder_std: 50, holder_mini: 50, arak_stick: 200, musk: 10, sc: 5, scm: 10, box: 5 },
  couriers: ['بوسطة', 'أرامكس', 'J&T', 'مندوب خاص'], influencerCodes: [], storeUrl: 'https://modernsiwak.co',
  autoSync: true,
};
const OPS = {
  start: '2026-12-01',
  agents: { hossam: 'حسام', new: 'نيو' },
  depMethods: { vodafone: 'فودافون كاش / محفظة', instapay: 'إنستاباي' },
  bStatus: { new: 'جديد', out: 'مع المندوب', delivered: 'اتسلّم', returned: 'مرتجع', postponed: 'مؤجل', cancelled: 'ملغي' },
  stages: [
    ['confirm', 'محتاج تأكيد'], ['deposit', 'مستني عربون'], ['ready', 'جاهز للشحن'],
    ['out', 'مع المندوب / الشحن'], ['delivered', 'اتسلّم'], ['returned', 'مرتجع'], ['cancelled', 'ملغي'],
  ],
};
const ORDER_Q = `query($first:Int!,$after:String,$q:String){ orders(first:$first, after:$after, sortKey:UPDATED_AT, reverse:false, query:$q){ pageInfo{hasNextPage endCursor} nodes{ id name createdAt updatedAt sourceName displayFinancialStatus displayFulfillmentStatus cancelledAt tags note phone discountCodes paymentGatewayNames customerJourneySummary{ lastVisit{ source utmParameters{source medium campaign} } } subtotalPriceSet{shopMoney{amount}} totalPriceSet{shopMoney{amount}} totalShippingPriceSet{shopMoney{amount}} totalDiscountsSet{shopMoney{amount}} shippingAddress{ name phone address1 address2 city province } customer{ displayName defaultPhoneNumber{ phoneNumber } } lineItems(first:30){ nodes{ title quantity originalUnitPriceSet{shopMoney{amount}} } } } } }`;
function extractPayload(res) {
  let p = res && res.payload;
  if (p && typeof p === 'object' && p.data) return p;
  const texts = [];
  if (typeof p === 'string') texts.push(p);
  for (const c of (res && res.content) || []) if (c.type === 'text') texts.push(c.text);
  for (const t of texts) { const i = t.indexOf('{"data"'); if (i >= 0) { try { return JSON.parse(t.slice(i)); } catch {} } }
  if (p && typeof p === 'object' && p.orders) return { data: p };
  return null;
}

function productBySku(sku) { return S.products.find(p => p.sku === sku); }

function productByTitle(title) {
  const t = (title || '').trim().toLowerCase();
  return S.products.find(p => (p.shopifyTitle || '').toLowerCase() === t || (p.name || '').toLowerCase() === t);
}

function unitsForLines(lines) {
  let u = {};
  for (const l of lines || []) {
    const p = l.sku ? productBySku(l.sku) : productByTitle(l.title);
    const pu = p && p.units && Object.keys(p.units).length ? p.units : unitsFromTitle(l.title || (p && p.shopifyTitle) || '');
    u = addUnits(u, pu, num(l.qty) || 1);
  }
  return u;
}

function mapShopifyOrder(n, existing) {
  const ship = n.shippingAddress || {};
  const items = ((n.lineItems && n.lineItems.nodes) || []).map(li => { const p = productByTitle(li.title); return { sku: p ? p.sku : '', title: li.title, qty: li.quantity, price: num(li.originalUnitPriceSet && li.originalUnitPriceSet.shopMoney.amount) }; });
  const units = unitsForLines(items);
  const cls = classifyShopify(n, S.settings.influencerCodes || []);
  const shopStatus = statusFromShopify(n);
  const date = cairoDate(n.createdAt);
  const lineSum = items.reduce((s, i) => s + num(i.qty) * num(i.price), 0);
  const subtotal = lineSum || num(n.subtotalPriceSet && n.subtotalPriceSet.shopMoney.amount);
  const shipping = num(n.totalShippingPriceSet && n.totalShippingPriceSet.shopMoney.amount);
  const discount = num(n.totalDiscountsSet && n.totalDiscountsSet.shopMoney.amount);
  const total = num(n.totalPriceSet && n.totalPriceSet.shopMoney.amount);
  const gw = (n.paymentGatewayNames || []).join(' ').toLowerCase();
  const pay = /cash on delivery|cod/.test(gw) || !gw ? 'cod' : /wallet|محفظ/.test(gw) ? 'wallet' : /insta/.test(gw) ? 'instapay' : 'card';
  const address = [ship.address1, ship.address2, ship.city].filter(Boolean).join('، ');
  let status = shopStatus;
  if (existing) {
    if (shopStatus === 'cancelled') status = 'cancelled';
    else if (existing.statusLocked || (STATUS_RANK[existing.status] || 0) >= (STATUS_RANK[shopStatus] || 0)) status = existing.status;
  }
  const doc = {
    num: n.name, shopifyId: n.id, origin: 'shopify', date, month: monthOf(date), ts: Date.parse(n.createdAt) || 0,
    customer: ship.name || (n.customer && n.customer.displayName) || '', phone: normPhone(ship.phone || n.phone || (n.customer && n.customer.defaultPhoneNumber && n.customer.defaultPhoneNumber.phoneNumber) || ''),
    address, gov: normalizeGov(ship.city, ship.address1, ship.address2, ship.province), shopifyProvince: ship.province || '',
    items, units, itemsText: items.map(i => `${i.qty} × ${i.title}`).join(' + '),
    subtotal, shipping, discount, total, pay, paid: pay === 'cod' ? 0 : total, remaining: pay === 'cod' ? total : 0,
    status, shopifyStatus: shopStatus, shopifyTags: (n.tags || []).join(', '), discountCodes: n.discountCodes || [],
    source: existing && existing.sourceLocked ? existing.source : cls.source, campaign: existing && existing.sourceLocked ? existing.campaign : (cls.campaign || ''),
    shopifyUpdatedAt: n.updatedAt, updatedAt: Date.now(),
  };
  if (existing) for (const k of ['courier', 'tracking', 'notes', 'returnReason', 'statusLocked', 'sourceLocked', 'opsConfirmed', 'confirmedAt', 'confirmedBy', 'depositNeeded', 'deposit', 'dispatch', 'sheetDone', 'shopifyTodo', 'opsNote', 'shopNote', 'shopPushErr', 'shopPushPending', 'pendingDelivery', 'deliveredAt', 'returnDate', 'closedAt']) if (existing[k] != null) doc[k] = existing[k];
  if (n.note && !(existing && existing.notes)) doc.notes = n.note;
  if (existing && existing.deposit) { doc.paid = num(existing.deposit.amount); doc.remaining = Math.max(0, total - doc.paid); }
  if (existing && existing.dispatch && !['cancelled'].includes(shopStatus) && STATUS_RANK[doc.status] < STATUS_RANK.shipped) doc.status = existing.status;
  return doc;
}

const isCairoGiza = o => /القاهرة|الجيزة/.test(o.gov || '') || /القاهر|الجيز|cairo|giza|اكتوبر|أكتوبر|زايد|التجمع|مدينة نصر|المعادي|فيصل|الهرم|المهندسين|الدقي|العجوزة|حلوان|العبور|الشروق|الرحاب|مدينتي/i.test(o.address || '');
const hasLatin = s => /[a-zA-Z]{3,}/.test(s || '');
const depositOf = o => num(o.deposit && o.deposit.amount);
function opsCod(o, extraDiscount = 0) {
  if (o.pay && o.pay !== 'cod' && num(o.paid) >= num(o.total)) return 0;
  return Math.max(0, Math.ceil(num(o.total) - depositOf(o) - num(extraDiscount) - 1e-9));
}

function opsStage(o) {
  if (o.status === 'cancelled') return 'cancelled';
  if (o.status === 'delivered') return 'delivered';
  if (o.status === 'returned') return 'returned';
  if (o.dispatch) return 'out';
  if (o.shopifyStatus === 'shipped' || o.status === 'shipped') return 'out';
  if (!o.opsConfirmed) return 'confirm';
  if (o.depositNeeded && !depositOf(o)) return 'deposit';
  return 'ready';
}

S.settings = { ...DEFAULT_SETTINGS };
export { DEFAULT_SETTINGS, OPS, ORDER_Q, mapShopifyOrder, isCairoGiza, hasLatin, depositOf, opsCod, opsStage, unitsText, normPhone, phoneValid, num, normalizeGov, cairoDate, STATUS_RANK, courierStatus };
