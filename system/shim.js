/* =====================================================================
 * طبقة السيرفر: بتخلّي السيستم يشتغل على Supabase بدل Claude
 * بتوفّر نفس الواجهة اللي الكود بيستخدمها: claude.use('db' | 'user' | 'mcp' | 'sample' | 'assets' | 'downloads')
 * ===================================================================== */
(function () {
  const CFG = window.MS_CONFIG;
  const sb = window.supabase.createClient(CFG.url, CFG.key, { auth: { persistSession: true, autoRefreshToken: true } });
  window.MS_SB = sb;

  // ---------------- تسجيل الدخول ----------------
  let readyResolve; const ready = new Promise(r => (readyResolve = r));
  const ME = { id: null, email: '', name: '', role: null, agent: null };
  window.MS_ME = ME;

  async function loadProfile(session) {
    ME.id = session.user.id; ME.email = session.user.email || '';
    const { data: p } = await sb.from('profiles').select('*').eq('id', ME.id).maybeSingle();
    if (!p || p.active === false || !p.role) { await sb.auth.signOut(); showLogin('الحساب ده مش متفعّل على السيستم — كلّم الأدمن'); return false; }
    ME.name = p.name || p.username || ME.email; ME.role = p.role;
    ME.agent = p.agent_key || (/حسام/.test(p.name || '') ? 'hossam' : /نيو/.test(p.name || '') ? 'new' : null);
    document.body.classList.add('role-' + ME.role);
    if (ME.role === 'courier') {
      if (ME.agent) try { localStorage.setItem('ms.agent', ME.agent); } catch {}
      if (!/^#agent/.test(location.hash)) location.hash = '#agent';
      window.addEventListener('hashchange', () => { if (!/^#agent/.test(location.hash)) location.hash = '#agent'; });
    }
    return true;
  }

  function showLogin(msg) {
    let el = document.getElementById('msLogin');
    if (!el) {
      el = document.createElement('div'); el.id = 'msLogin';
      el.innerHTML = `<form class="ms-login-card" autocomplete="on">
        <div class="ms-login-logo">مودرن سواك</div>
        <div class="ms-login-sub">سيستم إدارة فرع مصر</div>
        <label>اسم المستخدم<input id="msU" autocomplete="username" dir="ltr" required></label>
        <label>كلمة السر<input id="msP" type="password" autocomplete="current-password" dir="ltr" required></label>
        <div id="msErr" class="ms-login-err"></div>
        <button class="btn pri" id="msGo" type="submit">دخول</button>
      </form>`;
      document.body.appendChild(el);
      el.querySelector('form').onsubmit = async e => {
        e.preventDefault();
        const b = el.querySelector('#msGo'); b.disabled = true; el.querySelector('#msErr').textContent = '';
        let u = el.querySelector('#msU').value.trim().toLowerCase();
        if (!u.includes('@')) u = `${u}@${CFG.userDomain}`;
        const { data, error } = await sb.auth.signInWithPassword({ email: u, password: el.querySelector('#msP').value });
        b.disabled = false;
        if (error) { el.querySelector('#msErr').textContent = 'اسم المستخدم أو كلمة السر غلط'; return; }
        if (await loadProfile(data.session)) { el.remove(); readyResolve(); }
      };
    }
    el.querySelector('#msErr').textContent = msg || '';
  }

  const domReady = new Promise(r => document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', r) : r());
  (async () => {
    await domReady;
    const { data } = await sb.auth.getSession();
    if (data.session && (await loadProfile(data.session))) readyResolve();
    else if (!document.getElementById('msLogin')) showLogin();
  })();
  sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT') location.reload(); });
  window.msLogout = () => sb.auth.signOut();

  // ---------------- قاعدة البيانات (نفس شكل فايربيز) ----------------
  const err = (e) => {
    const m = (e && (e.message || e.details)) || 'خطأ';
    let code = 'internal';
    if (/not_found/.test(m) || (e && e.code === 'P0002')) code = 'not_found';
    else if (/row-level security|permission|42501/i.test(m + (e && e.code))) code = 'permission_denied';
    else if (/fetch|network|timeout/i.test(m)) code = 'unavailable';
    return Object.assign(new Error(m), { code });
  };
  const split = (path) => { const i = path.indexOf('/'); return [path.slice(0, i), path.slice(i + 1)]; };
  const mkDoc = (id, data) => ({ id, exists: data != null, data: () => (data == null ? undefined : data) });

  async function fetchAll(coll, month) {
    const out = []; const N = 1000;
    for (let from = 0; ; from += N) {
      let q = sb.from('ms_docs').select('id,data').eq('collection', coll).order('id').range(from, from + N - 1);
      if (month) q = q.eq('month', month);
      const { data, error } = await q; if (error) throw err(error);
      out.push(...data); if (data.length < N) break;
    }
    return out;
  }

  // قناة لحظية واحدة لكل التغييرات، وتوزيعها على المشتركين
  const listeners = new Set();
  let channel = null;
  function ensureChannel() {
    if (channel) return;
    channel = sb.channel('ms_docs_all')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'ms_docs' }, (p) => { for (const l of listeners) l(p); })
      .subscribe((st) => { if (st === 'CHANNEL_ERROR' || st === 'TIMED_OUT') console.warn('realtime', st); });
  }
  // لو النت قطع ورجع: نعيد التحميل الكامل للمشتركين
  window.addEventListener('online', () => { for (const l of listeners) l({ resync: true }); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) for (const l of listeners) l({ resync: true, soft: true }); });

  function query(coll, filters = []) {
    const month = (filters.find(f => f[0] === 'month' && f[1] === '==') || [])[2];
    const match = (d) => filters.every(([k, op, v]) => op === '==' ? (d && d[k]) === v : true);
    return {
      where(k, op, v) { return query(coll, [...filters, [k, op, v]]); },
      async get() { const rows = await fetchAll(coll, month); return { docs: rows.filter(r => match(r.data)).map(r => mkDoc(r.id, r.data)), size: rows.length, empty: !rows.length }; },
      onSnapshot(next, onErr) {
        const cur = new Map(); let alive = true; let lastFull = 0;
        const emit = (changes) => next({ docs: [...cur.entries()].map(([id, d]) => mkDoc(id, d)), metadata: { fromCache: false }, docChanges: () => changes, size: cur.size, empty: !cur.size });
        const full = async () => {
          lastFull = Date.now();
          try {
            const rows = (await fetchAll(coll, month)).filter(r => match(r.data));
            const seen = new Set(); const changes = [];
            for (const r of rows) { seen.add(r.id); changes.push({ type: cur.has(r.id) ? 'modified' : 'added', doc: mkDoc(r.id, r.data) }); cur.set(r.id, r.data); }
            for (const id of [...cur.keys()]) if (!seen.has(id)) { changes.push({ type: 'removed', doc: mkDoc(id, cur.get(id)) }); cur.delete(id); }
            if (alive) emit(changes);
          } catch (e) { onErr && onErr(err(e)); }
        };
        const l = (p) => {
          if (!alive) return;
          if (p.resync) { if (!p.soft || Date.now() - lastFull > 60e3) full(); return; }
          const nw = p.new && p.new.collection ? p.new : null, od = p.old && p.old.collection ? p.old : null;
          const row = nw || od; if (!row || row.collection !== coll) return;
          const id = row.id; let ch;
          if (p.eventType === 'DELETE') { if (cur.has(id)) { ch = { type: 'removed', doc: mkDoc(id, cur.get(id)) }; cur.delete(id); } }
          else if (match(nw.data)) { ch = { type: cur.has(id) ? 'modified' : 'added', doc: mkDoc(id, nw.data) }; cur.set(id, nw.data); }
          else if (cur.has(id)) { ch = { type: 'removed', doc: mkDoc(id, cur.get(id)) }; cur.delete(id); }
          if (ch) emit([ch]);
        };
        ensureChannel(); listeners.add(l); full();
        return () => { alive = false; listeners.delete(l); };
      },
    };
  }

  const db = {
    collection: (name) => query(name),
    doc(path) {
      const [c, id] = split(path);
      return {
        id,
        async get() { const { data, error } = await sb.from('ms_docs').select('data').eq('collection', c).eq('id', id).maybeSingle(); if (error) throw err(error); return mkDoc(id, data ? data.data : null); },
        async set(d) { const { error } = await sb.from('ms_docs').upsert({ collection: c, id, data: d }); if (error) throw err(error); },
        async update(d) { const { error } = await sb.rpc('ms_patch', { p_collection: c, p_id: id, p_patch: d }); if (error) throw err(error); },
        async delete() { const { error } = await sb.from('ms_docs').delete().eq('collection', c).eq('id', id); if (error) throw err(error); },
      };
    },
  };

  // ---------------- المستخدم ----------------
  const user = {
    get name() { return ME.name; }, get email() { return ME.email; }, get role() { return ME.role; }, get agent() { return ME.agent; },
    id: async () => ME.id,
    can: async (perm) => perm === 'data.write' ? ['admin', 'manager', 'courier'].includes(ME.role) : ME.role === 'admin',
  };

  // ---------------- الفانكشنز ----------------
  async function fn(name, body, signal) {
    const { data: s } = await sb.auth.getSession();
    const r = await fetch(`${CFG.url}/functions/v1/${name}`, {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', apikey: CFG.key, Authorization: 'Bearer ' + (s.session ? s.session.access_token : CFG.key) },
      body: JSON.stringify(body || {}),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.message || ('خطأ ' + r.status)), { code: j.code || 'tool_error' });
    return j;
  }
  window.msFn = fn;

  const mcp = {
    async callTool(server, tool, args) {
      if (server !== 'Shopify') throw Object.assign(new Error('موصل غير معروف: ' + server), { code: 'invalid_argument' });
      return fn('shopify', { tool, query: args.query, variables: args.variables });
    },
  };

  // sample(prompt | messages, {tools, modelTier, signal, onText}) → {text}
  async function sample(input, opts = {}) {
    let messages = typeof input === 'string' ? [{ role: 'user', content: input }] : input.map(m => ({ role: m.role, content: m.content }));
    const tools = (opts.tools || []).map(t => ({ name: t.name, description: t.description || '', input_schema: t.inputSchema || t.input_schema || { type: 'object', properties: {} } }));
    const tier = opts.modelTier === 'quick' ? 'quick' : 'default';
    for (let turn = 0; turn < 8; turn++) {
      const r = await fn('ai', { messages, tools, tier, system: opts.system }, opts.signal);
      const text = (r.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
      const uses = (r.content || []).filter(b => b.type === 'tool_use');
      if (r.stop_reason !== 'tool_use' || !uses.length) { opts.onText && opts.onText({ text }); return { text }; }
      if (text && opts.onText) opts.onText({ text });
      messages = [...messages, { role: 'assistant', content: r.content }];
      const results = [];
      for (const u of uses) {
        const t = (opts.tools || []).find(x => x.name === u.name);
        let out; try { out = t ? await t.execute(u.input || {}) : { error: 'أداة غير معروفة' }; } catch (e) { out = { error: String(e.message || e) }; }
        results.push({ type: 'tool_result', tool_use_id: u.id, content: typeof out === 'string' ? out : JSON.stringify(out) });
      }
      messages.push({ role: 'user', content: results });
    }
    return { text: '—' };
  }

  // ---------------- الصور ----------------
  const assets = {
    async upload(file) {
      const ext = (file.name || '').split('.').pop() || 'jpg';
      const path = `${new Date().toISOString().slice(0, 7)}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
      const { error } = await sb.storage.from('ms-assets').upload(path, file, { contentType: file.type || 'image/jpeg' });
      if (error) throw err(error);
      return { id: path };
    },
  };
  // أي لينك /_blob/<id> (سكرين التحويل) بيفتح برابط مؤقت من التخزين
  document.addEventListener('click', async (e) => {
    const a = e.target.closest && e.target.closest('a[href^="/_blob/"]'); if (!a) return;
    e.preventDefault();
    const id = decodeURIComponent(a.getAttribute('href').slice(7));
    const w = window.open('', '_blank');
    const { data, error } = await sb.storage.from('ms-assets').createSignedUrl(id, 600);
    if (error || !data) { if (w) w.close(); alert('الصورة مش موجودة'); return; }
    if (w) w.location = data.signedUrl; else location.href = data.signedUrl;
  }, true);

  // ---------------- التنزيل ----------------
  const downloads = {
    async save({ filename, data }) {
      const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data]));
      const a = document.createElement('a'); a.href = url; a.download = filename || 'file'; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    },
  };

  const caps = { db, user, mcp, sample, assets, downloads };
  window.claude = {
    use: async (name) => { await ready; if (name === 'sample' && !['admin', 'manager'].includes(ME.role)) return null; if (!(name in caps)) throw Object.assign(new Error('غير متاح'), { code: 'not_available' }); return caps[name]; },
  };
})();
