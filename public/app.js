/* BaranggEye — single-page front end (vanilla JS + Leaflet) */
const MANDAUE = [10.3236, 123.9223];
const CAT = { pothole: '🕳 Pothole', streetlight: '💡 Streetlight', drainage: '🚰 Drainage', trash: '🗑 Trash', other: '📌 Other' };
const STATUS = { reported: 'Reported', in_progress: 'In Progress', pending_verification: 'Fixed · awaiting Resibo', resolved: 'Resolved' };
const CHIP = { reported: 'Reported', in_progress: 'In Progress', pending_verification: 'Fixed · verify', resolved: 'Resolved' };
const ALL = Object.keys(CHIP);
const DEPARTMENTS = ['Engineering', 'Public Works', 'Electrical / Lighting', 'Sanitation', 'Drainage & Flood Control'];
const VIEW_NAME = { home: 'Home', map: 'Live Map', login: 'Log in', signup: 'Sign up', report: 'Report', mine: 'My Reports', tickets: 'Tickets', ticket: 'Ticket', analytics: 'Analytics', approvals: 'Approvals' };

const $app = document.getElementById('app');
const $nav = document.getElementById('nav');
let session = { token: localStorage.getItem('bg_token'), user: JSON.parse(localStorage.getItem('bg_user') || 'null') };
let map = null, markers = [], reportsCache = [];
let renderSeq = 0; // lets slow async views notice that the user already navigated away
let aiStatus = { enabled: false, duplicate_radius_m: 60 }; // filled from /api/ai/status at startup

/* ---------- LGU scope: own barangay by default, everyone's on request ---------- */
let staffScope = 'mine'; // 'mine' | 'all' | a barangay name (admin)
let barangayList = [];
const scopeQuery = () => (staffScope === 'all' ? '?scope=all' : staffScope !== 'mine' ? '?barangay=' + encodeURIComponent(staffScope) : '');
function scopeBar() {
  const u = session.user;
  if (u.role === 'lgu') {
    if (!u.barangay) return '';
    return `<div class="scopebar"><span class="muted">Showing</span>
      <button class="seg ${staffScope === 'mine' ? 'on' : ''}" data-scope="mine">📍 ${esc(u.barangay)} (mine)</button>
      <button class="seg ${staffScope === 'all' ? 'on' : ''}" data-scope="all">All barangays</button></div>`;
  }
  return `<div class="scopebar"><span class="muted">Showing</span><select id="scopesel" aria-label="Barangay">
    <option value="all" ${staffScope === 'all' || staffScope === 'mine' ? 'selected' : ''}>All barangays</option>
    ${barangayList.map((b) => `<option ${staffScope === b ? 'selected' : ''}>${esc(b)}</option>`).join('')}</select></div>`;
}
function bindScopeBar(redraw) {
  document.querySelectorAll('[data-scope]').forEach((b) => (b.onclick = () => { staffScope = b.dataset.scope; redraw(); }));
  const sel = document.getElementById('scopesel'); if (sel) sel.onchange = () => { staffScope = sel.value; redraw(); };
}
const scopeLabel = (o) => (o.barangay ? o.barangay : 'All barangays');
// LGU accounts made before barangays existed must pick theirs once
function barangayPicker() {
  const u = session.user;
  if (!u || u.role !== 'lgu' || u.barangay) return '';
  return `<section class="tile t-orange pickbgy"><h2>Which barangay do you belong to?</h2>
    <div class="muted">Pick your barangay so reports from your area are assigned to you and your dashboard shows only your area.</div>
    <div class="row"><select id="bgysel"><option value="">Choose barangay…</option>${barangayList.map((b) => `<option>${esc(b)}</option>`).join('')}</select>
    <button class="btn" id="bgysave">Save</button></div></section>`;
}
function bindBarangayPicker(done) {
  const b = document.getElementById('bgysave'); if (!b) return;
  b.onclick = async () => {
    const v = document.getElementById('bgysel').value; if (!v) return toast('Choose a barangay first.', true);
    try { const d = await api('/me/barangay', { method: 'POST', body: { barangay: v } }); session.user.barangay = d.barangay; localStorage.setItem('bg_user', JSON.stringify(session.user)); toast('Saved: ' + d.barangay); done(); }
    catch (e) { toast(e.message, true); }
  };
}

/* ---------- helpers ---------- */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const parseDate = (d) => new Date(d.replace(' ', 'T') + 'Z');
const when = (d) => parseDate(d).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
function ago(d) {
  const s = (Date.now() - parseDate(d)) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  return Math.floor(s / 86400) + 'd ago';
}
const photoUrl = (f) => '/uploads/' + encodeURIComponent(f);
const isStaff = () => session.user && session.user.role !== 'resident';
const canEditReport = (r) => session.user && (session.user.role === 'admin' || (!!session.user.barangay && r.barangay === session.user.barangay));
const bgyTag = (r) => (r.barangay ? `📍 ${esc(r.barangay)}` : '📍 Outside Mandaue');

function toast(msg, err) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 3200);
}

async function api(path, { method = 'GET', body, form } = {}) {
  const headers = {};
  if (session.token) headers.Authorization = 'Bearer ' + session.token;
  let payload;
  if (form) payload = form;
  else if (body) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch('/api' + path, { method, headers, body: payload });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && session.token) logout(true);
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}

function setSession(token, user) {
  session = { token, user };
  localStorage.setItem('bg_token', token); localStorage.setItem('bg_user', JSON.stringify(user));
}
function logout(silent) {
  session = { token: null, user: null }; staffScope = 'mine';
  localStorage.removeItem('bg_token'); localStorage.removeItem('bg_user');
  if (!silent) toast('Logged out.');
  go('home');
}

/* ---------- navigation with a back stack ---------- */
let stack = [{ view: 'home', params: {} }];

// go(): top-level jump (clears history). go(..., true): open something inside the current screen (adds a Back button).
function go(view, params = {}, push = false) {
  if (!push) stack = [];
  stack.push({ view, params });
  render();
}
function back() {
  if (stack.length > 1) { stack.pop(); render(); } else go('home');
}
function backBtn() {
  if (stack.length < 2) return '';
  const prev = stack[stack.length - 2].view;
  return `<button class="back" data-back>← Back to ${VIEW_NAME[prev] || 'previous'}</button>`;
}

function navItems() {
  const u = session.user;
  if (!u) return [['home', 'Home'], ['map', 'Live Map'], ['login', 'Log in'], ['signup', 'Sign up']];
  if (u.role === 'resident') return [['home', 'Home'], ['map', 'Live Map'], ['report', 'Report'], ['mine', 'My Reports']];
  const items = [['home', 'Home'], ['tickets', 'Tickets'], ['analytics', 'Analytics'], ['map', 'Live Map']];
  if (u.role === 'admin') items.push(['approvals', 'Approvals']);
  return items;
}
function renderNav(view) {
  const active = view === 'ticket' ? 'tickets' : view;
  $nav.innerHTML = navItems().map(([k, l]) => `<button data-nav="${k}" class="${k === active ? 'active' : ''}">${l}</button>`).join('') +
    (session.user ? `<span class="who">${esc(session.user.name)} · ${session.user.role}</span><button class="out" id="logout">Log out</button>` : '');
  const lo = document.getElementById('logout'); if (lo) lo.onclick = () => logout();
}

