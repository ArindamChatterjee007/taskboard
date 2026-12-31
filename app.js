(() => {
  'use strict';

  const KEY_STORE = 'wb.key';
  const PREFS = 'wb.prefs';
  const STATUS = {
    pending: 'Pending',
    in_progress: 'In progress',
    blocked: 'Blocked',
    done: 'Done',
  };
  const STATUS_ORDER = { blocked: 0, in_progress: 1, pending: 2, done: 3 };
  const STAGE = { expected: 'Expected', approved: 'Approved', paid: 'Paid' };

  const prefs = Object.assign(
    { cur: 'INR', mode: 'gross', tab: 'overview', status: 'open', project: 'all', q: '' },
    safeJson(localStorage.getItem(PREFS)) || {}
  );
  let data = null;

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const view = $('#view');

  function safeJson(s) { try { return JSON.parse(s); } catch { return null; } }
  function savePrefs() { localStorage.setItem(PREFS, JSON.stringify(prefs)); }
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // ---------- key + decryption ----------
  function b64ToBytes(s) {
    s = s.replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    return Uint8Array.from(atob(s), c => c.charCodeAt(0));
  }
  function takeKeyFromUrl() {
    const m = location.hash.match(/k=([A-Za-z0-9_\-+/=]+)/);
    if (m) {
      localStorage.setItem(KEY_STORE, m[1]);
      history.replaceState(null, '', location.pathname + location.search);
    }
  }
  // Must match normPw() in taskboard.mjs.
  const normPw = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const bytesToB64url = b => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  async function keyFromPassword(pw) {
    const res = await fetch('unlock.json?t=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) throw new Error('nounlock');
    const u = await res.json();
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(normPw(pw)), 'PBKDF2', false, ['deriveKey']);
    const kek = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: b64ToBytes(u.salt), iterations: u.iter }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    const raw = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64ToBytes(u.iv) }, kek, b64ToBytes(u.data));
    return bytesToB64url(new Uint8Array(raw));
  }
  async function decrypt(blob, keyB64) {
    const key = await crypto.subtle.importKey('raw', b64ToBytes(keyB64), 'AES-GCM', false, ['decrypt']);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64ToBytes(blob.iv) }, key, b64ToBytes(blob.data));
    return JSON.parse(new TextDecoder().decode(plain));
  }

  async function load() {
    const btn = $('#refresh');
    btn.classList.add('spin');
    try {
      const keyB64 = localStorage.getItem(KEY_STORE);
      if (!keyB64) return showLock('');
      const res = await fetch('data.enc.json?t=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) throw new Error('Could not load the data file (' + res.status + ').');
      const blob = await res.json();
      try {
        data = await decrypt(blob, keyB64);
      } catch {
        localStorage.removeItem(KEY_STORE);
        return showLock('The saved key no longer opens this board. Type your password again.');
      }
      $('#lock').classList.add('hidden');
      render();
    } catch (e) {
      view.innerHTML = `<div class="card"><p class="bad">${esc(e.message)}</p></div>`;
    } finally {
      btn.classList.remove('spin');
    }
  }
  function showLock(msg) {
    data = null;
    view.innerHTML = '';
    $('#lock').classList.remove('hidden');
    $('#lockmsg').textContent = msg;
    $('#updated').textContent = 'Locked';
  }

  // ---------- money ----------
  function fx() { return (data && data.fx && data.fx.usdInr) || 0; }
  function convert(amount, from) {
    if (!amount) return 0;
    if (from === prefs.cur) return amount;
    const r = fx();
    if (!r) return NaN;
    return from === 'USD' ? amount * r : amount / r;
  }
  function netFactor(p) {
    const tax = Number(data.settings?.taxPct) || 0;
    const fees = Number(p.feesPct) || 0;
    return (1 - fees / 100) * (1 - tax / 100);
  }
  function value(t) {
    const e = t.earning;
    if (!e || !e.amount) return 0;
    const v = convert(Number(e.amount), e.currency || t.p.pay?.currency || 'USD');
    return prefs.mode === 'net' ? v * netFactor(t.p) : v;
  }
  function money(n, opts = {}) {
    if (Number.isNaN(n)) return '—';
    const inr = prefs.cur === 'INR';
    return new Intl.NumberFormat(inr ? 'en-IN' : 'en-US', {
      style: 'currency', currency: prefs.cur, maximumFractionDigits: opts.exact ? 2 : 0,
    }).format(n || 0);
  }
  function rateText(p) {
    const pay = p.pay || {};
    if (pay.note) return pay.note;
    if (!pay.rate) return '—';
    const unit = { hourly: '/ hour', per_task: '/ task', per_day: '/ day', per_word: '/ word' }[pay.type] || '';
    return `${pay.currency === 'INR' ? '₹' : '$'}${pay.rate.toLocaleString('en-IN')} ${unit}`;
  }

  // ---------- dates ----------
  const pad = n => String(n).padStart(2, '0');
  function iso(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
  const today = () => iso(new Date());
  function fmtDate(s, withYear = true) {
    if (!s) return '—';
    const d = new Date(s.length <= 10 ? s + 'T00:00:00' : s);
    if (isNaN(d)) return esc(s);
    return d.toLocaleDateString('en-GB', withYear ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' });
  }
  function weekStart() {
    const d = new Date(); const wd = (d.getDay() + 6) % 7; d.setDate(d.getDate() - wd); return iso(d);
  }
  function monthKey(s) { return (s || '').slice(0, 7); }
  function fmtMonth(k) {
    const d = new Date(k + '-01T00:00:00');
    return d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  }
  function ago(isoStr) {
    const mins = Math.round((Date.now() - new Date(isoStr)) / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins} min ago`;
    const h = Math.round(mins / 60);
    if (h < 24) return `${h} h ago`;
    return `${Math.round(h / 24)} days ago`;
  }

  // ---------- data helpers ----------
  function tasks() {
    return data.projects.flatMap(p => (p.tasks || []).map(t => Object.assign({}, t, { p })));
  }
  const isOpen = t => t.status !== 'done';
  const earnDate = t => (t.earning && (t.earning.date || t.date)) || null;
  const stageOf = t => (t.earning && t.earning.amount ? t.earning.stage || 'expected' : null);
  function sum(list, f) { return list.reduce((a, x) => a + (f(x) || 0), 0); }
  function earned(list) { return sum(list.filter(t => ['approved', 'paid'].includes(stageOf(t))), value); }
  const byPayDate = (a, b) => (a.earning.payDate || '9999').localeCompare(b.earning.payDate || '9999');
  function onTheWay(all) {
    const list = all.filter(t => stageOf(t) === 'approved').sort(byPayDate);
    const next = list.find(t => t.earning.payDate);
    return { total: sum(list, value), sub: next ? `approved · next ${money(value(next))} around ${fmtDate(next.earning.payDate)}` : 'approved, not in the bank yet' };
  }
  function hours(list) { return sum(list, t => Number(t.hours) || 0); }
  function fmtH(h) { return h ? (Math.round(h * 10) / 10) + ' h' : '—'; }
  function pill(st) { return `<span class="pill ${esc(st)}">${esc(STATUS[st] || st)}</span>`; }
  function projLabel(p) { return `<span class="dot" style="background:${esc(p.color || '#6366f1')}"></span>${esc(p.client)} · ${esc(p.project)}`; }
  function earnCell(t) {
    const st = stageOf(t);
    if (!st) return '<span class="muted">—</span>';
    return `${money(value(t))} <span class="stage ${st}">${STAGE[st]}</span>`;
  }

  // ---------- render ----------
  function render() {
    if (!data) return;
    $('#updated').textContent = `Updated ${ago(data.generatedAt)} · ${new Date(data.generatedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}`;
    $$('.seg [data-cur]').forEach(b => b.classList.toggle('on', b.dataset.cur === prefs.cur));
    $$('.seg [data-mode]').forEach(b => b.classList.toggle('on', b.dataset.mode === prefs.mode));
    $$('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === prefs.tab));
    ({ overview, tasks: tasksTab, projects: projectsTab, earnings: earningsTab, settings: settingsTab }[prefs.tab] || overview)();
  }

  function overview() {
    const all = tasks();
    const month = monthKey(today());
    const thisMonth = all.filter(t => monthKey(earnDate(t)) === month);
    const expected = sum(all.filter(t => stageOf(t) === 'expected'), value);
    const paid = sum(all.filter(t => stageOf(t) === 'paid'), value);
    const way = onTheWay(all);
    const openEst = sum(all.filter(isOpen), t => Number(t.estimateHours) || 0);
    const hoursMonth = hours(all.filter(t => monthKey(t.date) === month));
    const counts = Object.fromEntries(Object.keys(STATUS).map(s => [s, all.filter(t => t.status === s).length]));
    const needs = all.filter(t => isOpen(t) && t.needsMe).sort(byDue);
    const order = { in_progress: 0, pending: 1, blocked: 2 };
    const upcoming = all.filter(t => isOpen(t) && !t.needsMe)
      .sort((a, b) => (order[a.status] - order[b.status]) || byDue(a, b)).slice(0, 6);
    const label = prefs.mode === 'net' ? 'net' : 'gross';

    view.innerHTML = `
      <div class="grid kpis">
        ${kpi('Earned', money(earned(all)), `approved + paid, ${label}`)}
        ${kpi('This month', money(earned(thisMonth)), fmtMonth(month))}
        ${kpi('On the way', money(way.total), way.sub)}
        ${kpi('Received', money(paid), 'money in the bank')}
        ${kpi('Expected', money(expected), 'not approved yet')}
        ${kpi('Hours this month', fmtH(hoursMonth), openEst ? `${fmtH(openEst)} estimated for open tasks` : 'no open estimates')}
      </div>
      <div class="card section">
        <div class="statusbar">
          ${Object.keys(STATUS).map(s => `<div class="stat ${s}" data-go="${s}"><div class="n">${counts[s]}</div><div class="t">${STATUS[s]}</div></div>`).join('')}
        </div>
      </div>
      <div class="grid two section">
        <div class="card">
          <h2>Needs you</h2>
          ${needs.length ? `<ul class="list">${needs.map(taskLine).join('')}</ul>` : '<p class="empty">Nothing needs you right now 🎉</p>'}
        </div>
        <div class="card">
          <h2>Other open work</h2>
          ${upcoming.length ? `<ul class="list">${upcoming.map(taskLine).join('')}</ul>` : '<p class="empty">Nothing else open.</p>'}
        </div>
      </div>
      <div class="card section">
        <h2>Projects</h2>
        <div class="table-wrap"><table>
          <thead><tr><th>Project</th><th class="num">Open</th><th class="num hide-sm">Blocked</th><th class="num hide-sm">Done</th><th class="num">Earned</th><th class="num">Expected</th></tr></thead>
          <tbody>${data.projects.map(p => {
            const ts = all.filter(t => t.p === p);
            return `<tr><td>${projLabel(p)}<div class="note">${esc(rateText(p))}</div></td>
              <td class="num">${ts.filter(isOpen).length}</td>
              <td class="num hide-sm">${ts.filter(t => t.status === 'blocked').length}</td>
              <td class="num hide-sm">${ts.filter(t => t.status === 'done').length}</td>
              <td class="num">${money(earned(ts))}</td>
              <td class="num">${money(sum(ts.filter(t => stageOf(t) === 'expected'), value))}</td></tr>`;
          }).join('')}</tbody>
        </table></div>
      </div>`;
    $$('[data-go]').forEach(el => el.onclick = () => { prefs.status = el.dataset.go; prefs.project = 'all'; go('tasks'); });
  }
  function kpi(label, val, sub) {
    return `<div class="card kpi"><div class="label">${esc(label)}</div><div class="value">${val}</div><div class="sub">${esc(sub)}</div></div>`;
  }
  function byDue(a, b) { return (a.due || '9999').localeCompare(b.due || '9999'); }
  function taskLine(t) {
    const right = [t.due ? `<span class="pill plain">${fmtDate(t.due, false)}</span>` : '', pill(t.status)].join(' ');
    const why = t.waitingOn ? `Waiting on ${esc(t.waitingOn)}` : '';
    return `<li><div><div class="title">${esc(t.title)}</div><div class="note">${projLabel(t.p)}${why ? ' · ' + why : ''}</div>${t.note ? `<div class="note">${esc(t.note)}</div>` : ''}</div><div>${right}</div></li>`;
  }

  function tasksTab() {
    const all = tasks();
    const chips = [['open', 'Open'], ['pending', 'Pending'], ['in_progress', 'In progress'], ['blocked', 'Blocked'], ['done', 'Done'], ['all', 'All']];
    const q = prefs.q.toLowerCase();
    const list = all.filter(t =>
      (prefs.status === 'all' || (prefs.status === 'open' ? isOpen(t) : t.status === prefs.status)) &&
      (prefs.project === 'all' || t.p.id === prefs.project) &&
      (!q || `${t.title} ${t.note || ''} ${t.p.client} ${t.p.project}`.toLowerCase().includes(q))
    ).sort((a, b) => (STATUS_ORDER[a.status] - STATUS_ORDER[b.status]) || byDue(a, b) || (b.date || '').localeCompare(a.date || ''));
    const count = s => s === 'all' ? all.length : all.filter(t => (s === 'open' ? isOpen(t) : t.status === s)).length;

    view.innerHTML = `
      <div class="filters">
        ${chips.map(([k, l]) => `<button class="chip ${prefs.status === k ? 'on' : ''}" data-st="${k}">${l} · ${count(k)}</button>`).join('')}
      </div>
      <div class="filters">
        <select id="pf"><option value="all">All projects</option>${data.projects.map(p => `<option value="${esc(p.id)}" ${prefs.project === p.id ? 'selected' : ''}>${esc(p.client)} · ${esc(p.project)}</option>`).join('')}</select>
        <input id="qf" type="search" placeholder="Search tasks" value="${esc(prefs.q)}">
      </div>
      <div class="card"><div class="table-wrap"><table>
        <thead><tr><th>Task</th><th class="hide-sm">Project</th><th>Status</th><th class="num">Estimate</th><th class="num hide-sm">Spent</th><th class="hide-sm">Due / done</th><th class="num">Earning</th></tr></thead>
        <tbody>${list.length ? list.map(t => `<tr>
          <td><div class="title">${esc(t.title)}</div>${t.note ? `<div class="note">${esc(t.note)}</div>` : ''}${t.waitingOn && isOpen(t) ? `<div class="note">Waiting on ${esc(t.waitingOn)}</div>` : ''}${t.needsMe && isOpen(t) ? '<div class="note bad">Needs you</div>' : ''}</td>
          <td class="hide-sm">${projLabel(t.p)}</td>
          <td>${pill(t.status)}</td>
          <td class="num">${fmtH(Number(t.estimateHours))}</td>
          <td class="num hide-sm">${fmtH(Number(t.hours))}</td>
          <td class="hide-sm">${t.status === 'done' ? fmtDate(t.date) : (t.due ? 'Due ' + fmtDate(t.due) : '—')}</td>
          <td class="num">${earnCell(t)}</td></tr>`).join('') : '<tr><td colspan="7" class="empty">No tasks here.</td></tr>'}</tbody>
        <tfoot><tr><td>${list.length} tasks</td><td class="hide-sm"></td><td></td><td class="num">${fmtH(sum(list, t => Number(t.estimateHours) || 0))}</td><td class="num hide-sm">${fmtH(hours(list))}</td><td class="hide-sm"></td><td class="num">${money(sum(list, value))}</td></tr></tfoot>
      </table></div></div>`;
    $$('[data-st]').forEach(b => b.onclick = () => { prefs.status = b.dataset.st; savePrefs(); render(); });
    $('#pf').onchange = e => { prefs.project = e.target.value; savePrefs(); render(); };
    const qf = $('#qf');
    qf.oninput = () => { prefs.q = qf.value; savePrefs(); const pos = qf.selectionStart; render(); const n = $('#qf'); n.focus(); n.setSelectionRange(pos, pos); };
  }

  function projectsTab() {
    const all = tasks();
    view.innerHTML = `<div class="grid projects">${data.projects.map(p => {
      const ts = all.filter(t => t.p === p);
      const done = ts.filter(t => t.status === 'done').length;
      const pct = ts.length ? Math.round(done * 100 / ts.length) : 0;
      const open = ts.filter(isOpen).sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status]).slice(0, 4);
      return `<div class="card">
        <div class="proj-head"><div><h3>${projLabel(p)}</h3><div class="note">${esc(p.summary || '')}</div></div><span class="pill plain">${esc(p.state || 'active')}</span></div>
        <div class="bar"><span style="width:${pct}%"></span></div>
        <div class="note">${done} of ${ts.length} tasks done · ${pct}%</div>
        <div class="kv">
          <div>Rate</div><div>${esc(rateText(p))}</div>
          <div>Earned</div><div>${money(earned(ts))}</div>
          <div>Expected</div><div>${money(sum(ts.filter(t => stageOf(t) === 'expected'), value))}</div>
          <div>Hours spent</div><div>${fmtH(hours(ts))}</div>
          ${p.payment ? `<div>Payment</div><div>${esc(p.payment)}</div>` : ''}
          <div>Last update</div><div>${p.updated ? fmtDate(p.updated) : '—'}</div>
        </div>
        ${open.length ? `<ul class="list" style="margin-top:10px">${open.map(t => `<li><span>${esc(t.title)}</span>${pill(t.status)}</li>`).join('')}</ul>` : ''}
        <div style="margin-top:10px"><button class="ghost" data-proj="${esc(p.id)}">See all tasks</button></div>
      </div>`;
    }).join('')}</div>`;
    $$('[data-proj]').forEach(b => b.onclick = () => { prefs.project = b.dataset.proj; prefs.status = 'all'; go('tasks'); });
  }

  function earningsTab() {
    const all = tasks();
    const t0 = today(), w0 = weekStart(), m0 = monthKey(t0);
    const days = new Map();
    const day = d => { if (!days.has(d)) days.set(d, { done: 0, hours: 0, expected: 0, approved: 0, paid: 0 }); return days.get(d); };
    for (const t of all) {
      if (t.date && (t.status === 'done' || t.hours)) {
        const r = day(t.date);
        if (t.status === 'done') r.done++;
        r.hours += Number(t.hours) || 0;
      }
      const st = stageOf(t), d = earnDate(t);
      if (st && d) day(d)[st] += value(t);
    }
    const rows = [...days.entries()].sort((a, b) => b[0].localeCompare(a[0]));
    const months = new Map();
    for (const [d, r] of rows) {
      const k = monthKey(d);
      const m = months.get(k) || { done: 0, hours: 0, expected: 0, approved: 0, paid: 0 };
      for (const f of Object.keys(m)) m[f] += r[f];
      months.set(k, m);
    }
    const earnedOn = f => sum(all.filter(t => ['approved', 'paid'].includes(stageOf(t)) && f(earnDate(t) || '')), value);
    const tot = f => sum(rows, ([, r]) => r[f]);

    const chartDays = [];
    for (let i = 29; i >= 0; i--) { const d = new Date(); d.setDate(d.getDate() - i); chartDays.push(iso(d)); }
    const vals = chartDays.map(d => { const r = days.get(d); return r ? r.approved + r.paid + r.expected : 0; });
    const max = Math.max(...vals, 1);

    const rank = { approved: 0, expected: 1 };
    const due = all.filter(t => ['expected', 'approved'].includes(stageOf(t))).sort((a, b) => (rank[stageOf(a)] - rank[stageOf(b)]) || byPayDate(a, b));
    const way = onTheWay(all);
    const payMonths = new Map();
    for (const t of due) {
      const k = t.earning.payDate ? monthKey(t.earning.payDate) : 'none';
      const m = payMonths.get(k) || { approved: 0, expected: 0 };
      m[stageOf(t)] += value(t);
      payMonths.set(k, m);
    }
    const payRows = [...payMonths.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    const money0 = n => n ? money(n) : '<span class="muted">—</span>';

    view.innerHTML = `
      <div class="grid kpis">
        ${kpi('Today', money(earnedOn(d => d === t0)), fmtDate(t0))}
        ${kpi('This week', money(earnedOn(d => d >= w0 && d <= t0)), 'from Monday')}
        ${kpi('This month', money(earnedOn(d => monthKey(d) === m0)), fmtMonth(m0))}
        ${kpi('All time', money(earnedOn(() => true)), prefs.mode === 'net' ? 'after fees and tax' : 'before fees and tax')}
        ${kpi('On the way', money(way.total), way.sub)}
      </div>
      <div class="card section">
        <h2>Last 30 days</h2>
        <div class="chart">${chartDays.map((d, i) => `<div class="col" title="${fmtDate(d)}: ${money(vals[i])}"><div class="b ${vals[i] ? '' : 'zero'}" style="height:${Math.max(2, vals[i] / max * 100)}%"></div><div class="lbl">${i % 5 === 4 || i === 29 ? fmtDate(d, false) : ''}</div></div>`).join('')}</div>
        <p class="note">Bars show approved, paid and expected money by the day the work was done or approved.</p>
      </div>
      <div class="card section">
        <h2>Day by day</h2>
        <div class="table-wrap"><table>
          <thead><tr><th>Date</th><th class="num">Tasks done</th><th class="num">Hours</th><th class="num hide-sm">Expected</th><th class="num">Approved</th><th class="num">Paid</th></tr></thead>
          <tbody>${rows.length ? rows.map(([d, r]) => `<tr><td>${fmtDate(d)}</td><td class="num">${r.done || '—'}</td><td class="num">${fmtH(r.hours)}</td><td class="num hide-sm">${money0(r.expected)}</td><td class="num">${money0(r.approved)}</td><td class="num">${money0(r.paid)}</td></tr>`).join('') : '<tr><td colspan="6" class="empty">Nothing yet.</td></tr>'}</tbody>
          <tfoot><tr><td>Total</td><td class="num">${tot('done')}</td><td class="num">${fmtH(tot('hours'))}</td><td class="num hide-sm">${money(tot('expected'))}</td><td class="num">${money(tot('approved'))}</td><td class="num">${money(tot('paid'))}</td></tr></tfoot>
        </table></div>
      </div>
      <div class="grid two section">
        <div class="card">
          <h2>By month</h2>
          <div class="table-wrap"><table>
            <thead><tr><th>Month</th><th class="num">Hours</th><th class="num">Expected</th><th class="num">Approved + paid</th></tr></thead>
            <tbody>${[...months.entries()].map(([k, m]) => `<tr><td>${fmtMonth(k)}</td><td class="num">${fmtH(m.hours)}</td><td class="num">${money0(m.expected)}</td><td class="num">${money0(m.approved + m.paid)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">Nothing yet.</td></tr>'}</tbody>
          </table></div>
        </div>
        <div class="card">
          <h2>Money on the way</h2>
          ${due.length ? `<ul class="list">${due.map(t => `<li><div><div class="title">${esc(t.title)}</div><div class="note">${projLabel(t.p)}</div><div class="note">${t.earning.payDate ? 'In the bank around ' + fmtDate(t.earning.payDate) + ' (estimate)' : 'Pay date not known yet'}</div></div><div style="text-align:right">${earnCell(t)}</div></li>`).join('')}</ul>` : '<p class="empty">Nothing waiting.</p>'}
        </div>
      </div>
      <div class="card section">
        <h2>When the money should arrive</h2>
        <div class="table-wrap"><table>
          <thead><tr><th>Month (estimate)</th><th class="num">Approved</th><th class="num">Expected</th><th class="num">Total</th></tr></thead>
          <tbody>${payRows.length ? payRows.map(([k, m]) => `<tr><td>${k === 'none' ? 'Date not known yet' : fmtMonth(k)}</td><td class="num">${money0(m.approved)}</td><td class="num">${money0(m.expected)}</td><td class="num">${money(m.approved + m.expected)}</td></tr>`).join('') : '<tr><td colspan="4" class="empty">Nothing waiting.</td></tr>'}</tbody>
          <tfoot><tr><td>Total</td><td class="num">${money(sum(payRows, ([, m]) => m.approved))}</td><td class="num">${money(sum(payRows, ([, m]) => m.expected))}</td><td class="num">${money(sum(payRows, ([, m]) => m.approved + m.expected))}</td></tr></tfoot>
        </table></div>
        <p class="note">Approved = the client has accepted the work; the money is only waiting for the payout date. Expected = not approved yet. Dates are estimates from each client's payment terms.</p>
      </div>`;
  }

  function settingsTab() {
    const s = data.settings || {};
    view.innerHTML = `
      <div class="grid two">
        <div class="card">
          <h2>Money settings</h2>
          <div class="kv">
            <div>1 US dollar</div><div>₹${fx() ? fx().toFixed(2) : '—'}</div>
            <div>Rate date</div><div>${esc(data.fx?.date || '—')} (${esc(data.fx?.source || '')})</div>
            <div>Tax set aside (Net)</div><div>${esc(s.taxPct ?? 0)}%</div>
          </div>
          <p class="note">${esc(s.taxNote || '')}</p>
          <h3 style="margin-top:14px">Fees by project</h3>
          <div class="kv">${data.projects.map(p => `<div>${esc(p.client)}</div><div>${esc(p.feesPct || 0)}%</div>`).join('')}</div>
          <p class="note"><b>Net</b> = gross − project fees − tax set aside. <b>Gross</b> = what the client pays before any cut.</p>
        </div>
        <div class="card">
          <h2>How this board updates</h2>
          <p>Every client folder on the Mac has a <code>tasks.json</code>. When a Copilot chat in any client folder changes it, the board is rebuilt, encrypted and published here within about a minute. This page also refreshes itself every 5 minutes.</p>
          <p class="note">Data built ${esc(fmtDate(data.generatedAt))}, ${new Date(data.generatedAt).toLocaleTimeString('en-GB', { timeStyle: 'short' })}. ${data.projects.length} projects, ${tasks().length} tasks.</p>
          ${(data.warnings || []).length ? `<p class="bad small">${data.warnings.map(esc).join('<br>')}</p>` : ''}
          <h3 style="margin-top:14px">This device</h3>
          <p class="note">The key is kept only in this browser. Remove it on a shared device.</p>
          <button class="ghost" id="forget">Lock this device</button>
        </div>
      </div>`;
    $('#forget').onclick = () => { if (confirm('Lock the board on this browser? You will need your password again.')) { localStorage.removeItem(KEY_STORE); showLock(''); } };
  }

  function go(tab) { prefs.tab = tab; savePrefs(); render(); window.scrollTo({ top: 0 }); }

  // ---------- wiring ----------
  $$('.tabs button').forEach(b => b.onclick = () => go(b.dataset.tab));
  $$('.seg [data-cur]').forEach(b => b.onclick = () => { prefs.cur = b.dataset.cur; savePrefs(); render(); });
  $$('.seg [data-mode]').forEach(b => b.onclick = () => { prefs.mode = b.dataset.mode; savePrefs(); render(); });
  $('#refresh').onclick = load;
  $('#keyform').onsubmit = async e => {
    e.preventDefault();
    const input = $('#keyinput'), btn = $('#keyform button'), msg = $('#lockmsg');
    const v = input.value.trim();
    if (!v) return;
    // The private link or the raw 43-character key still work.
    if (/#k=/.test(v) || /^[A-Za-z0-9_-]{43}$/.test(v)) {
      localStorage.setItem(KEY_STORE, v.replace(/^.*#k=/, ''));
      input.value = '';
      return load();
    }
    btn.disabled = true; btn.textContent = 'Opening…'; msg.textContent = '';
    try {
      localStorage.setItem(KEY_STORE, await keyFromPassword(v));
      input.value = '';
      await load();
    } catch (err) {
      msg.textContent = err.message === 'nounlock' ? 'Password login is not set up yet. Use your private link.' : 'Wrong password. Check the words and try again.';
    } finally {
      btn.disabled = false; btn.textContent = 'Open';
    }
  };
  window.addEventListener('hashchange', () => { takeKeyFromUrl(); load(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
  setInterval(() => { if (!document.hidden) load(); }, 5 * 60 * 1000);

  $$('.seg [data-cur]').forEach(b => b.classList.toggle('on', b.dataset.cur === prefs.cur));
  $$('.seg [data-mode]').forEach(b => b.classList.toggle('on', b.dataset.mode === prefs.mode));
  $$('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === prefs.tab));
  takeKeyFromUrl();
  load();
})();
