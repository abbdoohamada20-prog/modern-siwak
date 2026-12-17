/* =====================================================================
 * إضافات نسخة السيرفر:
 *  - مزامنة باور تلقائي من الـ API (حالات + أرقام J&T) بدل رفع الملف
 *  - أي تعديل في شوبيفاي يوصل فوراً (ويب هوك)
 *  - أول تشغيل: يبدأ من ديسمبر ويسحب أوردرات شوبيفاي لوحده
 *  - المندوب يشوف شاشته بس + زرار خروج
 * ===================================================================== */
(function () {
  const ME = window.MS_ME;

  // ---------- واجهة: زرار خروج + اسم المستخدم ----------
  const ROLE_AR = { admin: 'أدمن', manager: 'مدير', viewer: 'عرض', courier: 'مندوب' };
  function decorateNav() {
    const end = document.querySelector('.nav-end'); if (!end || document.getElementById('msOut')) return;
    const av = end.querySelector('.avatar'); if (av) { av.textContent = (ME.name || '؟').trim().charAt(0); av.title = `${ME.name} · ${ROLE_AR[ME.role] || ''}`; }
    const b = document.createElement('button'); b.className = 'btn sm'; b.id = 'msOut'; b.type = 'button'; b.textContent = 'خروج';
    b.onclick = () => { if (confirm('تسجيل خروج؟')) window.msLogout(); };
    end.appendChild(b);
  }

  // ---------- باور: سحب الحالات من الـ API ----------
  const PW = { busy: false, last: Number(localStorage.getItem('ms.pwLast') || 0) };
  async function powerApplyShips(ships, { silent } = {}) {
    const outs = opsOrders().filter(o => o.dispatch && o.dispatch.carrier === 'power');
    const res = { upd: [], del: [], ret: [], none: 0 };
    for (const s of ships) {
      const refs = [s.ref, s.shp].filter(Boolean).map(x => String(x).toUpperCase());
      const o = outs.find(o => refs.includes(String(o.dispatch.powerRef || '').toUpperCase()))
        || outs.find(o => !o.dispatch.powerRef && s.phone && o.phone === s.phone && String(s.notes || '').includes(String(o.num || '').replace('#', '')));
      if (!o) { res.none++; continue; }
      const st = courierStatus(s.statusRaw, s.abnormal);
      const changed = (o.dispatch.powerStatus || '') !== (s.statusRaw || '') || (!o.dispatch.jt && s.tracking) || !o.dispatch.powerRef;
      if (changed) res.upd.push({ o, s, st });
      if (st === 'delivered' && o.status !== 'delivered') res.del.push(o);
      if (st === 'returned' && o.status !== 'returned') res.ret.push(o);
    }
    if (!silent && (res.del.length || res.ret.length) && !confirm(`باور: ${ships.length} شحنة\nهيتحدّث ${res.upd.length}\nاتسلّم: ${res.del.length} · مرتجع: ${res.ret.length}\n\nأقفل المتسلّم والمرتجع؟`)) return res;
    for (const { o, s, st } of res.upd) {
      await writeDoc('orders/' + o.id, {
        dispatch: { ...o.dispatch, powerStatus: s.statusRaw || '', powerStatusAt: Date.now(), jt: o.dispatch.jt || (s.tracking && /^J/i.test(s.tracking) ? s.tracking : ''), powerRef: o.dispatch.powerRef || s.ref || s.shp || '' },
        shipStatusRaw: s.statusRaw || '', shipAbnormal: st === 'problem' ? (s.abnormal || s.statusRaw) : null, updatedAt: Date.now(),
      }, 'update');
    }
    // في الوضع التلقائي: بنحدّث الحالات بس، والقفل (تسليم/مرتجع) بيحتاج ضغطة منك
    if (!silent) {
      for (const o of res.del) await _opsClose(S.orders.get(o.id) || o, 'delivered', true);
      for (const o of res.ret) await _opsClose(S.orders.get(o.id) || o, 'returned', true);
    }
    S.pwPending = silent ? { del: res.del.length, ret: res.ret.length } : null;
    return res;
  }
  async function powerSync(manual) {
    if (PW.busy || !['admin', 'manager'].includes(ME.role)) return;
    PW.busy = true; if (manual) toast('بسحب حالات باور…');
    try {
      const since = opsSettings().start;
      const r = await window.msFn('power', { action: 'sync', since });
      const res = await powerApplyShips(r.ships || [], { silent: !manual });
      PW.last = Date.now(); localStorage.setItem('ms.pwLast', String(PW.last));
      if (manual) { audit('power-api', '', 'power', `${res.upd.length} اتحدّث · ${res.del.length} اتسلّم · ${res.ret.length} مرتجع`); toast(`باور: اتحدّث ${res.upd.length} — اتسلّم ${res.del.length} — مرتجع ${res.ret.length}`, 5000); }
    } catch (e) { if (manual) toast('باور: ' + (e.message || e.code), 6000); else console.warn('power sync', e); }
    PW.busy = false; scheduleRender();
  }
  window.powerSync = powerSync;

  const baseOps = OPS_VIEWS.ops;
  OPS_VIEWS.ops = function () {
    const ago = PW.last ? Math.round((Date.now() - PW.last) / 60e3) : null;
    const p = S.pwPending && (S.pwPending.del || S.pwPending.ret) ? `<span class="pill st-ready">باور: ${S.pwPending.del} اتسلّم و${S.pwPending.ret} مرتجع مستنيين قفل — دوس "حدّث من باور"</span>` : '';
    const bar = ['admin', 'manager'].includes(ME.role) ? `<div class="row" style="gap:8px;margin-bottom:8px;flex-wrap:wrap"><button class="btn sm pri" id="pwApi">حدّث من باور</button><span class="small muted">${ago == null ? 'لسه ما اتسحبش' : `آخر تحديث من ${ago} دقيقة`}</span>${p}</div>` : '';
    return bar + baseOps();
  };
  const baseAr = afterRender.ops;
  afterRender.ops = () => { baseAr && baseAr(); const b = document.getElementById('pwApi'); if (b) b.onclick = () => powerSync(true); };


  // ---------- شاشة الـ Agent ----------
  const AG = { tasks: [], pays: [], cfg: null, status: null, busy: false, reports: [] };
  const T_LABEL = { receipt: 'صورة تحويل مرفوضة', power_problem: 'مشكلة في باور', payment: 'تحويل مش متطابق', refused: 'العميل رفض', no_deposit: 'مفيش عربون', bad_phone: 'رقم غلط', bad_address: 'عنوان ناقص', duplicate: 'مكرر', latin_address: 'عنوان إنجليزي', no_gov: 'محافظة مش معروفة', ship_error: 'فشل الشحن', power_city: 'مدينة باور متخمّنة' };
  const fmtT = t => t ? new Date(t).toLocaleString('ar-EG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
  TITLES.agentq = 'الـ Agent (العربون والشحن التلقائي)';
  OPS_VIEWS.agentq = function () {
    if (!['admin', 'manager'].includes(ME.role)) return '<div class="card">مش متاح</div>';
    const c = AG.cfg || {}, st = AG.status || {};
    const open = AG.tasks.filter(t => t.status === 'open').sort((a, b) => b.at - a.at);
    const pays = AG.pays.filter(p => p.status !== 'ignored').sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 40);
    const payPill = p => p.status === 'matched' ? `<span class="pill st-delivered">اتسجل على ${esc(p.num || '')}</span>` : p.status === 'unmatched' ? '<span class="pill st-problem">مش متطابق</span>' : '<span class="pill">جديد</span>';
    return `<div class="card" style="margin-bottom:12px"><div class="row" style="gap:10px;flex-wrap:wrap;align-items:center">
        <b>${c.enabled ? '🟢 الـ Agent شغال' : '⚪ الـ Agent واقف'}</b>
        <button class="btn sm ${c.enabled ? '' : 'pri'}" id="agToggle">${c.enabled ? 'وقّفه' : 'شغّله'}</button>
        <button class="btn sm" id="agRun" ${AG.busy ? 'disabled' : ''}>${AG.busy ? 'شغال…' : 'شغّله دلوقتي'}</button>
        <span class="small muted">آخر دورة: ${fmtT(st.lastTick)} ${st.synced != null ? `· اتسحب ${st.synced} من شوبيفاي` : ''} ${st.syncErr ? `· <span style="color:#b42318">${esc(st.syncErr)}</span>` : ''}</span>
      </div>
      <div class="sub" style="margin-top:8px">بيمشّي الأوردرات اللي اتعملت بعد ${fmtT(c.since)} بس. القاهرة والجيزة ← فابريزيو (الجيزة وزايد وأكتوبر لحسام، الباقي لنيو) بعربون أو من غيره بعد ${c.cgWaitMin ?? 60} دقيقة من التأكيد. المحافظات ← باور بعد العربون بس.</div>
      <div class="form" style="margin-top:10px">
        <label>رقم فودافون كاش<input id="agWallet" class="ltr" value="${esc(c.wallet || '')}"></label>
        <label>عنوان إنستاباي<input id="agIpa" class="ltr" value="${esc(c.instapay || '')}" placeholder="name@instapay"></label>
        <label>العربون<input id="agDep" type="number" value="${c.depositAmount ?? 100}"></label>
        <label>انتظار القاهرة/الجيزة (دقيقة)<input id="agCg" type="number" value="${c.cgWaitMin ?? 60}"></label>
        <label>تنبيه المحافظات بعد (ساعة)<input id="agGov" type="number" value="${c.govWaitHours ?? 24}"></label>
        <label style="align-self:end"><button class="btn sm" id="agSave">حفظ</button></label>
      </div>
      <div class="small muted" style="margin-top:6px">لينك الدفع للعميل: <span class="ltr">${esc(location.origin + location.pathname.replace(/[^/]*$/, ''))}pay.html?o={رقم الأوردر}</span></div>
    </div>
    <div class="card" style="margin-bottom:12px"><h3>محتاج قرارك (${open.length})</h3>
      ${open.length ? `<table class="tbl"><thead><tr><th>النوع</th><th>الأوردر</th><th>السبب</th><th>من</th><th></th></tr></thead><tbody>${open.map(t => `<tr>
        <td><span class="pill st-ready">${esc(T_LABEL[t.type] || t.type)}</span></td>
        <td>${t.orderId ? `<a href="#ops" data-agord="${esc(t.orderId)}">${esc(t.num)}</a> ${esc(t.customer || '')}` : '—'}</td>
        <td>${esc(t.reason)}</td><td class="small">${fmtT(t.at)}</td>
        <td class="row" style="gap:6px">${t.shotId ? `<a class="btn sm" href="/_blob/${encodeURIComponent(t.shotId)}">الصورة</a>` : ''}${t.type === 'receipt' ? `<button class="btn sm pri" data-agappr="${esc(t.orderId)}">اعتمده</button>` : ''}${t.type === 'payment' ? `<button class="btn sm pri" data-agassign="${esc(t.payId)}">سجّله على أوردر</button>` : ''}
          ${['ship_error', 'bad_phone', 'bad_address', 'duplicate', 'latin_address', 'no_gov', 'no_deposit'].includes(t.type) && t.orderId ? `<button class="btn sm" data-agretry="${esc(t.id)}">صلّحته — جرّب تاني</button>` : ''}
          <button class="btn sm" data-agdone="${esc(t.id)}">تم</button></td></tr>`).join('')}</tbody></table>` : '<div class="muted small">مفيش حاجة مستنياك 👌</div>'}
    </div>
    <div class="card" style="margin-bottom:12px"><div class="row"><h3 style="margin:0">التقرير اليومي</h3><span class="spacer"></span><button class="btn sm" data-agrep="">اعمل تقرير النهارده دلوقتي</button></div>
      ${AG.reports.length ? AG.reports.slice(0, 7).map(r => `<details ${r.id === AG.reports[0].id ? 'open' : ''} style="margin-top:8px"><summary><b>${esc(r.id)}</b> · اتشحن ${(r.fabHossam || 0) + (r.fabNew || 0) + (r.power || 0)} · اتسلّم ${r.delivered || 0}</summary><pre style="white-space:pre-wrap;font-family:inherit;margin:8px 0 0">${esc(r.text || '')}</pre></details>`).join('') : '<div class="muted small" style="margin-top:6px">لسه مفيش تقارير — بيتعمل لوحده كل يوم ١١:٤٥ بالليل</div>'}
    </div>
    <div class="card"><h3>التحويلات اللي وصلت</h3>
      ${pays.length ? `<table class="tbl"><thead><tr><th>الوقت</th><th>النوع</th><th>المبلغ</th><th>من</th><th>رقم العملية</th><th>الحالة</th></tr></thead><tbody>${pays.map(p => `<tr><td class="small">${fmtT(p.at)}</td><td>${p.kind === 'instapay' ? 'إنستاباي' : 'فودافون كاش'}</td><td><b>${money(p.amount)}</b></td><td class="ltr">${esc(p.from || p.name || '—')}</td><td class="ltr small">${esc(p.ref || '')}</td><td>${payPill(p)}</td></tr>`).join('')}</tbody></table>` : '<div class="muted small">لسه مفيش رسايل وصلت من موبايل المحفظة</div>'}
    </div>`;
  };
  const agentFn = async (body) => { AG.busy = true; scheduleRender(); try { return await window.msFn('agent', body); } finally { AG.busy = false; scheduleRender(); } };
  afterRender.agentq = () => {
    const b = id => document.getElementById(id);
    if (b('agToggle')) b('agToggle').onclick = async () => { await writeDoc('config/agent', { enabled: !AG.cfg.enabled, ...(AG.cfg.enabled ? {} : { since: AG.cfg.since || Date.now() }) }, 'update'); audit('agent', '', 'edit', AG.cfg.enabled ? 'وقّف الـ Agent' : 'شغّل الـ Agent'); };
    if (b('agRun')) b('agRun').onclick = async () => { try { const r = await agentFn({ action: 'tick' }); toast(r.skipped || `اتسحب ${r.synced} · اتطابق ${r.matched} تحويل`, 5000); } catch (e) { toast('الـ Agent: ' + e.message, 6000); } };
    if (b('agSave')) b('agSave').onclick = async () => { await writeDoc('config/agent', { wallet: b('agWallet').value.trim(), instapay: b('agIpa').value.trim(), depositAmount: num(b('agDep').value) || 100, cgWaitMin: num(b('agCg').value), govWaitHours: num(b('agGov').value) || 24 }, 'update'); toast('اتحفظ'); };
    document.querySelectorAll('[data-agdone]').forEach(x => x.onclick = () => writeDoc('agent_tasks/' + x.dataset.agdone, { status: 'done', doneBy: ME.name, doneAt: Date.now() }, 'update'));
    document.querySelectorAll('[data-agretry]').forEach(x => x.onclick = async () => { const t = AG.tasks.find(t => t.id === x.dataset.agretry); await writeDoc('orders/' + t.orderId, { agentHold: false }, 'update').catch(() => {}); await writeDoc('agent_tasks/' + t.id, { status: 'done', doneBy: ME.name, doneAt: Date.now() }, 'update'); toast('هيجرّب تاني في الدورة الجاية'); });
    document.querySelectorAll('[data-agassign]').forEach(x => x.onclick = async () => { const n = prompt('رقم الأوردر اللي التحويل ده بتاعه؟ (مثلاً 2105)'); if (!n) return; try { const r = await agentFn({ action: 'assign', payId: x.dataset.agassign, num: n }); toast(r.msg, 5000); } catch (e) { toast(e.message); } });
    document.querySelectorAll('[data-agappr]').forEach(x => x.onclick = async () => { const o = S.orders.get(x.dataset.agappr); const rc = (o && o.depositClaim && o.depositClaim.receipt) || {}; const a = prompt('مبلغ التحويل؟', rc.amount || 100); if (!a) return; try { const r = await agentFn({ action: 'approve', orderId: x.dataset.agappr, amount: num(a) }); toast(r.msg, 5000); } catch (e) { toast(e.message); } });
    document.querySelectorAll('[data-agrep]').forEach(x => x.onclick = async () => { try { const r = await agentFn({ action: 'report', date: x.dataset.agrep || undefined }); toast('اتعمل التقرير'); } catch (e) { toast(e.message); } });
    document.querySelectorAll('[data-agord]').forEach(x => x.onclick = () => { S.opsQ = (AG.tasks.find(t => t.orderId === x.dataset.agord) || {}).num || ''; S.opsTab = 'all'; });
  };
  TITLES.agentnod = 'شحن المناديب بدون عربون';
  OPS_VIEWS.agentnod = function () {
    const st = opsSettings().start;
    const list = [...S.orders.values()].filter(o => (o.date || '') >= st && o.dispatch && o.dispatch.carrier === 'fabrizio' && o.dispatch.noDeposit).sort((a, b) => (b.dispatch.at || 0) - (a.dispatch.at || 0));
    const open = list.filter(o => !['delivered', 'returned', 'cancelled'].includes(o.status));
    const SL = { shipped: 'مع المندوب', delivered: 'اتسلّم', returned: 'مرتجع', cancelled: 'ملغي', problem: 'مشكلة' };
    const row = o => `<tr><td><b>${esc(o.num)}</b><div class="small muted">${esc(o.dispatch.date || '')}</div></td><td>${esc(o.customer || '')}<div class="small ltr">${esc(o.phone || '')}</div></td><td class="small">${esc(o.gov || '')} — ${esc((o.address || '').slice(0, 60))}</td><td>${esc(OPS.agents[o.dispatch.agent] || '')}<div class="small ltr">${esc(o.dispatch.boulise || '')}</div></td><td><b>${money(o.dispatch.cod)}</b></td><td><span class="pill">${esc(SL[o.status] || o.status)}</span></td></tr>`;
    return `<div class="sub" style="margin-bottom:10px">أوردرات القاهرة والجيزة اللي العميل ما حوّلش عربون واتشحنت على فابريزيو بالتحصيل كامل. لو حوّل بعدين، التحصيل بيتعدل لوحده وبيخرج من القايمة دي.</div>
      <div class="kpis" style="display:flex;gap:10px;margin-bottom:12px"><div class="card" style="flex:1"><div class="small muted">مع المناديب دلوقتي</div><b style="font-size:22px">${open.length}</b></div><div class="card" style="flex:1"><div class="small muted">تحصيل مستني</div><b style="font-size:22px">${money(open.reduce((s, o) => s + num(o.dispatch.cod), 0))}</b></div><div class="card" style="flex:1"><div class="small muted">حسام / نيو</div><b style="font-size:22px">${open.filter(o => o.dispatch.agent === 'hossam').length} / ${open.filter(o => o.dispatch.agent === 'new').length}</b></div></div>
      <div class="card">${list.length ? `<table class="tbl"><thead><tr><th>الأوردر</th><th>العميل</th><th>العنوان</th><th>المندوب</th><th>التحصيل</th><th>الحالة</th></tr></thead><tbody>${list.map(row).join('')}</tbody></table>` : '<div class="muted small">مفيش أوردرات</div>'}</div>`;
  };
  function addAgentNav() {
    const ops = document.querySelector('nav.menus a[data-v="ops"]');
    if (!ops || document.querySelector('nav.menus a[data-v="agentq"]')) return;
    const a = ops.cloneNode(true); a.href = '#agentq'; a.dataset.v = 'agentq'; a.querySelector('span:last-child').innerHTML = 'الـ Agent <span id="agCnt" style="margin-inline-start:6px;color:var(--warn)"></span>';
    ops.after(a);
    const n = ops.cloneNode(true); n.href = '#agentnod'; n.dataset.v = 'agentnod'; n.querySelector('span:last-child').textContent = 'مناديب بدون عربون';
    a.after(n);
  }
  function agentSubs() {
    if (ME.role === 'courier' || !S.db) return;
    addAgentNav();
    S.db.collection('agent_tasks').onSnapshot(s => { AG.tasks = s.docs.map(d => ({ ...d.data(), id: d.id })); const n = AG.tasks.filter(t => t.status === 'open').length; const c = document.getElementById('agCnt'); if (c) c.textContent = n || ''; scheduleRender(); });
    const m = new Date().toISOString().slice(0, 7);
    S.db.collection('payments').where('month', '==', m).onSnapshot(s => { AG.pays = s.docs.map(d => ({ ...d.data(), id: d.id })); scheduleRender(); });
    S.db.collection('reports').onSnapshot(s => { AG.reports = s.docs.map(d => ({ ...d.data(), id: d.id })).sort((a, b) => b.id.localeCompare(a.id)); scheduleRender(); });
    S.db.collection('config').onSnapshot(s => { const g = id => (s.docs.find(d => d.id === id) || { data: () => null }).data(); AG.cfg = g('agent') || AG.cfg; AG.status = g('agent_status'); scheduleRender(); });
    if (['#agentq', '#agentnod'].includes(location.hash)) route();
  }

  // ---------- باور: إنشاء الشحنة تلقائي لما تشحن يدوي ----------
  const baseCopy = opsPowerCopy;
  opsPowerCopy = async function (o, d) {
    if (!['admin', 'manager'].includes(ME.role)) return baseCopy(o, d);
    toast('بعمل الشحنة على باور…');
    try {
      const r = await window.msFn('power', { action: 'create', shipment: { name: o.customer, phone: o.phone, gov: o.gov, address: o.address, items: d.items, cod: d.cod, notes: o.num } });
      if (!r.ref) throw new Error('باور ما رجّعش رقم شحنة');
      const cur = S.orders.get(o.id) || o;
      await opsUpdate(cur, { dispatch: { ...cur.dispatch, powerRef: r.ref, powerShp: r.shp, powerCity: r.place && r.place.cityAr }, tracking: r.ref });
      toast(`اتعملت على باور: ${r.ref}${r.place && r.place.guessed ? ` — المدينة متخمّنة (${r.place.cityAr})، راجعها` : ''}`, 7000);
    } catch (e) { toast('ما اتعملتش على باور تلقائي: ' + e.message, 6000); baseCopy(o, d); }
  };

  // ---------- أول تشغيل + الويب هوك + الجدولة ----------
  let firstRunDone = false, inboxPrimed = false, inboxTimer = null;
  async function afterBoot() {
    if (!S.db) return setTimeout(afterBoot, 300);
    decorateNav(); agentSubs();
    if (ME.role === 'courier') return;
    // أوردر اتعمل أو اتعدل على شوبيفاي → اسحب التعديلات بعد ٣ ثواني
    S.db.collection('shopify_inbox').onSnapshot(snap => {
      if (!inboxPrimed) { inboxPrimed = true; return; }
      if (!snap.docChanges().some(c => c.type !== 'removed')) return;
      clearTimeout(inboxTimer);
      inboxTimer = setTimeout(() => { if (!syncing && S.sync.lastSyncAt) syncShopify(false); }, 3000);
    });
    // أول تشغيل على السيرفر: ابدأ من ديسمبر واسحب لوحدك
    const waitCfg = setInterval(async () => {
      if (firstRunDone || !S.ready) return;
      if (ME.role !== 'admin') { clearInterval(waitCfg); return; }
      const cfg = await S.db.doc('config/settings').get().catch(() => null); if (!cfg) return;
      clearInterval(waitCfg); firstRunDone = true;
      if (!cfg.exists || !(cfg.data().ops && cfg.data().ops.start)) {
        await writeDoc('config/settings', { ...(cfg.exists ? cfg.data() : {}), startMonth: OPS.start.slice(0, 7), ops: { ...((cfg.exists && cfg.data().ops) || {}), start: OPS.start } });
      }
      const sy = await S.db.doc('config/sync').get().catch(() => null);
      if (!sy || !sy.exists || !sy.data().lastSyncAt) { toast('أول تشغيل: بسحب أوردرات شوبيفاي من أول ديسمبر…', 5000); setTimeout(() => syncShopify('force'), 1500); }
    }, 1000);
    // باور تلقائي كل ٣٠ دقيقة (تحديث الحالات وأرقام J&T)
    setTimeout(() => powerSync(false), 20e3);
    setInterval(() => { if (!document.hidden) powerSync(false); }, 30 * 60e3);
  }
  afterBoot();
})();