function render() {
  if (map) { map.remove(); map = null; }
  renderSeq++;
  let { view, params } = stack[stack.length - 1];
  const u = session.user, staff = isStaff();
  let redirect = null;
  if (!u && ['report', 'mine', 'tickets', 'ticket', 'analytics', 'approvals'].includes(view)) redirect = 'login';
  else if (u && !staff && ['tickets', 'ticket', 'analytics', 'approvals'].includes(view)) redirect = 'home';
  else if (staff && ['report', 'mine'].includes(view)) redirect = 'home';
  else if (view === 'approvals' && u && u.role !== 'admin') redirect = 'home';
  if (redirect) { stack = [{ view: redirect, params: {} }]; view = redirect; params = {}; }
  renderNav(view);
  window.scrollTo(0, 0); $app.scrollTop = 0;
  VIEWS[view](params);
}
const page = (html, cls = '') => { $app.innerHTML = `<div class="page ${cls}">${backBtn()}${html}</div>`; };

/* ---------- AI helpers ---------- */
const SEV = { low: 'Low', medium: 'Medium', high: 'High' };
const FIX_LABEL = { fixed: 'Looks fixed', not_fixed: "Doesn't look fixed", different_location: 'Photos may show different places', unclear: 'Hard to tell' };
const sevTag = (r) => (r.ai_severity ? `<span class="aitag ${r.ai_severity}" title="AI-estimated severity">🤖 ${SEV[r.ai_severity] || esc(r.ai_severity)}</span>` : '');

// Shrinks big phone photos once (max 1280px JPEG). The same bytes are used for the AI check and the submitted report,
// which makes uploads faster on mobile data and lets the server match the AI result to the report.
async function shrinkImage(file, max = 1280) {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    if (scale === 1 && file.size < 1.5 * 1024 * 1024) { bmp.close && bmp.close(); return file; }
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height); bmp.close && bmp.close();
    const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.85));
    return blob && blob.size < file.size ? blob : file;
  } catch { return file; }
}
function photoAiHtml(r) {
  if (!r.ai_category) return '';
  const diff = r.ai_category !== 'none' && r.ai_category !== 'other' && r.ai_category !== r.category;
  return `<div class="aibox"><div class="aihead">🤖 <b>AI photo check</b>
    <span class="aitag">${r.ai_category === 'none' ? 'No problem detected' : CAT[r.ai_category]}</span>
    <span class="aitag ${r.ai_severity}">Severity: ${SEV[r.ai_severity] || '?'}</span><span class="aitag">${Math.round((r.ai_confidence || 0) * 100)}% sure</span></div>
    ${r.ai_summary ? `<div>${esc(r.ai_summary)}</div>` : ''}
    ${diff ? `<div class="aiwarn">The AI category differs from the one the resident chose (${CAT[r.category]}).</div>` : ''}
    <div class="muted">AI suggestion only.</div></div>`;
}
function fixCheckHtml(r, who) {
  if (!r.ai_fix_verdict || !FIX_LABEL[r.ai_fix_verdict]) return '';
  const good = r.ai_fix_verdict === 'fixed';
  return `<div class="aibox ${good ? '' : 'warnbox'}"><div class="aihead">🤖 <b>AI fix check</b>
    <span class="aitag ${good ? 'low' : 'high'}">${FIX_LABEL[r.ai_fix_verdict]}</span><span class="aitag">${Math.round((r.ai_fix_confidence || 0) * 100)}% sure</span></div>
    ${r.ai_fix_note ? `<div>${esc(r.ai_fix_note)}</div>` : ''}
    <div class="muted">${who === 'resident' ? 'The AI can be wrong. Your vote is what counts.' : 'AI suggestion only. Check the photos yourself.'}</div></div>`;
}

/* ---------- filters (shared colour-coded chips) ---------- */
const FILTERS = {
  map: { set: new Set(ALL), refresh: () => {} },
  tickets: { set: new Set(ALL), refresh: () => {} },
  mine: { set: new Set(ALL), refresh: () => {} },
};
const countBy = (list) => list.reduce((a, r) => ((a[r.status] = (a[r.status] || 0) + 1), a), {});
function chipsHtml(scope, counts, showCounts = true) {
  const nm = (n) => (showCounts ? ` <b>${n}</b>` : '');
  const set = FILTERS[scope].set, all = set.size === ALL.length;
  const total = ALL.reduce((a, k) => a + (counts[k] || 0), 0);
  return `<button class="chip all ${all ? 'on' : ''}" data-chip="all" data-scope="${scope}">All${nm(total)}</button>` +
    ALL.map((k) => `<button class="chip ${k} ${!all && set.has(k) ? 'on' : ''}" data-chip="${k}" data-scope="${scope}"><span class="dot ${k}"></span>${CHIP[k]}${nm(counts[k] || 0)}</button>`).join('');
}
function toggleFilter(set, key) {
  if (key === 'all') { ALL.forEach((k) => set.add(k)); return; }
  if (set.size === ALL.length) { set.clear(); set.add(key); }
  else if (set.has(key)) { set.delete(key); if (!set.size) ALL.forEach((k) => set.add(k)); }
  else set.add(key);
}

/* ---------- global click handling ---------- */
function openReport(id) {
  if (isStaff()) go('ticket', { id }, true);
  else go('map', { focus: id }, true);
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-back]'); if (b) { e.preventDefault(); back(); return; }
  const n = e.target.closest('[data-nav]'); if (n) { e.preventDefault(); go(n.dataset.nav, {}, n.hasAttribute('data-push')); return; }
  const c = e.target.closest('[data-chip]'); if (c) { const f = FILTERS[c.dataset.scope]; toggleFilter(f.set, c.dataset.chip); f.refresh(); return; }
  const o = e.target.closest('[data-open]'); if (o) { openReport(+o.dataset.open); return; }
  const fill = e.target.closest('[data-fill]');
  if (fill) { const [em, pw] = fill.dataset.fill.split('|'); document.querySelector('[name=email]').value = em; document.querySelector('[name=password]').value = pw; }
});

