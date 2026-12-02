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