/* =====================================================================
 * الصلاحيات: السيستم ليك (أدمن) وللي إنت تديله صفحات معينة
 *  - مفيش مناديب جوه السيستم، ومفيش شاشة مندوب
 *  - الأدمن بيختار لكل حساب الصفحات اللي يشوفها من "المستخدمين والصلاحيات"
 * ===================================================================== */
(function () {
  const ME = window.MS_ME;
  const HIDDEN = ['agent'];                        // شاشة المندوب: مقفولة للكل
  const ADMIN_ONLY = ['users', 'import', 'settings'];
  const isAdmin = () => ME.role === 'admin';
  const allowed = v => !HIDDEN.includes(v) && (isAdmin() || (!ADMIN_ONLY.includes(v) && (ME.pages || []).includes(v)));
  const pageList = () => [...document.querySelectorAll('nav.menus a[data-v]')]
    .filter(a => !HIDDEN.includes(a.dataset.v) && !ADMIN_ONLY.includes(a.dataset.v))
    .map(a => ({ v: a.dataset.v, label: (a.querySelector('span:last-child') || a).textContent.replace(/\d+$/, '').trim(), grp: a.dataset.grp || '' }));
  const firstAllowed = () => (pageList().find(p => allowed(p.v)) || {}).v;

  // صفحة إدارة المستخدمين (للأدمن بس)
  TITLES.users = 'المستخدمين والصلاحيات';
  const U = { list: null, busy: false, err: '' };
  async function loadUsers() { try { U.list = (await window.msFn('users', { action: 'list' })).users; U.err = ''; } catch (e) { U.err = e.message; } scheduleRender(); }
  OPS_VIEWS.users = function () {
    if (!isAdmin()) return '<div class="card">مش متاح</div>';
    if (!U.list && !U.busy) { U.busy = true; loadUsers().finally(() => { U.busy = false; }); }
    const pages = pageList(); const grps = [...new Set(pages.map(p => p.grp))];
    const RL = { admin: 'أدمن (كل حاجة)', manager: 'مدير (يعدّل في الصفحات اللي تختارها)', viewer: 'عرض بس (يشوف الصفحات اللي تختارها)' };
    const users = (U.list || []).filter(u => ['admin', 'manager', 'viewer'].includes(u.role) || u.role == null);
    const card = u => {
      const me = u.id === ME.id, pg = Array.isArray(u.ms_pages) ? u.ms_pages : [];
      return `<div class="card" style="margin-bottom:12px" data-uid="${esc(u.id)}">
        <div class="row" style="gap:10px;flex-wrap:wrap;align-items:center"><b style="font-size:16px">${esc(u.name || u.username)}</b><span class="small muted ltr">${esc(u.username || '')}</span>
          ${u.active === false ? '<span class="pill st-problem">موقوف</span>' : ''}<span class="spacer"></span>
          ${me ? '<span class="pill">ده حسابك</span>' : `<select data-urole>${Object.entries(RL).filter(([k]) => k !== 'admin').map(([k, l]) => `<option value="${k}" ${u.role === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
          <button class="btn sm" data-upass>غيّر الباسورد</button>
          <button class="btn sm ${u.active === false ? 'pri' : 'danger'}" data-uact="${u.active === false ? '1' : '0'}">${u.active === false ? 'فعّله' : 'وقّفه'}</button>`}
        </div>
        ${u.role === 'admin' ? '<div class="small muted" style="margin-top:6px">الأدمن بيشوف كل الصفحات</div>' : `<div style="margin-top:10px">${grps.map(g => `<div style="margin-bottom:8px"><div class="small b" style="margin-bottom:4px">${esc(g)}</div><div class="row" style="gap:6px 14px;flex-wrap:wrap">${pages.filter(p => p.grp === g).map(p => `<label class="small" style="display:inline-flex;gap:5px;align-items:center"><input type="checkbox" data-upg="${esc(p.v)}" ${pg.includes(p.v) ? 'checked' : ''}>${esc(p.label)}</label>`).join('')}</div></div>`).join('')}
          <div class="row" style="gap:8px;margin-top:6px"><button class="btn sm" data-uall>اختار الكل</button><button class="btn sm" data-unone>شيل الكل</button><span class="spacer"></span><button class="btn sm pri" data-usave>حفظ الصلاحيات</button></div></div>`}
      </div>`;
    };
    return `<div class="sub" style="margin-bottom:12px">المناديب مش بيدخلوا السيستم. هنا بتعمل حساب لأي حد (زي سليمان) وتختار الصفحات اللي يشوفها بس. الصفحات اللي مش متعلّم عليها بتختفي من عنده، والفلوس (الصندوق والمصروفات) ما بتوصلّوش أصلاً لو مش مديله صفحتها.</div>
      ${U.err ? `<div class="card" style="color:#b42318;margin-bottom:12px">${esc(U.err)}</div>` : ''}
      ${U.list ? users.map(card).join('') : '<div class="card muted">بحمّل…</div>'}
      <div class="card"><h3>حساب جديد</h3><div class="form">
        <label>الاسم<input id="nuName" placeholder="سليمان"></label>
        <label>اسم الدخول (إنجليزي)<input id="nuUser" class="ltr" placeholder="suliman"></label>
        <label>الباسورد (٨ حروف على الأقل)<input id="nuPass" type="password" class="ltr" autocomplete="new-password"></label>
        <label>الدور<select id="nuRole"><option value="manager">${RL.manager}</option><option value="viewer">${RL.viewer}</option></select></label>
        <label style="align-self:end"><button class="btn pri" id="nuGo">اعمل الحساب</button></label>
      </div><div class="small muted">بعد ما يتعمل، علّم على الصفحات اللي يشوفها ودوس "حفظ الصلاحيات".</div></div>`;
  };
  afterRender.users = () => {
    const call = async (body, ok) => { try { await window.msFn('users', body); toast(ok); await loadUsers(); } catch (e) { toast(e.message, 6000); } };
    document.querySelectorAll('[data-uid]').forEach(c => {
      const id = c.dataset.uid, q = s => c.querySelector(s);
      if (q('[data-uall]')) q('[data-uall]').onclick = () => c.querySelectorAll('[data-upg]').forEach(x => x.checked = true);
      if (q('[data-unone]')) q('[data-unone]').onclick = () => c.querySelectorAll('[data-upg]').forEach(x => x.checked = false);
      if (q('[data-usave]')) q('[data-usave]').onclick = () => call({ action: 'update', id, pages: [...c.querySelectorAll('[data-upg]:checked')].map(x => x.dataset.upg) }, 'اتحفظت الصلاحيات');
      if (q('[data-urole]')) q('[data-urole]').onchange = e => call({ action: 'update', id, role: e.target.value }, 'اتغيّر الدور');
      if (q('[data-uact]')) q('[data-uact]').onclick = e => { const on = e.target.dataset.uact === '1'; if (!on && !confirm('توقف الحساب ده؟ مش هيقدر يدخل لحد ما تفعّله تاني.')) return; call({ action: 'update', id, active: on }, on ? 'اتفعّل' : 'اتوقف'); };
      if (q('[data-upass]')) q('[data-upass]').onclick = () => {
        showModal(`<h2>باسورد جديد</h2><div class="form"><label>الباسورد (٨ حروف على الأقل)<input id="upNew" type="password" class="ltr" autocomplete="new-password"></label></div><div class="row"><span class="spacer"></span><button class="btn" data-close>إلغاء</button><button class="btn pri" id="upGo">حفظ</button></div>`);
        document.getElementById('upGo').onclick = async () => { const v = document.getElementById('upNew').value; document.querySelector('[data-close]').click(); await call({ action: 'password', id, password: v }, 'اتغيّر الباسورد'); };
      };
    });
    const go = document.getElementById('nuGo');
    if (go) go.onclick = async () => {
      const v = id => document.getElementById(id).value;
      go.disabled = true;
      await call({ action: 'create', name: v('nuName').trim(), username: v('nuUser').trim(), password: v('nuPass'), role: v('nuRole') }, 'اتعمل الحساب — اختار صفحاته تحت');
      go.disabled = false;
    };
  };

  // القايمة: شيل شاشة المندوب، وضيف صفحة المستخدمين للأدمن، واخفي اللي مش مسموح
  function applyNav() {
    const nav = document.querySelector('nav.menus'); if (!nav || !ME.role) return false;
    if (isAdmin() && !nav.querySelector('a[data-v="users"]')) {
      const st = nav.querySelector('a[data-v="settings"]');
      if (st) { const a = st.cloneNode(true); a.href = '#users'; a.dataset.v = 'users'; a.querySelector('span:last-child').textContent = 'المستخدمين والصلاحيات'; st.after(a); }
    }
    nav.querySelectorAll('a[data-v]').forEach(a => { a.style.display = allowed(a.dataset.v) ? '' : 'none'; });
    nav.querySelectorAll('.menu').forEach(m => { const any = [...m.querySelectorAll('a[data-v]')].some(a => a.style.display !== 'none'); m.style.display = any ? '' : 'none'; });
    return true;
  }
  const baseRender = render;
  render = function () {
    applyNav();
    if (ME.role && !allowed(S.view)) {
      const f = firstAllowed();
      if (f && f !== S.view) { location.hash = '#' + f; return; }
      const el = document.getElementById('view'); if (el) el.innerHTML = '<div class="card empty">الصفحة دي مش متاحة لحسابك — كلّم عبدالرحمن يفتحهالك</div>';
      return;
    }
    return baseRender.apply(this, arguments);
  };
  const t = setInterval(() => { if (applyNav()) { clearInterval(t); if (ME.role && !allowed(S.view)) route(); } }, 300);
})();

/* =====================================================================
 * صفحة "الأوردرات: شحن وتحصيل"
 *  جديد → اتشحن (فابريزيو / باور) → اتسلّم (مستحق من شركة الشحن) → اتحصّل (دخل الصندوق)
 *  + ملغي + مرتجع. التحصيل بيدخل الصندوق بس لما تدوس "تم الاستلام".
 * ===================================================================== */
(function () {
  const START = '2026-12-01';
  const paidOf = o => Math.max(num(o.paid), num(o.deposit && o.deposit.amount));
  const CAR = { fabrizio: 'فابريزيو', power: 'باور', fincart: 'فين كارت', other: 'غير محدد (اتشحن على شوبيفاي)' };
  const AGENTS = { hossam: 'حسام', new: 'نيو' };
  const F = S.flow = S.flow || { tab: 'new', car: 'fabrizio', q: '', sel: new Set() };
  const carOf = o => (o.dispatch && o.dispatch.carrier) || (/فابريزيو|fabrizio/i.test((o.courier || '') + ' ' + (o.shopifyTags || '')) ? 'fabrizio' : /باور|power/i.test(o.courier || '') ? 'power' : /فين ?كارت|fincart/i.test((o.courier || '') + ' ' + (o.shopifyTags || '')) ? 'fincart' : 'other');
  const codOf = o => num(o.dispatch && o.dispatch.cod != null ? o.dispatch.cod : Math.max(0, Math.ceil(num(o.total) - paidOf(o))));
  // اللي بيدخل الصندوق من الأوردر = قيمة المنتجات بس (من غير الشحن) ناقص العربون اللي دخل قبل كده. المدفوع أونلاين مش بيدخل خالص.
  const valOf = o => Math.max(0, num(o.subtotal) - num(o.discount));
  const dueOf = o => o.pay === 'card' ? 0 : Math.max(0, Math.round((valOf(o) - num(o.deposit && o.deposit.amount)) * 100) / 100);
  const all = () => [...S.orders.values()].filter(o => (o.date || '') >= START);
  const bucket = o => {
    if (o.status === 'cancelled') return 'cancelled';
    if (o.status === 'returned') return 'returned';
    if (o.status === 'delivered') return o.collectedAt || dueOf(o) === 0 ? 'collected' : 'due';
    if (o.dispatch || o.status === 'shipped') return 'shipped';
    if (o.shipOn && o.shipOn > today()) return 'scheduled';
    return 'new';
  };
  const isOnline = o => o.pay === 'card';
  const TABS = [['new', 'جديد'], ['scheduled', '📅 مجدول'], ['shipped', 'اتشحن'], ['due', 'اتسلّم — مستني التحصيل'], ['collected', 'اتحصّل'], ['returned', 'مرتجع'], ['cancelled', 'ملغي'], ['online', 'مدفوع أونلاين (باي موب — السعودية)'], ['deposits', '💰 العرابين']];
  const VIA = { wa_auto: 'واتساب الأوتوميشن', wa_manual: 'واتساب العادي', other: 'غير ذلك' };
  const DM = { instapay: 'إنستاباي', vodafone: 'فودافون كاش / محفظة', other: 'غير ذلك' };
  const BL = { scheduled: 'مجدول', new: 'جديد', shipped: 'اتشحن', due: 'اتسلّم', collected: 'اتسلّم', returned: 'مرتجع', cancelled: 'ملغي' };
  const SUB = ['shipped', 'due', 'collected', 'returned'];
  const STL = { new: 'جديد', confirmed: 'متأكد', ready: 'جاهز', problem: 'مشكلة' };

  TITLES.flow = 'الأوردرات — شحن وتحصيل';
  OPS_VIEWS.flow = function () {
    const list = all(); const by = {}; TABS.forEach(([k]) => by[k] = []); list.forEach(o => { by[bucket(o)].push(o); if (isOnline(o) && o.status !== 'cancelled') by.online.push(o); if (num(o.deposit && o.deposit.amount) > 0) by.deposits.push(o); });
    const tab = F.tab; const sub = SUB.includes(tab);
    const qq = arDigits(F.q || '').trim().toLowerCase();
    let rows = by[tab].filter(o => !sub || carOf(o) === F.car);
    if (qq) rows = rows.filter(o => [o.num, o.customer, o.phone, o.tracking].some(x => String(x || '').toLowerCase().includes(qq)));
    rows.sort((a, b) => (b.ts || 0) - (a.ts || 0));
    const subCnt = c => by[tab].filter(o => carOf(o) === c).length;
    const subSum = c => by[tab].filter(o => carOf(o) === c).reduce((s, o) => s + dueOf(o), 0);
    const selSum = rows.filter(o => F.sel.has(o.id)).reduce((s, o) => s + dueOf(o), 0);
    const RO = window.MS_ME.role === 'viewer';
    const schBtn = o => `<button class="btn sm" data-fsch="${esc(o.id)}">📅 ${o.shipOn ? 'غيّر الميعاد' : 'جدولة'}</button>`;
    const depBtn = o => `<button class="btn sm" data-fdep="${esc(o.id)}">💰 ${num(o.deposit && o.deposit.amount) ? 'عربون ' + fmt(o.deposit.amount) : 'عربون'}</button>`;
    const act = o => tab === 'deposits' ? (RO ? `<span class="pill">${BL[bucket(o)]}</span>` : `<span class="pill">${BL[bucket(o)]}</span> ${depBtn(o)}`) : RO ? (tab === 'online' ? `<span class="pill">${BL[bucket(o)]}</span>` : '') : tab === 'online' ? `<span class="pill">${BL[bucket(o)]}</span>` : (tab === 'new' || tab === 'scheduled') ? depBtn(o) + ' ' + schBtn(o) + ' ' +  `<button class="btn sm pri" data-fship="${esc(o.id)}|fabrizio">اتشحن فابريزيو</button> <button class="btn sm pri" data-fship="${esc(o.id)}|power">اتشحن باور</button> <button class="btn sm pri" data-fship="${esc(o.id)}|fincart">اتشحن فين كارت</button> <button class="btn sm danger" data-fcancel="${esc(o.id)}">إلغاء</button>`
      : tab === 'shipped' ? depBtn(o) + ` <button class="btn sm pri" data-fdel="${esc(o.id)}">✓ تم التسليم</button> <button class="btn sm" data-fret="${esc(o.id)}">↩ مرتجع</button> <button class="btn sm" data-fundo="${esc(o.id)}">رجّعه جديد</button>`
      : tab === 'due' ? `<button class="btn sm" data-fundel="${esc(o.id)}">لسه ما اتسلّمش</button>`
      : '';
    const chk = tab === 'due' && !RO;
    const dueToday = by.new.filter(o => o.shipOn && o.shipOn <= today()).sort((a, b) => a.shipOn.localeCompare(b.shipOn));
    const banner = dueToday.length ? `<div class="card" style="margin-bottom:12px;border:2px solid var(--warn);background:#fff8e6"><div class="row" style="gap:10px;flex-wrap:wrap;align-items:center"><b style="font-size:16px">📅 النهارده ميعاد شحن ${dueToday.length} أوردر مجدول</b><span>${dueToday.map(o => `<a href="#flow" data-fgo="${esc(o.num)}" style="margin-inline-end:8px;${o.shipOn < today() ? 'color:var(--bad);font-weight:700' : ''}">${esc(o.num)} ${esc(o.customer || '')}${o.shipOn < today() ? ' (متأخر من ' + esc(o.shipOn) + ')' : ''}</a>`).join('')}</span></div></div>` : '';
    return banner + `<div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:10px">${TABS.map(([k, l]) => `<button class="btn sm ${tab === k ? 'pri' : ''}" data-ftab="${k}">${l} <b style="margin-inline-start:4px">${by[k].length}</b></button>`).join('')}
        <span class="spacer"></span><input id="fQ" placeholder="بحث بالاسم أو الرقم أو الموبايل" value="${esc(F.q || '')}" style="min-width:220px"></div>
      ${sub ? `<div class="row" style="gap:6px;margin-bottom:10px">${Object.entries(CAR).filter(([c]) => c !== 'other' || subCnt(c)).map(([c, l]) => `<button class="btn sm ${F.car === c ? 'pri' : ''}" data-fcar="${c}">${l} (${subCnt(c)}) · ${money(subSum(c))}</button>`).join('')}</div>` : ''}
      ${tab === 'deposits' ? `<div class="card" style="margin-bottom:10px"><div class="small muted">كل العرابين اللي اتسجلت — كل عربون بيدخل الصندوق مباشرة يوم ما يتسجل.</div><b style="font-size:20px">${money(by.deposits.reduce((t, o) => t + num(o.deposit.amount), 0))}</b> <span class="small muted">من ${by.deposits.length} أوردر · واتساب الأوتوميشن ${money(by.deposits.filter(o => o.deposit.via === 'wa_auto').reduce((t, o) => t + num(o.deposit.amount), 0))} · واتساب العادي ${money(by.deposits.filter(o => o.deposit.via === 'wa_manual').reduce((t, o) => t + num(o.deposit.amount), 0))}</span></div>` : ''}
      ${tab === 'online' ? `<div class="card" style="margin-bottom:10px"><div class="small muted">أوردرات اتدفعت كامل أونلاين على شوبيفاي (باي موب). بتتشحن عادي من تاب "جديد" بتحصيل صفر، وفلوسها بتروح السعودية مباشرة — <b>مش بتدخل صندوق فرع مصر</b>.</div><b style="font-size:20px">${money(by.online.reduce((t, o) => t + num(o.total), 0))}</b> <span class="small muted">إجمالي ${by.online.length} أوردر</span></div>` : ''}
      ${tab === 'due' ? `<div class="card" style="margin-bottom:10px;border-color:var(--brand)"><div class="row" style="gap:10px;flex-wrap:wrap;align-items:center"><div><div class="small muted">مستحق من ${CAR[F.car]}</div><b style="font-size:22px">${money(subSum(F.car))}</b></div><span class="spacer"></span><span class="small muted">${RO ? '' : F.sel.size ? `متعلّم ${F.sel.size} · ${money(selSum)}` : 'علّم على الأوردرات اللي اتحصّلت، أو دوس على طول للكل'}</span>${RO ? '' : `<button class="btn pri" id="fCollect">تم الاستلام من ${CAR[F.car]}</button>`}</div></div>` : ''}
      <div class="card"><div class="tbl-wrap"><table><thead><tr>${chk ? `<th><input type="checkbox" id="fAll"></th>` : ''}<th>الأوردر</th><th>العميل</th><th>العنوان</th><th>المنتجات</th><th class="n">الإجمالي</th><th class="n">${tab === 'deposits' ? 'العربون' : tab === 'new' || tab === 'online' || tab === 'scheduled' ? 'المدفوع' : 'التحصيل'}</th>${tab === 'new' ? '<th>الحالة</th>' : '<th>الشحن</th>'}<th></th></tr></thead><tbody>
      ${rows.map(o => `<tr>${chk ? `<td><input type="checkbox" data-fsel="${esc(o.id)}" ${F.sel.has(o.id) ? 'checked' : ''}></td>` : ''}
        <td><b>${esc(o.num || '')}</b><div class="small muted">${esc(o.date || '')}</div>${o.shipOn && !o.dispatch ? `<div class="small b" style="color:${o.shipOn < today() ? 'var(--bad)' : o.shipOn === today() ? 'var(--warn)' : 'var(--brand)'}">📅 يتشحن ${esc(o.shipOn)}${o.shipNote ? ' — ' + esc(o.shipNote) : ''}</div>` : ''}</td>
        <td>${esc(o.customer || '')}<div class="small ltr">${esc(o.phone || '')}</div></td>
        <td class="small">${esc(o.gov || '')} — ${esc((o.address || '').slice(0, 70))}</td>
        <td class="small">${esc(o.itemsText || unitsText(o.units) || '')}</td>
        <td class="n">${fmt(o.total)}</td>
        <td class="n b">${tab === 'deposits' ? `${fmt(o.deposit.amount)}<div class="small muted">${esc(DM[o.deposit.method] || o.deposit.method || '')}${o.deposit.via ? ' · ' + esc(VIA[o.deposit.via] || '') : ''}<br>${esc(o.deposit.date || (o.deposit.at ? new Date(o.deposit.at).toLocaleDateString('en-CA') : ''))}</div>` : tab === 'new' || tab === 'online' || tab === 'scheduled' ? (paidOf(o) ? fmt(o.paid) : '—') + (isOnline(o) ? '<div class="small muted">أونلاين</div>' : '') : `${fmt(codOf(o))}<div class="small muted">للصندوق ${fmt(dueOf(o))}</div>`}</td>
        <td class="small">${tab === 'new' ? esc(STL[o.status] || o.status || '') : (tab === 'deposits' || tab === 'scheduled') && !o.dispatch && o.status !== 'shipped' ? '—' : `${esc(CAR[carOf(o)] || o.courier || '')}${o.dispatch && o.dispatch.agent ? ' · ' + esc(AGENTS[o.dispatch.agent] || '') : ''}<div class="ltr">${esc(o.tracking || (o.dispatch && (o.dispatch.boulise || o.dispatch.powerRef || o.dispatch.fincartRef)) || '')}</div>${o.collectedAt ? `<div class="muted">اتحصّل ${esc(o.collectedAt)}</div>` : o.deliveredAt ? `<div class="muted">اتسلّم ${esc(o.deliveredAt)}</div>` : ''}`}</td>
        <td style="white-space:nowrap">${act(o)}</td></tr>`).join('') || `<tr><td colspan="9" class="empty">مفيش أوردرات هنا</td></tr>`}
      </tbody></table></div></div>`;
  };

  const now = () => Date.now();
  const ord = id => S.orders.get(id);
  const local = (id, data) => { const cur = S.orders.get(id); if (cur) S.orders.set(id, { ...cur, ...data }); scheduleRender(); };
  // الشحن/التسليم/المرتجع بيتبعتوا لشوبيفاي زي الصفحة القديمة (تاج + ملاحظة + مدفوع عند التسليم). الإلغاء هنا على السيستم بس.
  async function upd(o, data, log, sysOnly) { if (!requireWrite()) return; if (sysOnly) await writeDoc('orders/' + o.id, { ...data, updatedAt: now() }, 'update'); else await opsUpdate(o, data); local(o.id, data); try { audit(o.id, o.num, 'edit', log); } catch {} }
  // أي تعديل على شوبيفاي فشل قبل كده: جرّبه تاني لوحده
  let retried = false;
  setInterval(async () => {
    if (retried || !S.ready || window.MS_ME.role !== 'admin') return; retried = true;
    for (const o of [...S.orders.values()].filter(o => Array.isArray(o.shopPushPending) && o.shopPushPending.length)) {
      const list = o.shopPushPending.slice();
      await writeDoc('orders/' + o.id, { shopPushPending: [] }, 'update').catch(() => {});
      for (const w of list) await shopPush({ ...o, shopPushPending: [] }, w).catch(() => {});
    }
  }, 4000);

  function shipModal(o, car) {
    const cod = Math.max(0, Math.ceil(num(o.total) - paidOf(o)));
    showModal(`<h2>${esc(o.num)} — اتشحن ${CAR[car]}</h2>
      <div class="small muted" style="margin-bottom:8px">${esc(o.customer || '')} · الإجمالي ${money(o.total)}${paidOf(o) ? ` · مدفوع ${money(o.paid)}` : ''}</div>
      <div class="form">
        <label>المطلوب تحصيله من العميل<input id="shCod" type="number" step="1" value="${cod}"></label>
        ${car === 'fabrizio' ? `<label>المندوب<select id="shAg">${Object.entries(AGENTS).map(([k, l]) => `<option value="${k}" ${/الجيزة|أكتوبر|زايد/.test((o.gov || '') + (o.address || '')) && k === 'hossam' ? 'selected' : ''}>${l}</option>`).join('')}</select></label><label>رقم البوليصة (اختياري)<input id="shRef" class="ltr"></label>`
        : car === 'fincart' ? `<label>كود شحنة فين كارت (اختياري)<input id="shRef" class="ltr" placeholder="MODE-DR-…"></label>` : `<label>رقم شحنة باور (اختياري)<input id="shRef" class="ltr" placeholder="REF-A01-…"></label>`}
      </div>
      <div class="row" style="margin-top:12px"><span class="spacer"></span><button class="btn" data-close>إلغاء</button><button class="btn pri" id="shGo">اتشحن</button></div>`, bg => {
      bg.querySelector('#shGo').onclick = async () => {
        const c = num(bg.querySelector('#shCod').value), ref = (bg.querySelector('#shRef').value || '').trim();
        const d = { at: now(), by: opsBy(), carrier: car, cod: c, date: today(), items: o.itemsText || '' };
        if (car === 'fabrizio') { d.agent = bg.querySelector('#shAg').value; d.boulise = ref; } else if (car === 'fincart') { d.fincartRef = ref; } else { d.powerRef = ref; d.jt = ''; }
        closeModal();
        await upd(o, { dispatch: d, status: 'shipped', statusLocked: true, pendingDelivery: true, opsConfirmed: true, courier: CAR[car], tracking: ref || o.tracking || '', shippedAt: now() }, `اتشحن ${CAR[car]} — تحصيل ${c}`);
        toast(`${o.num} اتنقل لـ "اتشحن" (${CAR[car]})`);
      };
    });
  }
  function collectModal(list) {
    const due = list.reduce((s, o) => s + dueOf(o), 0);
    showModal(`<h2>تم الاستلام من ${CAR[F.car]}</h2>
      <div class="small muted" style="margin-bottom:8px">${list.length} أوردر · المستحق ${money(due)}</div>
      <div class="form"><label>المبلغ اللي استلمته فعلاً<input id="clAmt" type="number" step="0.01" value="${due}"></label><label>التاريخ<input id="clDate" type="date" value="${today()}"></label></div>
      <div class="small muted">لو المبلغ أقل من المستحق (مصاريف شحن مثلاً)، الفرق بيتكتب في الملاحظة.</div>
      <div class="row" style="margin-top:12px"><span class="spacer"></span><button class="btn" data-close>إلغاء</button><button class="btn pri" id="clGo">سجّل في الصندوق</button></div>`, bg => {
      bg.querySelector('#clGo').onclick = async () => {
        if (!requireWrite()) return;
        const amt = num(bg.querySelector('#clAmt').value), d = bg.querySelector('#clDate').value || today();
        if (!amt) { toast('اكتب المبلغ'); return; }
        closeModal();
        const id = 'cl-' + now().toString(36);
        const diff = Math.round((due - amt) * 100) / 100;
        await writeDoc('cash/' + id, { type: 'in', amount: amt, category: 'تحصيل ' + CAR[F.car], note: `تحصيل ${list.length} أوردر من ${CAR[F.car]}: ${list.map(o => o.num).join('، ')}${diff ? ` — الفرق ${fmt(diff)} (مستحق ${fmt(due)})` : ''}`, date: d, month: d.slice(0, 7), createdAt: now(), by: opsBy() });
        const share = due ? amt / due : 1;
        await bulkWrite(list.map(o => ({ path: 'orders/' + o.id, data: { collectedAt: d, collectedAmount: Math.round(dueOf(o) * share * 100) / 100, collectCashId: id, updatedAt: now() }, mode: 'update' })));
        list.forEach(o => local(o.id, { collectedAt: d, collectCashId: id }));
        if (!S.cash.some(c => c.id === id)) S.cash.push({ id, type: 'in', amount: amt, category: 'تحصيل ' + CAR[F.car], date: d, month: d.slice(0, 7), createdAt: now() });
        F.sel.clear(); toast(`اتسجل ${money(amt)} في الصندوق`);
      };
    });
  }
  function depModal(o) {
    const cur = o.deposit || {};
    showModal(`<h2>${esc(o.num)} — العربون</h2>
      <div class="small muted" style="margin-bottom:8px">${esc(o.customer || '')} · الإجمالي ${money(o.total)}. العربون بيدخل الصندوق على طول، والتحصيل من شركة الشحن بيبقى الإجمالي ناقص العربون.</div>
      <div class="form">
        <label>المبلغ<input id="dpA" type="number" step="1" value="${num(cur.amount) || ''}"></label>
        <label>اتدفع عن طريق<select id="dpM">${Object.entries(DM).map(([k, l]) => `<option value="${k}" ${cur.method === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label>الإيصال اتبعت على<select id="dpV">${Object.entries(VIA).map(([k, l]) => `<option value="${k}" ${cur.via === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label>التاريخ<input id="dpD" type="date" value="${esc(cur.date || today())}"></label>
        <label>رقم العملية (اختياري)<input id="dpR" class="ltr" value="${esc(cur.ref || '')}"></label>
      </div>
      <div class="row" style="margin-top:12px"><span class="spacer"></span><button class="btn" data-close>إلغاء</button><button class="btn pri" id="dpGo">سجّل العربون</button></div>`, bg => {
      bg.querySelector('#dpGo').onclick = async () => {
        if (!requireWrite()) return;
        const amt = num(bg.querySelector('#dpA').value); if (!amt) { toast('اكتب المبلغ'); return; }
        const m = bg.querySelector('#dpM').value, v = bg.querySelector('#dpV').value, d = bg.querySelector('#dpD').value || today(), ref = bg.querySelector('#dpR').value.trim();
        closeModal();
        const cid = o.depositCashId || ('dp-' + o.id);
        const cash = { type: 'in', amount: amt, category: 'عربون', note: `عربون ${o.num} — ${o.customer || ''} — ${DM[m]} — الإيصال على ${VIA[v]}${ref ? ' — ' + ref : ''}`, date: d, month: d.slice(0, 7), orderId: o.id, createdAt: now(), by: opsBy() };
        await writeDoc('cash/' + cid, cash);
        const i = S.cash.findIndex(c => c.id === cid); if (i >= 0) S.cash[i] = { id: cid, ...cash }; else S.cash.push({ id: cid, ...cash });
        const prevDep = num(cur.amount);
        await upd(o, { deposit: { amount: amt, method: m, via: v, date: d, ref, at: now(), by: opsBy(), verified: true }, depositNeeded: true, depositCashId: cid, paid: amt }, `عربون ${amt} (${VIA[v]})`);
        toast(`اتسجل عربون ${money(amt)} لـ ${o.num} ودخل الصندوق`);
      };
    });
  }
  function schedModal(o) {
    showModal(`<h2>${esc(o.num)} — ميعاد الشحن</h2>
      <div class="small muted" style="margin-bottom:8px">${esc(o.customer || '')} طالب يتشحن يوم معيّن. الأوردر هيستنى في تاب "مجدول"، ويوم الميعاد هيظهر تنبيه فوق في الصفحة الرئيسية ويرجع لـ "جديد".</div>
      <div class="form"><label>يتشحن يوم<input id="schD" type="date" value="${esc(o.shipOn || '')}" min="${today()}"></label><label>ملاحظة (اختياري)<input id="schN" value="${esc(o.shipNote || '')}" placeholder="مثلاً: بعد المرتب / قبل السفر"></label></div>
      <div class="row" style="margin-top:12px">${o.shipOn ? '<button class="btn danger" id="schX">شيل الجدولة</button>' : ''}<span class="spacer"></span><button class="btn" data-close>إلغاء</button><button class="btn pri" id="schGo">حفظ</button></div>`, bg => {
      bg.querySelector('#schGo').onclick = async () => { const d = bg.querySelector('#schD').value; if (!d) { toast('اختار اليوم'); return; } closeModal(); await upd(o, { shipOn: d, shipNote: bg.querySelector('#schN').value.trim() }, 'جدولة الشحن ' + d, true); toast(`${o.num} هيتشحن يوم ${d}`); };
      const x = bg.querySelector('#schX'); if (x) x.onclick = async () => { closeModal(); await upd(o, { shipOn: null, shipNote: '' }, 'شيل الجدولة', true); toast('اتشالت الجدولة'); };
    });
  }
  afterRender.flow = () => {
    const q = document.getElementById('fQ'); if (q) q.oninput = e => { F.q = e.target.value; scheduleRender(); };
    document.querySelectorAll('[data-ftab]').forEach(b => b.onclick = () => { F.tab = b.dataset.ftab; F.sel.clear(); render(); });
    document.querySelectorAll('[data-fcar]').forEach(b => b.onclick = () => { F.car = b.dataset.fcar; F.sel.clear(); render(); });
    document.querySelectorAll('[data-fship]').forEach(b => b.onclick = () => { const [id, c] = b.dataset.fship.split('|'); const o = ord(id); if (o) shipModal(o, c); });
    document.querySelectorAll('[data-fcancel]').forEach(b => b.onclick = async () => { const o = ord(b.dataset.fcancel); if (o && confirm(`إلغاء ${o.num}؟`)) await upd(o, { status: 'cancelled', statusLocked: true, pendingDelivery: false }, 'اتلغى'); });
    document.querySelectorAll('[data-fdel]').forEach(b => b.onclick = async () => { const o = ord(b.dataset.fdel); if (!o) return; const c = dueOf(o); await upd(o, { status: 'delivered', statusLocked: true, pendingDelivery: false, deliveredAt: today(), closedAt: now(), ...(c === 0 ? { collectedAt: today(), collectedAmount: 0 } : {}) }, 'اتسلّم'); toast(c ? `${o.num} اتسلّم — ${money(c)} مستحق من ${CAR[carOf(o)]}` : `${o.num} اتسلّم (مدفوع كامل)`); });
    document.querySelectorAll('[data-fret]').forEach(b => b.onclick = async () => { const o = ord(b.dataset.fret); if (o && confirm(`${o.num} رجع مرتجع؟`)) await upd(o, { status: 'returned', statusLocked: true, pendingDelivery: false, returnDate: today(), closedAt: now() }, 'مرتجع'); });
    document.querySelectorAll('[data-fundo]').forEach(b => b.onclick = async () => { const o = ord(b.dataset.fundo); if (o && confirm(`ترجّع ${o.num} لـ "جديد" (كأنه ما اتشحنش)؟`)) await upd(o, { dispatch: null, status: 'confirmed', pendingDelivery: false, courier: '', tracking: '' }, 'اترجع جديد', true); });
    document.querySelectorAll('[data-fundel]').forEach(b => b.onclick = async () => { const o = ord(b.dataset.fundel); if (o) await upd(o, { status: 'shipped', pendingDelivery: true, deliveredAt: null, closedAt: null }, 'اترجع لـ اتشحن', true); });
    document.querySelectorAll('[data-fdep]').forEach(b => b.onclick = () => { const o = ord(b.dataset.fdep); if (o) depModal(o); });
    document.querySelectorAll('[data-fsch]').forEach(b => b.onclick = () => { const o = ord(b.dataset.fsch); if (o) schedModal(o); });
    document.querySelectorAll('[data-fgo]').forEach(a => a.onclick = () => { F.tab = 'new'; F.q = a.dataset.fgo; });
    document.querySelectorAll('[data-fsel]').forEach(c => c.onchange = () => { c.checked ? F.sel.add(c.dataset.fsel) : F.sel.delete(c.dataset.fsel); scheduleRender(); });
    const fa = document.getElementById('fAll'); if (fa) fa.onchange = e => { document.querySelectorAll('[data-fsel]').forEach(c => e.target.checked ? F.sel.add(c.dataset.fsel) : F.sel.delete(c.dataset.fsel)); scheduleRender(); };
    const cl = document.getElementById('fCollect'); if (cl) cl.onclick = () => {
      const list = all().filter(o => bucket(o) === 'due' && carOf(o) === F.car && (!F.sel.size || F.sel.has(o.id)));
      if (!list.length) { toast('مفيش مستحق'); return; } collectModal(list);
    };
  };

  // الصندوق: الرصيد الفعلي + المستحق من شركات الشحن + اللي لسه مع الشحن
  const baseCash = viewCash;
  viewCash = function () {
    const html = baseCash();
    const cut = html.indexOf('<div class="card" style="margin-top:14px"><h3>تسجيل حركة</h3>');
    if (cut < 0) return html;
    let rest = html.slice(cut);
    if (window.MS_ME.role === 'viewer') { const k = rest.indexOf('<div class="card" style="margin-top:14px"><h3>كشف حساب الصندوق</h3>'); if (k > 0) rest = rest.slice(k); rest = rest.replace(/<button[^>]*data-del[^>]*>[\s\S]*?<\/button>/g, ''); }
    const bal = cashLedger().balance, A = all();
    const due = c => A.filter(o => bucket(o) === 'due' && carOf(o) === c).reduce((s, o) => s + dueOf(o), 0);
    const out = c => A.filter(o => bucket(o) === 'shipped' && carOf(o) === c).reduce((s, o) => s + dueOf(o), 0);
    const CARS3 = ['fabrizio', 'power', 'fincart'];
    const dueT = CARS3.reduce((t, c) => t + due(c), 0), outT = CARS3.reduce((t, c) => t + out(c), 0);
    return `<div class="grid g3">
      <div class="card kpi"><div class="l">رصيد الصندوق (فلوس في إيدك)</div><div class="v" style="color:${bal < 0 ? 'var(--bad)' : 'var(--brand)'}">${money(bal)}</div><div class="small muted">من حركات الصندوق المسجّلة بس · مدفوع أونلاين راح السعودية ${money(A.filter(o => isOnline(o) && o.status !== 'cancelled').reduce((t, o) => t + num(o.total), 0))} (مش محسوب هنا)</div></div>
      <div class="card kpi" style="border-color:var(--brand)"><div class="l">مستحق من شركات الشحن (اتسلّم ولسه ما استلمتوش)</div><div class="v">${money(dueT)}</div><div class="small muted">فابريزيو ${money(due('fabrizio'))} · باور ${money(due('power'))} · فين كارت ${money(due('fincart'))} — <a href="#flow" data-gotodue>استلم من هنا</a></div></div>
      <div class="card kpi"><div class="l">لسه مع الشحن (ما اتسلّمش)</div><div class="v">${money(outT)}</div><div class="small muted">فابريزيو ${money(out('fabrizio'))} · باور ${money(out('power'))} · فين كارت ${money(out('fincart'))}</div></div>
    </div>` + rest;
  };
  const baseCashAR = afterRender.cash;
  afterRender.cash = function () { if (baseCashAR) try { baseCashAR(); } catch (e) {} const g = document.querySelector('[data-gotodue]'); if (g) g.onclick = () => { F.tab = 'due'; }; };

  // القايمة: الصفحة دي أول حاجة في العمليات اليومية، وهي الصفحة الافتراضية
  const t = setInterval(() => {
    const ops = document.querySelector('nav.menus a[data-v="ops"]'); if (!ops) return;
    clearInterval(t);
    if (!document.querySelector('nav.menus a[data-v="flow"]')) { const a = ops.cloneNode(true); a.href = '#flow'; a.dataset.v = 'flow'; a.querySelector('span:last-child').textContent = 'الأوردرات — شحن وتحصيل'; ops.before(a); }
    if (!location.hash || location.hash === '#ops' || location.hash === '#agent') location.hash = '#flow'; else if (location.hash === '#flow') route();
  }, 200);
})();

(function () {
  const st = document.createElement('style');
  st.textContent = `body.role-viewer #newOrderBtn,body.role-viewer #syncBtn,body.role-viewer #ccNew,body.role-viewer #ccSync{display:none!important}`;
  document.head.appendChild(st);
})();

// الهوية: لوجو الموقع في الشريط العلوي وشاشة الدخول والمقدمة (بيتجاب من موقع شوبيفاي ويتلوّن حسب المكان)
(function () {
  const LOGO = 'https://modernsiwak.co/cdn/shop/files/modern-siwak-logo.svg';
  let svg = '';
  fetch(LOGO).then(r => r.text()).then(t => {
    svg = t.replace(/<\?xml[^>]*>/, '').replace(/fill="(?!none)[^"]*"/g, 'fill="currentColor"').replace(/fill:\s*#[0-9a-fA-F]{3,6}/g, 'fill:currentColor').replace(/<svg/, '<svg class="ms-logo-svg"');
    document.querySelectorAll('[data-mslogo]').forEach(e => e.removeAttribute('data-mslogo')); apply();
  }).catch(() => {});
  const put = (el, h, color) => { if (!el || el.dataset.mslogo || !svg) return; el.dataset.mslogo = '1'; el.innerHTML = `<span class="ms-logo-wrap" style="display:inline-block;height:${h}px;color:${color};line-height:0">${svg.replace('<svg', `<svg style="height:${h}px;width:auto"`)}</span>` + (el.classList.contains('brandname') ? '<span class="small muted" style="font-weight:500">فرع مصر</span>' : ''); };
  function apply() {
    put(document.querySelector('.brandname'), 24, '#171717');
    put(document.querySelector('.ms-login-logo'), 36, '#171717');
    put(document.querySelector('.ms-intro-txt h1'), 60, '#ffffff');
    if (!document.querySelector('.ms-strip') && document.querySelector('header.navbar')) { const s = document.createElement('div'); s.className = 'ms-strip'; s.textContent = 'MODERN SIWAK — EGYPT BRANCH'; document.querySelector('header.navbar').before(s); }
  }
  new MutationObserver(apply).observe(document.documentElement, { childList: true, subtree: true });
  apply();
})();

// مركز القيادة لغير الأدمن: من غير "صحة البزنس" و"أهم التنبيهات" و"الشغل المفتوح"
(function () {
  const base = afterRender.command;
  afterRender.command = function () {
    try { if (base) base.apply(this, arguments); } catch (e) {}
    if (window.MS_ME.role === 'admin') return;
    const v = document.getElementById('view'); if (!v) return;
    v.querySelectorAll('.card.kpi').forEach(c => { const l = c.querySelector('.l'); if (l && /صحة البزنس/.test(l.textContent)) c.remove(); });
    v.querySelectorAll('.card').forEach(c => { const h = c.querySelector('h3'); if (h && /محتاج تعمله دلوقتي|الشغل المفتوح/.test(h.textContent)) c.remove(); });
    v.querySelectorAll('a[href="#alerts"],a[href="#health"]').forEach(a => a.replaceWith(document.createTextNode(a.textContent)));
  };
})();

// حساب العرض: شيل أي فورم تسجيل أو زرار مسح من أي صفحة
(function () {
  const baseR = render;
  render = function () {
    const r = baseR.apply(this, arguments);
    if (window.MS_ME.role === 'viewer') {
      const v = document.getElementById('view');
      if (v) {
        v.querySelectorAll('.card').forEach(c => { const h = c.querySelector('h3'); if (h && /^\s*تسجيل/.test(h.textContent)) c.remove(); });
        v.querySelectorAll('[data-del],[data-edit],.btn.danger').forEach(b => b.remove());
      }
    }
    return r;
  };
})();