/* ---------- auth ---------- */
function viewLogin() {
  page(`<h1>Log in</h1><form class="tile stack" id="f">
    <div><label>Email</label><input name="email" type="email" required autocomplete="email"></div>
    <div><label>Password</label><input name="password" type="password" required autocomplete="current-password"></div>
    <div class="error" id="err"></div>
    <button class="btn">Log in</button>
    <p class="muted">No account? <a href="#" data-nav="signup" data-push>Sign up</a></p></form>`, 'narrow');
  document.getElementById('f').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const d = await api('/login', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
      setSession(d.token, d.user); toast('Welcome, ' + d.user.name + '!'); go('home');
    } catch (er) { document.getElementById('err').textContent = er.message; }
  };
}
function viewSignup() {
  page(`<h1>Create account</h1><form class="tile stack" id="f">
    <div><label>Full name</label><input name="name" required></div>
    <div><label>Email</label><input name="email" type="email" required autocomplete="email"></div>
    <div><label>Contact number</label><input name="phone" type="tel" required></div>
    <div><label>Password (6+ characters)</label><input name="password" type="password" minlength="6" required autocomplete="new-password"></div>
    <div><label>I am a…</label><select name="role"><option value="resident">Resident</option><option value="lgu">LGU / Barangay staff (needs admin approval)</option></select></div>
    <div id="bgywrap" hidden><label>Your barangay</label><select name="barangay"><option value="">Choose barangay…</option>${barangayList.map((b) => `<option>${esc(b)}</option>`).join('')}</select>
      <div class="muted" style="font-size:.82rem;margin-top:4px">Reports pinned inside your barangay are assigned to you.</div></div>
    <div class="error" id="err"></div>
    <button class="btn">Sign up</button>
    <p class="muted">Already registered? <a href="#" data-nav="login" data-push>Log in</a></p></form>`, 'narrow');
  const roleSel = document.querySelector('[name=role]');
  roleSel.onchange = () => { document.getElementById('bgywrap').hidden = roleSel.value !== 'lgu'; };
  document.getElementById('f').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const d = await api('/signup', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
      if (d.pending) { toast(d.message); return go('login'); }
      setSession(d.token, d.user); toast('Account created!'); go('home');
    } catch (er) { document.getElementById('err').textContent = er.message; }
  };
}

/* ---------- home (bento overview) ---------- */
// Logged-out visitors get a plain cover page only (no stats).
function viewCover() {
  $app.innerHTML = `<div class="page cover"><section class="tile t-orange cover-tile">
    <span class="brand-eye big"><img src="/logo.png" alt="BaranggEye logo"></span>
    <h1>BaranggEye</h1>
    <p class="tag">Making barangays better, one pin at a time.</p>
    <p class="blurb">See a problem on your street? Report it, track it, and verify that it is actually fixed.</p>
    <div class="row"><button class="btn orange" data-nav="login" data-push>Log in</button><button class="btn" data-nav="signup" data-push>Sign up</button></div>
  </section></div>`;
}

// Residents only get what they need: report, follow their own reports, vote on fixes, see the map. No stats.
async function viewResidentHome() {
  const seq = renderSeq, u = session.user;
  page('<div class="loading">Loading…</div>');
  let mine, all;
  try { [mine, all] = (await Promise.all([api('/my/reports'), api('/reports')])).map((d) => d.reports); } catch (e) { return toast(e.message, true); }
  if (seq !== renderSeq) return;
  const toVerify = all.filter((r) => r.status === 'pending_verification' && !r.my_vote).slice(0, 4);
  const recent = mine.slice(0, 3);
  const row = (r, extra = '') => `<div class="item" data-open="${r.id}"><span class="dot ${r.status}"></span>
    <div class="grow"><b>${CAT[r.category]}</b><div class="meta">${esc(r.address) || 'No address'} · ${ago(r.created_at)}</div></div>${extra || `<span class="badge ${r.status}">${CHIP[r.status]}</span>`}</div>`;
  $app.innerHTML = `<div class="page"><div class="bento resident">
    <section class="tile t-orange span2 hero rhero"><div><div class="eyebrow">Hello, ${esc(u.name.split(' ')[0])} 👋</div><h2>Spot a problem?</h2>
      <div class="muted">Snap a photo, drop a pin, and your barangay gets it automatically.</div></div>
      <div><button class="btn orange big" data-nav="report" data-push>Report an issue →</button></div></section>
    <section class="tile t-blue span2"><h2>Fixes to verify</h2><div class="tsub">Was it really fixed? Your vote counts.</div>
      ${toVerify.length ? toVerify.map((r) => row(r, '<span class="badge pending_verification">Verify</span>')).join('') : '<div class="empty">Nothing waiting for your vote.</div>'}</section>
    <section class="tile span2"><h2>My latest reports</h2><div class="tsub">Where your reports stand</div>
      ${recent.length ? recent.map((r) => row(r)).join('') + `<div style="margin-top:8px"><a href="#" data-nav="mine" data-push>See all my reports →</a></div>` : '<div class="empty">You have not reported anything yet.</div>'}</section>
    <section class="tile t-navy span2 cta"><h2>Live map</h2><div class="muted">See what has been reported around you and upvote the issues that matter.</div>
      <div><button class="btn orange" data-nav="map" data-push>Open the map →</button></div></section>
  </div></div>`;
}

async function viewHome() {
  if (!session.user) return viewCover();
  if (!isStaff()) return viewResidentHome();
  const seq = renderSeq;
  page('<div class="loading">Loading overview…</div>');
  if (!barangayList.length) { try { barangayList = (await api('/barangays')).barangays; } catch {} }
  let o;
  try { o = await api('/overview' + scopeQuery()); } catch (e) { return toast(e.message, true); }
  if (seq !== renderSeq) return;
  const u = session.user;
  const b = o.by_status;

  // resolution-rate ring
  const rate = o.success_rate;
  const R = 58, C = 2 * Math.PI * R, dash = rate == null ? 0 : (rate / 100) * C;
  const ring = `<svg class="ring" viewBox="0 0 150 150" role="img" aria-label="Resolution rate">
    <circle cx="75" cy="75" r="${R}" fill="none" stroke="rgba(255,255,255,.28)" stroke-width="16"/>
    <circle cx="75" cy="75" r="${R}" fill="none" stroke="#fff" stroke-width="16" stroke-linecap="round" stroke-dasharray="${dash} ${C}" transform="rotate(-90 75 75)"/>
    <text x="75" y="84" text-anchor="middle" fill="#fff" font-size="34" font-weight="800">${rate == null ? '—' : Math.round(rate) + '%'}</text></svg>`;

  let trend;
  if (o.prev7 === 0) trend = o.last7 ? `${o.last7} new report${o.last7 > 1 ? 's' : ''} this week` : 'No new reports this week';
  else { const p = Math.round(((o.last7 - o.prev7) / o.prev7) * 100); trend = `${p >= 0 ? '▲' : '▼'} ${Math.abs(p)}% new reports vs previous 7 days`; }

  const maxDay = Math.max(1, ...o.daily.map((d) => d.count));
  const bars = o.daily.map((d, i) => {
    const wd = new Date(d.date + 'T00:00:00').toLocaleDateString([], { weekday: 'short' });
    return `<div class="col ${i === o.daily.length - 1 ? 'today' : ''}"><span class="n">${d.count}</span><div class="barwrap"><i style="height:${Math.max(4, (d.count / maxDay) * 100)}%"></i></div><small>${wd}</small></div>`;
  }).join('');

  const greet = `Hello, ${esc(u.name.split(' ')[0])} 👋 · ${esc(scopeLabel(o))}`;
  const where = (r) => (o.barangay ? '' : ` · ${r.barangay ? esc(r.barangay) : 'outside Mandaue'}`);
  const bgyTile = o.barangays && o.barangays.length ? `<section class="tile span2"><h2>By barangay</h2><div class="tsub">Barangays with the most open issues</div>
    ${o.barangays.map((x) => `<div class="catrow"><span>${esc(x.barangay)}</span><div class="cattrack"><i style="width:${(x.total / Math.max(1, o.barangays[0].total)) * 100}%"><s style="width:${(x.resolved / x.total) * 100}%"></s></i></div><span class="n">${x.open} open</span></div>`).join('')}</section>` : '';
  const maxCat = Math.max(1, ...o.categories.map((c) => c.total));
  const cats = o.categories.length ? o.categories.map((c) => `<div class="catrow"><span>${CAT[c.category] || c.category}</span>
    <div class="cattrack"><i style="width:${(c.total / maxCat) * 100}%"><s style="width:${(c.resolved / c.total) * 100}%"></s></i></div>
    <span class="n">${c.resolved}/${c.total} fixed</span></div>`).join('') : '<div class="empty">No reports yet.</div>';

  const prio = o.priority.length ? o.priority.map((r, i) => `<div class="item" data-open="${r.id}"><span class="rank ${r.status}">${i + 1}</span>
    <div class="grow"><b>${CAT[r.category]}</b><div class="meta">${esc(r.address) || 'No address'}${r.department ? ' · ' + esc(r.department) : ' · unassigned'}${where(r)}</div></div>
    <span class="up">▲ ${r.upvotes}</span><span class="age">${Math.floor(r.age_days)}d open</span></div>`).join('') : '<div class="empty">Nothing waiting. 🎉</div>';

  const latest = o.latest.length ? o.latest.map((r) => `<div class="item" data-open="${r.id}"><span class="dot ${r.status}"></span>
    <div class="grow"><b>${CAT[r.category]}</b><div class="meta">${esc(r.address) || 'No address'} · ${ago(r.created_at)}${where(r)}</div></div>
    <span class="badge ${r.status}">${CHIP[r.status]}</span></div>`).join('') : '<div class="empty">No reports yet.</div>';

  const depts = o.departments.length ? o.departments.map((d) => `<div class="deptrow"><span>${esc(d.department)}</span><b>${d.c} active</b></div>`).join('') : '<div class="empty">No department assigned yet.</div>';

  const a = o.attention;
  const cta = `<h2>Ticket queue</h2><div class="muted">Assign departments, update progress and send fixes to Resibo Verify.</div><div><button class="btn orange" data-nav="tickets" data-push>Open tickets →</button></div>`;

  $app.innerHTML = `<div class="page">${scopeBar()}<div class="bento">${barangayPicker()}
    <section class="tile t-orange span2 row2 hero">
      <div><div class="eyebrow">${greet}</div><h2>Resolution rate</h2></div>
      <div class="ringrow">${ring}<div><div class="bignum">${b.resolved}<span style="font-size:1.4rem;opacity:.8"> / ${o.total}</span></div>
        <div>reports resolved &amp; verified by residents</div><span class="pillnote">${trend}</span></div></div>
      <div class="muted">Success rate = resolved reports ÷ all reports in ${esc(scopeLabel(o))}.</div>
    </section>
    <section class="tile t-blue span2"><h2>Status board</h2><div class="tsub">Where every report stands right now</div>
      <div class="statgrid">${ALL.map((k) => `<div class="statpill ${k}"><b>${b[k]}</b><span><span class="dot ${k}"></span>${CHIP[k]}</span></div>`).join('')}</div></section>
    <section class="tile t-navy"><h2>Needs attention</h2>
      <div class="attn ${a.unassigned ? 'warn' : 'ok'}"><b>${a.unassigned}</b><span>new reports with no department</span></div>
      <div class="attn ${a.aging ? 'warn' : 'ok'}"><b>${a.aging}</b><span>open for ${o.aging_days}+ days</span></div>
      <div class="attn ${a.awaiting_verification ? 'mid' : 'ok'}"><b>${a.awaiting_verification}</b><span>fixes waiting on residents</span></div></section>
    <section class="tile"><h2>Avg. time to resolve</h2><div class="tsub">From report to community-verified</div>
      <div class="mid-num">${o.avg_resolution_days == null ? '—' : o.avg_resolution_days + ' <span style="font-size:1.2rem">days</span>'}</div>
      <div class="muted" style="margin-top:6px">${b.resolved} closed so far</div></section>
    <section class="tile t-orange span2 row2 chart-tile"><h2>Reports this week</h2><div class="tsub">${o.last7} new in the last 7 days</div><div class="chart">${bars}</div></section>
    <section class="tile span2 row2"><h2>Priority queue</h2><div class="tsub">Open issues ranked by community upvotes, oldest first</div>${prio}</section>
    <section class="tile t-blue span2 row2"><h2>Latest reports</h2><div class="tsub">Newest first</div>${latest}</section>
    <section class="tile span2"><h2>By category</h2><div class="tsub">Green = fixed &amp; verified</div>${cats}</section>
    ${bgyTile}
    <section class="tile t-navy"><h2>Departments at work</h2>${depts}</section>
    <section class="tile t-orange cta">${cta}</section>
  </div></div>`;
  bindScopeBar(viewHome); bindBarangayPicker(viewHome);
}

/* ---------- map ---------- */
function pinIcon(r) {
  const mark = r.status === 'resolved' ? '✓' : r.status === 'pending_verification' ? '?' : '';
  return L.divIcon({ className: '', html: `<div class="pin ${r.status}"><span>${mark}</span></div>`, iconSize: [28, 28], iconAnchor: [14, 28] });
}
async function viewMap(params = {}) {
  const seq = renderSeq;
  $app.innerHTML = `<div class="mapview"><div class="toolbar tile">${backBtn()}<div class="chips" id="mchips"></div></div>
    <div class="map-wrap"><div id="map"></div><div class="detail" id="detail" hidden></div></div></div>`;
  map = L.map('map').setView(MANDAUE, 14);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' }).addTo(map);
  FILTERS.map.refresh = () => { drawMarkers(); drawChips(); };
  try { reportsCache = (await api('/reports')).reports; } catch (e) { return toast(e.message, true); }
  if (seq !== renderSeq) return;
  drawChips(); drawMarkers(true);
  if (params.focus) {
    const r = reportsCache.find((x) => x.id === params.focus);
    if (r) { map.setView([r.lat, r.lng], 17, { animate: false }); showDetail(r.id); }
  }
}
function drawChips() { const el = document.getElementById('mchips'); if (el) el.innerHTML = chipsHtml('map', countBy(reportsCache), isStaff()); }
async function refreshMap() {
  try { reportsCache = (await api('/reports')).reports; } catch (e) { return toast(e.message, true); }
  drawChips(); drawMarkers();
}
function drawMarkers(fit) {
  if (!map) return;
  markers.forEach((m) => m.remove()); markers = [];
  reportsCache.filter((r) => FILTERS.map.set.has(r.status)).forEach((r) => {
    const m = L.marker([r.lat, r.lng], { icon: pinIcon(r), title: CAT[r.category] }).addTo(map);
    m.on('click', () => showDetail(r.id)); markers.push(m);
  });
  if (fit && reportsCache.length) map.fitBounds(L.latLngBounds(reportsCache.map((r) => [r.lat, r.lng])).pad(0.3), { maxZoom: 16, animate: false });
}
async function showDetail(id) {
  const box = document.getElementById('detail'); if (!box) return;
  let r;
  try { r = (await api('/reports/' + id)).report; } catch (e) { return toast(e.message, true); }
  const u = session.user, isRes = u && u.role === 'resident';
  const pct = Math.min(100, (r.verifies / r.verify_needed) * 100);
  // Before/After photos show as soon as the LGU has uploaded an after photo, whatever the status
  const photosHtml = r.after_photo
    ? `<div class="photos" style="margin-top:10px"><figure><figcaption>Before</figcaption><img src="${photoUrl(r.photo)}" alt="Before"></figure>
       <figure><figcaption>After</figcaption><img src="${photoUrl(r.after_photo)}" alt="After"></figure></div>`
    : `<img style="margin-top:10px" src="${photoUrl(r.photo)}" alt="Report photo">`;
  let verifyHtml = '';
  if (r.status === 'pending_verification') {
    verifyHtml = `<h2>Resibo Verify</h2>
      <p class="muted">${r.verifies} of ${r.verify_needed} verifications needed to close · ${r.disputes} disputes</p>
      <div class="progress"><i style="width:${pct}%"></i></div>
      ${isRes ? `<div class="stack" style="margin-top:12px"><textarea id="vnote" placeholder="Community notes (optional)"></textarea>
        <div class="row"><button class="btn green grow" data-vote="verify">${r.my_vote === 'verify' ? '✓ Verified' : 'Verify'}</button>
        <button class="btn red grow" data-vote="dispute">${r.my_vote === 'dispute' ? '✗ Disputed' : 'Dispute'}</button></div></div>`
        : `<p class="muted"><a href="#" data-nav="login" data-push>Log in</a> as a resident to verify.</p>`}`;
  } else if (r.status === 'resolved') {
    verifyHtml = `<h2>Verified by the community ✓</h2>`;
  } else if (r.after_photo) {
    verifyHtml = `<p class="muted">The LGU has uploaded an “after” photo. Residents can verify once the ticket is marked as fixed.</p>`;
  }
  box.innerHTML = `<button class="back" data-close>← Back to map</button>
    <h2>${CAT[r.category]}</h2>
    <span class="badge ${r.status}">${STATUS[r.status]}</span> ${sevTag(r)}
    ${photosHtml}${fixCheckHtml(r, 'resident')}
    <p>${esc(r.description) || '<span class="muted">No description.</span>'}</p>
    <p class="muted">📍 ${esc(r.address) || r.lat.toFixed(5) + ', ' + r.lng.toFixed(5)}<br>${r.barangay ? 'Barangay ' + esc(r.barangay) + '<br>' : ''}Reported by ${reporterText(r)} · ${when(r.created_at)}
      ${r.department ? `<br>Department: ${esc(r.department)}` : ''}</p>
    ${r.lgu_notes ? `<div class="tile" style="background:var(--soft);padding:12px 14px;border-radius:16px"><b>LGU notes</b><br>${esc(r.lgu_notes).replace(/\n/g, '<br>')}</div>` : ''}
    <p><button class="btn secondary small upv" id="upv" ${isRes ? '' : 'disabled'}>▲ <span id="upc">${r.upvotes}</span> ${r.my_upvote ? 'Upvoted' : 'Upvote'}</button>
      ${isRes ? '' : '<span class="muted"> Log in as a resident to upvote.</span>'}</p>
    ${verifyHtml}${historyHtml(r)}`;
  box.hidden = false;
  box.querySelector('[data-close]').onclick = (ev) => { ev.stopPropagation(); box.hidden = true; };
  if (isRes) document.getElementById('upv').onclick = async () => {
    try { await api(`/reports/${r.id}/upvote`, { method: 'POST' }); showDetail(r.id); refreshMap(); } catch (e) { toast(e.message, true); }
  };
  box.querySelectorAll('[data-vote]').forEach((bt) => (bt.onclick = async () => {
    try {
      const d = await api(`/reports/${r.id}/vote`, { method: 'POST', body: { vote: bt.dataset.vote, note: document.getElementById('vnote').value } });
      toast(d.status === 'resolved' ? 'Ticket closed — verified by the community! 🎉' : d.status === 'in_progress' ? 'Fix disputed — ticket reopened.' : 'Your Resibo vote was recorded.');
      showDetail(r.id); refreshMap();
    } catch (e) { toast(e.message, true); }
  }));
}

/* ---------- resident: report (with AI photo check + duplicate detector) ---------- */
function viewReport() {
  page(`<h1>Report an issue</h1>
    <div class="pick-hint">1) Tap the map to drop a pin, or use “My location”. 2) Add a photo and details below.</div>
    <div id="pickmap"></div>
    <form class="tile stack" id="f" style="margin-top:14px">
      <div class="row"><div class="grow"><label>Location</label><input name="address" id="addr" placeholder="Pin a spot on the map…"></div>
      <button type="button" class="btn secondary small" id="loc">📍 My location</button></div>
      <div class="row"><div class="grow"><label>Problem</label><select name="category" id="cat" required>
        <option value="">Choose a category…</option>${Object.entries(CAT).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></div>
      <div class="grow"><label>Photo</label><input name="photo" id="photo" type="file" accept="image/*" capture="environment" required></div></div>
      <img id="pprev" class="pprev" alt="Your photo" hidden>
      <div id="bgychip" class="bgychip" hidden></div>
      <div id="aibox" class="aibox" hidden></div>
      <div id="dup"></div>
      <div><label>Description</label><textarea name="description" id="desc" placeholder="What's wrong? Any landmarks?"></textarea></div>
      <label class="check"><input type="checkbox" name="anonymous"> <span>Report anonymously <span class="muted">(other residents can't see your name; barangay staff still can)</span></span></label>
      <div class="error" id="err"></div>
      <button class="btn">Submit report</button></form>`);
  map = L.map('pickmap').setView(MANDAUE, 15);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' }).addTo(map);

  const catEl = document.getElementById('cat'), descEl = document.getElementById('desc'), photoEl = document.getElementById('photo');
  const aiBox = document.getElementById('aibox'), dupBox = document.getElementById('dup'), prev = document.getElementById('pprev');
  let pin = null, pos = null, photoBlob = null, photoReady = Promise.resolve(), ai = null, aiSeq = 0, dupSeq = 0, dupTimer = null, prevUrl = null;

  /* --- AI photo check --- */
  function renderAi(state) {
    if (!aiStatus.enabled || !state) { aiBox.hidden = true; return; }
    aiBox.hidden = false; aiBox.className = 'aibox';
    if (state.loading) { aiBox.innerHTML = '<span class="spinner" aria-hidden="true"></span> <b>Checking your photo…</b> <span class="muted">(this takes a few seconds)</span>'; return; }
    if (state.error) { aiBox.innerHTML = `🤖 ${esc(state.error)}`; return; }
    if (state.category === 'none') {
      aiBox.className = 'aibox warnbox';
      aiBox.innerHTML = `<div class="aihead">🤖 <b>AI photo check</b></div>The AI couldn't find a public infrastructure problem in this photo. Double-check that you picked the right photo.`;
      return;
    }
    const mismatch = catEl.value && catEl.value !== state.category && state.category !== 'other' && state.confidence >= 0.7;
    aiBox.innerHTML = `<div class="aihead">🤖 <b>AI photo check</b> <span class="aitag">${CAT[state.category]}</span>
      <span class="aitag ${state.severity}">Severity: ${SEV[state.severity]}</span><span class="aitag">${Math.round(state.confidence * 100)}% sure</span></div>
      ${state.summary ? `<div>${esc(state.summary)}</div>` : ''}
      ${mismatch ? `<div class="aiwarn">The AI thinks this looks like ${CAT[state.category]}, but you picked ${CAT[catEl.value]}. Double-check?</div>` : ''}
      <div class="muted">AI suggestion only. You can change anything before submitting.</div>`;
  }
  function applyAi() { // pre-fill, but never overwrite what the resident already chose or typed
    if (!ai || ai.category === 'none') return;
    if (!catEl.value && CAT[ai.category]) catEl.value = ai.category;
    if (!descEl.value.trim() && ai.summary) descEl.value = ai.summary;
  }
  // Streams the model's answer (newline-delimited JSON events) and shows it live, then returns the final structured result.
  async function streamAnalyze(fd, seq) {
    const res = await fetch('/api/ai/analyze-photo-stream', { method: 'POST', headers: { Authorization: 'Bearer ' + session.token }, body: fd });
    if (res.status === 401) { logout(true); throw new Error('Please log in again.'); }
    if (!res.ok || !res.body) throw new Error('The AI check is unavailable right now. You can fill in the details yourself.');
    const reader = res.body.getReader(), dec = new TextDecoder();
    let buf = '', live = '', final = null;
    const showLive = () => { if (seq === aiSeq && live) aiBox.innerHTML = `🤖 <b>AI is reading your photo…</b><pre class="stream">${esc(live)}</pre>`; };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
        if (!line) continue;
        let ev; try { ev = JSON.parse(line); } catch { continue; }
        if (ev.type === 'chunk') { live += ev.text; showLive(); }
        else if (ev.type === 'reset') live = '';
        else if (ev.type === 'result' || ev.type === 'error') final = ev;
      }
    }
    if (!final) throw new Error('The AI check was interrupted. You can fill in the details yourself.');
    return final;
  }
  photoEl.onchange = () => {
    const file = photoEl.files[0];
    photoBlob = null; ai = null; aiSeq++; renderAi(null); prev.hidden = true;
    if (!file) { scheduleDup(0); return; }
    photoReady = (async () => {
      photoBlob = await shrinkImage(file);
      if (prevUrl) URL.revokeObjectURL(prevUrl);
      prevUrl = URL.createObjectURL(photoBlob); prev.src = prevUrl; prev.hidden = false;
      if (aiStatus.enabled) {
        const seq = ++aiSeq; renderAi({ loading: true });
        try {
          const fd = new FormData(); fd.set('photo', photoBlob, 'photo.jpg');
          const d = await streamAnalyze(fd, seq);
          if (seq !== aiSeq) return;
          if (d.error) renderAi({ error: d.error });
          else if (d.enabled) { ai = d; applyAi(); renderAi(ai); }
        } catch (e) { if (seq === aiSeq) renderAi({ error: e.message }); }
      }
      scheduleDup(0);
    })();
  };

  /* --- duplicate detector --- */
  function scheduleDup(ms = 500) { clearTimeout(dupTimer); dupTimer = setTimeout(checkDup, ms); }
  async function checkDup() {
    if (!pos) { dupBox.innerHTML = ''; return; }
    const seq = ++dupSeq;
    const fd = new FormData(); fd.set('lat', pos.lat); fd.set('lng', pos.lng); fd.set('category', catEl.value); fd.set('description', descEl.value);
    if (photoBlob) fd.set('photo', photoBlob, 'photo.jpg');
    try { const d = await api('/ai/duplicates', { method: 'POST', form: fd }); if (seq === dupSeq) renderDup(d); } catch { /* the form still works without it */ }
  }
  function renderDup(d) {
    if (!d.candidates.length) { dupBox.innerHTML = `<div class="dupok">✓ No similar open reports within ${d.radius_m} m.</div>`; return; }
    dupBox.innerHTML = `<div class="dupbox"><h3>⚠ This may already be reported</h3>
      <div class="muted">Upvoting an existing report helps the barangay prioritise it and keeps the map tidy. If yours is different, just submit.</div>
      ${d.candidates.map((c) => `<div class="dupitem"><img src="${photoUrl(c.photo)}" alt="">
        <div><b>${CAT[c.category]}</b> <span class="aitag ${c.level === 'likely' ? 'high' : ''}">${c.level === 'likely' ? 'Likely the same' : 'Possibly the same'}</span>
          <div class="meta">${c.distance_m} m away · ${CHIP[c.status]} · ▲ ${c.upvotes}</div>
          ${c.ai ? `<div class="meta">🤖 Photo comparison: ${c.ai.same_issue ? 'same issue' : 'different'} (${Math.round(c.ai.confidence * 100)}%)${c.ai.reason ? ' — ' + esc(c.ai.reason) : ''}</div>` : ''}</div>
        ${c.my_upvote ? '<span class="aitag low">✓ Upvoted</span>' : `<button type="button" class="btn small" data-dup-up="${c.id}">▲ Upvote instead</button>`}</div>`).join('')}</div>`;
  }
  dupBox.onclick = async (e) => {
    const b = e.target.closest('[data-dup-up]'); if (!b) return;
    b.disabled = true;
    try { await api(`/reports/${b.dataset.dupUp}/upvote`, { method: 'POST' }); toast('Upvoted. Thanks for not creating a duplicate! 🙌'); checkDup(); }
    catch (er) { toast(er.message, true); b.disabled = false; }
  };
  catEl.onchange = () => { renderAi(ai); scheduleDup(); };
  descEl.oninput = () => scheduleDup(900);

  /* --- map pin + location --- */
  const place = async (ll, zoom) => {
    pos = ll; if (pin) pin.setLatLng(ll); else pin = L.marker(ll, { draggable: true }).addTo(map).on('dragend', () => place(pin.getLatLng()));
    if (zoom) map.setView(ll, 17);
    document.getElementById('addr').value = `${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)}`;
    scheduleDup();
    api(`/locate?lat=${ll.lat}&lng=${ll.lng}`).then((d) => {
      if (pos !== ll) return; const c = document.getElementById('bgychip'); if (!c) return;
      c.hidden = false; c.className = 'bgychip' + (d.barangay ? '' : ' out');
      c.innerHTML = d.barangay ? `📍 This will be sent to the <b>Barangay ${esc(d.barangay)}</b> LGU.` : '⚠ This pin is outside Mandaue City, so no barangay LGU will be assigned. Move the pin if that is wrong.';
    }).catch(() => {});
    try { // best-effort street name
      const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${ll.lat}&lon=${ll.lng}`);
      const j = await r.json(); const el = document.getElementById('addr');
      if (j.display_name && el && pos === ll) el.value = j.display_name.split(',').slice(0, 3).join(',').trim();
    } catch {}
  };
  map.on('click', (e) => place(e.latlng));
  document.getElementById('loc').onclick = () => {
    if (!navigator.geolocation) return toast('Location is not available on this device.', true);
    navigator.geolocation.getCurrentPosition((p) => place(L.latLng(p.coords.latitude, p.coords.longitude), true), () => toast('Could not get your location. Tap the map instead.', true), { enableHighAccuracy: true, timeout: 10000 });
  };

  document.getElementById('f').onsubmit = async (e) => {
    e.preventDefault();
    const err = document.getElementById('err');
    if (!pos) { err.textContent = 'Drop a pin on the map first.'; return; }
    const btn = e.target.querySelector('button.btn'); btn.disabled = true;
    await photoReady;
    const fd = new FormData(e.target); fd.set('lat', pos.lat); fd.set('lng', pos.lng);
    if (photoBlob) fd.set('photo', photoBlob, 'photo.jpg');
    try { const d = await api('/reports', { method: 'POST', form: fd }); toast(d.barangay ? `Report sent to Barangay ${d.barangay}.` : 'Report submitted.'); go('mine'); }
    catch (ex) { err.textContent = ex.message; btn.disabled = false; }
  };
}

/* ---------- reporter name + history timeline (shared by the map panel and the ticket page) ---------- */
function reporterText(r) {
  if (!r.anonymous) return esc(r.reporter);
  return r.reporter === 'Anonymous' ? 'Anonymous' : esc(r.reporter) + ' <span class="muted">🔒 anonymous to the public</span>';
}
const EV_ICON = { reported: '📝', status: '🔄', department: '🏢', notes: '💬', after_photo: '📷', ai_fix: '🤖', vote: '🗳️', resolved: '✅', reopened: '↩️' };
function historyHtml(r) {
  const ev = r.events || [];
  if (!ev.length) return '';
  return `<h2 style="margin-top:18px">History</h2><ol class="timeline">${ev.map((e) => `<li><span class="ti">${EV_ICON[e.type] || '•'}</span>
    <div><div>${esc(e.detail)}</div><div class="muted tmeta">${e.actor ? esc(e.actor) + (e.role === 'lgu' ? ' · LGU' : e.role === 'admin' ? ' · Admin' : '') : e.type === 'ai_fix' ? 'AI' : 'System'} · ${when(e.created_at)}</div></div></li>`).join('')}</ol>`;
}

/* ---------- ticket rows (one list, colour-coded) ---------- */
function ticketRow(r) {
  return `<div class="trow ${r.status}" data-open="${r.id}"><img src="${photoUrl(r.photo)}" alt="">
    <div><h3>${CAT[r.category]} <span class="badge ${r.status}">${CHIP[r.status]}</span>${sevTag(r)}</h3>
    <div class="meta">${esc(r.address) || 'No address'}</div>
    <div class="meta">${isStaff() ? bgyTag(r) + ' · ' : ''}${ago(r.created_at)}${r.department ? ' · ' + esc(r.department) : ''}${r.status === 'pending_verification' ? ` · ${r.verifies}/${r.verify_needed} verified` : ''}</div></div>
    <div class="side">▲ ${r.upvotes}<small>upvotes</small></div></div>`;
}
function filteredList(scope, reports, emptyMsg) {
  const f = FILTERS[scope].set;
  const rows = reports.filter((r) => f.has(r.status));
  return rows.length ? rows.map(ticketRow).join('') : `<div class="tile muted">${emptyMsg}</div>`;
}

/* ---------- resident: my reports ---------- */
async function viewMine() {
  const seq = renderSeq;
  page('<h1>My Reports</h1><div class="loading">Loading…</div>');
  let reports;
  try { reports = (await api('/my/reports')).reports; } catch (e) { return toast(e.message, true); }
  if (seq !== renderSeq) return;
  if (!reports.length) {
    page('<h1>My Reports</h1><div class="tile">You have not reported anything yet. <a href="#" data-nav="report" data-push>Report an issue</a></div>');
    return;
  }
  page(`<h1>My Reports</h1><div class="chips listtop" id="chips"></div><div class="list" id="l"></div>`);
  const draw = () => {
    document.getElementById('chips').innerHTML = chipsHtml('mine', countBy(reports), false);
    document.getElementById('l').innerHTML = filteredList('mine', reports, 'No reports match this filter.');
  };
  FILTERS.mine.refresh = draw; draw();
}

/* ---------- LGU: tickets (single list + colour filter) ---------- */
async function viewTickets() {
  const seq = renderSeq;
  page('<h1>Tickets</h1><div class="loading">Loading…</div>');
  if (!barangayList.length) { try { barangayList = (await api('/barangays')).barangays; } catch {} }
  let reports, meta;
  try { meta = await api('/lgu/reports' + scopeQuery()); reports = meta.reports; } catch (e) { return toast(e.message, true); }
  if (seq !== renderSeq) return;
  page(`<h1>Tickets · ${esc(scopeLabel(meta))}</h1>${scopeBar()}${barangayPicker()}<p class="sub">All reports in one list, most upvoted first. Tap the colours to filter.${meta.barangay ? '' : ' Tickets from other barangays are view-only.'}</p>
    <div class="chips listtop" id="chips"></div><div class="list" id="l"></div>`);
  const draw = () => {
    document.getElementById('chips').innerHTML = chipsHtml('tickets', countBy(reports));
    document.getElementById('l').innerHTML = filteredList('tickets', reports, 'No tickets match this filter.');
  };
  FILTERS.tickets.refresh = draw; draw();
  bindScopeBar(viewTickets); bindBarangayPicker(viewTickets);
}

async function viewTicket({ id }) {
  const seq = renderSeq;
  page('<div class="loading">Loading ticket…</div>');
  let r;
  try { r = (await api('/reports/' + id)).report; } catch (e) { toast(e.message, true); return back(); }
  if (seq !== renderSeq) return;
  const closed = r.status === 'resolved';
  const editable = canEditReport(r);
  const pct = Math.min(100, (r.verifies / r.verify_needed) * 100);
  const monitor = r.status === 'pending_verification' || closed ? `<h2 style="margin-top:18px">Verification monitor</h2>
    <p class="muted">${r.verifies} of ${r.verify_needed} verified · ${r.disputes} disputes</p><div class="progress"><i style="width:${pct}%"></i></div>
    <div class="votelist">${(r.votes || []).map((v) => `<div><b>${esc(v.name)}</b> — ${v.vote === 'verify' ? '✓ verified' : '✗ disputed'}${v.note ? ': ' + esc(v.note) : ''}</div>`).join('') || '<span class="muted">No votes yet.</span>'}</div>` : '';
  page(`<h1>${CAT[r.category]} <span class="badge ${r.status}" style="vertical-align:middle">${STATUS[r.status]}</span></h1>
    <div class="cols2">
    <div class="tile"><div class="photos"><figure><figcaption>Reported photo</figcaption><img src="${photoUrl(r.photo)}"></figure>
      ${r.after_photo ? `<figure><figcaption>After photo</figcaption><img src="${photoUrl(r.after_photo)}"></figure>` : ''}</div>
      <p>${esc(r.description) || '<span class="muted">No description.</span>'}</p>
      <div class="muted">📍 ${esc(r.address) || r.lat.toFixed(5) + ', ' + r.lng.toFixed(5)}<br>${bgyTag(r)} · Reported by ${reporterText(r)} · ${when(r.created_at)} · ▲ ${r.upvotes} upvotes</div>
      ${photoAiHtml(r)}${fixCheckHtml(r, 'staff')}
      ${monitor}${historyHtml(r)}</div>
    ${closed ? '<div class="tile t-blue"><h2>Closed ✓</h2><p>This ticket was verified by the community and is closed.</p></div>'
      : !editable ? `<div class="tile t-blue"><h2>View only</h2><p>${r.barangay ? `This report belongs to <b>Barangay ${esc(r.barangay)}</b>. Only that barangay's LGU can update it.` : 'This pin is outside Mandaue City. Only an admin can update it.'}</p>
        <p class="muted">Status: ${STATUS[r.status]}${r.department ? ' · ' + esc(r.department) : ''}</p>${r.lgu_notes ? `<p>${esc(r.lgu_notes).replace(/\n/g, '<br>')}</p>` : ''}</div>`
      : `<form class="tile stack" id="f"><h2>Update ticket</h2>
      <div><label>Assign department</label><input name="department" list="depts" value="${esc(r.department)}" placeholder="e.g. Engineering"><datalist id="depts">${DEPARTMENTS.map((d) => `<option value="${d}">`).join('')}</datalist></div>
      <div><label>Status</label><select name="status">
        <option value="reported" ${r.status === 'reported' ? 'selected' : ''}>Reported (red)</option>
        <option value="in_progress" ${r.status === 'in_progress' ? 'selected' : ''}>In Progress (yellow)</option>
        <option value="pending_verification" ${r.status === 'pending_verification' ? 'selected' : ''}>Fixed — send to Resibo Verify (green)</option></select></div>
      <div><label>“After” photo (required when marking as fixed)</label><input name="after_photo" type="file" accept="image/*" capture="environment">
        <div class="muted" style="font-size:.82rem;margin-top:4px">${r.after_photo ? '✓ An after photo is already saved (upload a new one to replace it). ' : ''}Residents see it right away; verification opens once the status is “Fixed”.</div></div>
      <div><label>Notes for the community</label><textarea name="notes">${esc(r.lgu_notes)}</textarea></div>
      <div class="error" id="err"></div><button class="btn">Save changes</button></form>`}
    </div>`);
  const f = document.getElementById('f'); if (!f) return;
  f.onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(f); const af = fd.get('after_photo');
    if (!af || !af.size) fd.delete('after_photo'); else fd.set('after_photo', await shrinkImage(af), 'after.jpg');
    try { await api('/lgu/reports/' + r.id, { method: 'PATCH', form: fd }); toast('Ticket updated.'); back(); }
    catch (ex) { document.getElementById('err').textContent = ex.message; }
  };
}

/* ---------- LGU: analytics + approvals ---------- */
async function viewAnalytics() {
  const seq = renderSeq;
  page('<h1>Weekly Analytics</h1><div class="loading">Loading…</div>');
  try {
    const a = await api('/lgu/analytics' + scopeQuery());
    if (seq !== renderSeq) return;
    const max = Math.max(1, ...a.weeks.flatMap((w) => Object.values(w.counts)));
    page(`<h1>Weekly Analytics · ${esc(a.barangay || 'All barangays')}</h1>${scopeBar()}<p class="sub">New reports per category, in rolling 7-day windows.</p><div class="grid2">${a.weeks.map((w, i) => `<div class="tile ${i === 0 ? 't-orange' : ''}"><h2>${w.label}</h2><table class="bars">
      ${a.categories.map((c) => `<tr><td style="width:130px;border:0">${CAT[c]}</td><td style="border:0"><div class="bar" style="width:${(w.counts[c] / max) * 100}%;${i === 0 ? 'background:#fff' : ''}"></div></td><td style="width:40px;border:0"><b>${w.counts[c]}</b></td></tr>`).join('')}</table></div>`).join('')}</div>`);
    bindScopeBar(viewAnalytics);
  } catch (e) { toast(e.message, true); }
}
async function viewApprovals() {
  const seq = renderSeq;
  page('<h1>LGU account approvals</h1><div id="c" class="loading">Loading…</div>');
  const load = async () => {
    const { users } = await api('/admin/pending');
    if (seq !== renderSeq) return;
    const c = document.getElementById('c'); c.className = '';
    c.innerHTML = users.length ? users.map((u) => `<div class="tile row" style="margin-bottom:10px"><div class="grow"><b>${esc(u.name)}</b><br><span class="muted">${esc(u.email)} · ${esc(u.phone)}</span><br><span class="muted">📍 ${u.barangay ? 'Barangay ' + esc(u.barangay) : 'No barangay chosen'}</span></div>
      <button class="btn green small" data-a="approve" data-id="${u.id}">Approve</button><button class="btn red small" data-a="reject" data-id="${u.id}">Reject</button></div>`).join('') : '<div class="tile muted">No pending LGU accounts.</div>';
    c.querySelectorAll('[data-a]').forEach((b) => (b.onclick = async () => { await api(`/admin/users/${b.dataset.id}/${b.dataset.a}`, { method: 'POST' }); toast('Done.'); load(); }));
  };
  try { await load(); } catch (e) { toast(e.message, true); }
}

const VIEWS = { home: viewHome, map: viewMap, login: viewLogin, signup: viewSignup, report: viewReport, mine: viewMine, tickets: viewTickets, ticket: viewTicket, analytics: viewAnalytics, approvals: viewApprovals };

/* ---------- init ---------- */
(async () => {
  try { aiStatus = await api('/ai/status'); } catch {}
  try { barangayList = (await api('/barangays')).barangays; } catch {}
  if (session.token) {
    try { const d = await api('/me'); session.user = d.user; localStorage.setItem('bg_user', JSON.stringify(d.user)); }
    catch { logout(true); return; }
  }
  go('home');
})();