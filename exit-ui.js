/* exit-ui.js — Dynamic Exit status panel for the CTB website.
   A self-contained add-on: it does not touch app.js. It READS your own rows (position_state / position_events, protected by Row Level Security)
   and lets you switch the exit manager on/off for Demo/Testnet. LIVE is not available (separate approval). All data is rendered with textContent only. */
(function () {
  'use strict';
  var SB = 'https://yswbiogwhklhfrkeatpp.supabase.co';
  var KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inlzd2Jpb2d3aGtsaGZya2VhdHBwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTMzMjAyNTQsImV4cCI6MjEwODg5NjI1NH0.ZH3zfylWWLAIcwPOciIbObbchf38bD-cTmc3v2Dv8Go'; // public anon key (same as the site)
  var POLL_MS = 15000, root = null, timer = null, last = { rows: [], closed: [], events: [], settings: null, marks: {}, err: '' };

  function token() {
    try { var j = JSON.parse(localStorage.getItem('supabase.auth.token') || 'null'); if (!j) return null; return j.access_token || (j.currentSession && j.currentSession.access_token) || null; } catch (e) { return null; }
  }
  function api(path, init) {
    var t = token(); if (!t) return Promise.reject(new Error('login'));
    init = init || {}; init.headers = Object.assign({ apikey: KEY, Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }, init.headers || {});
    return fetch(SB + path, init).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
  }
  function el(tag, cls, txt) { var e = document.createElement(tag); if (cls) e.className = cls; if (txt !== undefined) e.textContent = txt; return e; }
  var num = function (x) { return x === null || x === undefined ? NaN : Number(x); };
  var fp = function (x) { return Number.isFinite(x) ? String(+x.toPrecision(7)) : '—'; };

  // ---- pure helpers (same maths as the server: R = |fill - original SL|) ----
  function dir(side) { return side === 'LONG' ? 1 : -1; }
  function levels(p) { var f = num(p.fill_price), R = num(p.initial_risk), d = dir(p.side); return { r1: f + d * R, r15: f + d * 1.5 * R, r2: f + d * 2 * R }; }
  function currentR(p, mark) { return Number.isFinite(mark) ? ((mark - num(p.fill_price)) * dir(p.side)) / num(p.initial_risk) : NaN; }
  function stage(p) {
    if (p.exit_manager_status === 'error') return 'ত্রুটি — ম্যানেজার থেমেছে';
    if (p.reversal_status === 'triggered') return 'Strong Reversal Exit চলছে';
    if (num(p.trailing_sl) > 0) return 'Stage 3 — Trailing সক্রিয়';
    if (p.partial_status === 'done') return 'Stage 2 — আংশিক মুনাফা নেওয়া হয়েছে';
    if (p.be_status === 'done') return 'Stage 1 — Break-even সম্পন্ন';
    return 'Stage 0 — +1R-এর অপেক্ষা';
  }
  var BE = { none: 'অপেক্ষায়', pending: 'চলছে (যাচাই বাকি)', done: 'সম্পন্ন (এক্সচেঞ্জে যাচাইকৃত)', failed: 'ব্যর্থ — মূল SL অক্ষত' };
  var PT = { none: 'অপেক্ষায়', pending: 'চলছে (যাচাই বাকি)', done: 'সম্পন্ন', skipped_min_qty: 'বাদ — এক্সচেঞ্জের ন্যূনতম পরিমাণ', failed: 'ব্যর্থ' };
  var RV = { none: 'বন্ধ/অপেক্ষায়', watching: 'পর্যবেক্ষণ', triggered: 'ট্রিগার — ক্লোজ চলছে', closed: 'ক্লোজ সম্পন্ন', failed: 'ক্লোজ ব্যর্থ' };
  var ago = function (iso) { if (!iso) return '—'; var s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000); return s < 90 ? Math.round(s) + ' সেকেন্ড আগে' : s < 5400 ? Math.round(s / 60) + ' মিনিট আগে' : s < 172800 ? Math.round(s / 3600) + ' ঘণ্টা আগে' : Math.round(s / 86400) + ' দিন আগে'; };

  function health() {
    var g = last.settings && last.settings.global, row = el('div', 'xu-health');
    if (!g) { row.textContent = 'ম্যানেজার: অবস্থা জানা যায়নি'; return row; }
    var on = last.settings.rows.some(function (r) { return r.enabled; });
    var lastEv = last.events.length ? last.events[0].ts : null, parts = [g.enabled ? (g.dry_run ? 'ম্যানেজার: চালু (শুধু পরীক্ষামূলক Dry-run — কিছু সরায় না)' : 'ম্যানেজার: চালু') : 'ম্যানেজার: বন্ধ (গ্লোবাল সুইচ)', on ? 'আপনার অটো-এক্সিট: চালু' : 'আপনার অটো-এক্সিট: বন্ধ', 'শেষ কাজ: ' + ago(lastEv)];
    row.textContent = parts.join('  ·  '); row.className = 'xu-health ' + (g.enabled && on ? 'ok' : 'off'); return row;
  }
  function settingsBox() {
    var box = el('div', 'xu-set'), ex = el('select'), env = el('select'), cb = el('input'), lab = el('label'), msg = el('span', 'xu-msg');
    [['bybit', 'Bybit'], ['binance', 'Binance']].forEach(function (o) { var x = el('option', '', o[1]); x.value = o[0]; ex.appendChild(x); });
    [['demo', 'Demo'], ['testnet', 'Testnet']].forEach(function (o) { var x = el('option', '', o[1]); x.value = o[0]; env.appendChild(x); });
    cb.type = 'checkbox'; lab.appendChild(cb); lab.appendChild(document.createTextNode(' অটো-এক্সিট চালু (BE → ৫০% → ট্রেইলিং)'));
    function sync() { var r = (last.settings ? last.settings.rows : []).filter(function (x) { return x.ex === ex.value && x.env === env.value; })[0]; cb.checked = !!(r && r.enabled); }
    ex.onchange = env.onchange = sync; sync();
    cb.onchange = function () {
      cb.disabled = true; msg.textContent = 'সংরক্ষণ হচ্ছে…';
      api('/functions/v1/exit-manager', { method: 'POST', body: JSON.stringify({ action: 'settings_set', ex: ex.value, env: env.value, enabled: cb.checked }) })
        .then(function (j) { msg.textContent = j && j.error ? j.error : 'সংরক্ষিত'; refresh(); }).catch(function (e) { msg.textContent = 'ব্যর্থ: ' + e.message; cb.checked = !cb.checked; }).then(function () { cb.disabled = false; });
    };
    box.appendChild(el('span', '', 'এক্সচেঞ্জ: ')); box.appendChild(ex); box.appendChild(env); box.appendChild(lab); box.appendChild(msg);
    box.appendChild(el('div', 'xu-note', 'Live-এ অটো-এক্সিট উপলব্ধ নয় (আলাদা অনুমোদন লাগে)।')); return box;
  }
  function card(p) {
    var c = el('div', 'xu-card'), L = levels(p), mark = last.marks[p.ex + ':' + p.symbol], cr = currentR(p, mark), q = num(p.remaining_qty), q0 = num(p.entry_qty);
    var h = el('div', 'xu-h'); h.appendChild(el('b', '', p.symbol + ' ' + p.side)); h.appendChild(el('span', 'xu-tag', p.ex + '/' + p.env)); c.appendChild(h);
    var rows = [['Current R', Number.isFinite(cr) ? (cr >= 0 ? '+' : '') + cr.toFixed(2) + 'R' : '— (মূল্য আনা যায়নি)'], ['Exit Stage', stage(p)],
      ['Entry (fill) / মূল SL / R', fp(num(p.fill_price)) + ' / ' + fp(num(p.initial_sl)) + ' / ' + fp(num(p.initial_risk))],
      ['লেভেল (BE · +1R · +1.5R · +2R)', fp(num(p.fill_price)) + ' · ' + fp(L.r1) + ' · ' + fp(L.r15) + ' · ' + fp(L.r2)],
      ['Break Even', BE[p.be_status] || p.be_status], ['Partial Profit', PT[p.partial_status] + (p.partial_status === 'skipped_min_qty' && p.last_error ? ' (' + p.last_error + ')' : '')],
      ['Trailing SL', num(p.trailing_sl) > 0 ? fp(num(p.trailing_sl)) : '— (বন্ধ বা +2R-এর অপেক্ষা)'], ['এক্সচেঞ্জে SL (শেষ যাচাইকৃত)', fp(num(p.current_sl))],
      ['Strong Reversal', RV[p.reversal_status] || p.reversal_status], ['অবশিষ্ট পরিমাণ', fp(q) + ' / ' + fp(q0)],
      ['শেষ Exit Action', p.last_action ? p.last_action + ' · ' + ago(p.last_action_at) : '—'], ['Exit Manager Health', p.exit_manager_status + (p.last_error ? ' — ' + p.last_error : '')]];
    rows.forEach(function (r) { var d = el('div', 'xu-r'); d.appendChild(el('span', 'k', r[0])); d.appendChild(el('span', 'v', r[1])); c.appendChild(d); });
    return c;
  }
  function render() {
    if (!root) return; root.textContent = '';
    var head = el('div', 'xu-title'); head.appendChild(el('h3', '', 'Dynamic Exit — স্ট্যাটাস')); root.appendChild(head);
    root.appendChild(health()); root.appendChild(settingsBox());
    if (last.err) root.appendChild(el('div', 'xu-err', last.err));
    if (!last.rows.length) root.appendChild(el('div', 'xu-empty', 'কোনো খোলা পজিশনের এক্সিট স্টেট নেই। (নতুন অর্ডারের পর এখানে দেখা যাবে।)'));
    last.rows.forEach(function (p) { root.appendChild(card(p)); });
    if (last.closed.length) {
      var d = el('details', 'xu-ev'); d.appendChild(el('summary', '', 'সাম্প্রতিক বন্ধ পজিশন (' + last.closed.length + ')'));
      last.closed.forEach(function (p) { d.appendChild(el('div', 'xu-evrow', p.symbol + ' ' + p.side + ' — ' + (p.closed_reason || '') + ' · ' + ago(p.closed_at))); }); root.appendChild(d);
    }
    var ev = el('details', 'xu-ev'); ev.appendChild(el('summary', '', 'Exit জার্নাল (শেষ ' + last.events.length + 'টি, কারণসহ)'));
    last.events.forEach(function (e) { var t = ''; try { t = e.detail && e.detail.reason ? ' — ' + e.detail.reason : e.detail && e.detail.err ? ' — ' + e.detail.err : ''; } catch (x) { /* ignore */ }
      ev.appendChild(el('div', 'xu-evrow' + (e.ok ? '' : ' bad'), (e.dry_run ? '[Dry-run] ' : '') + e.symbol + ' · ' + e.event + t + ' · ' + ago(e.ts))); });
    root.appendChild(ev);
  }
  function marks(rows) {
    return Promise.all(rows.map(function (p) {
      var key = p.ex + ':' + p.symbol, url = p.ex === 'bybit' ? 'https://api.bybit.com/v5/market/tickers?category=linear&symbol=' + p.symbol : 'https://fapi.binance.com/fapi/v1/premiumIndex?symbol=' + p.symbol;
      return fetch(url).then(function (r) { return r.json(); }).then(function (j) { last.marks[key] = Number(p.ex === 'bybit' ? j.result.list[0].markPrice : j.markPrice); }).catch(function () { /* keep old */ });
    }));
  }
  function refresh() {
    if (!root || !token()) return Promise.resolve();
    return Promise.all([
      api('/rest/v1/position_state?status=eq.open&select=*&order=opened_at.desc&limit=20'),
      api('/rest/v1/position_state?status=eq.closed&select=symbol,side,closed_reason,closed_at&order=closed_at.desc&limit=5'),
      api('/rest/v1/position_events?select=ts,symbol,event,ok,dry_run,detail&order=ts.desc&limit=15'),
      api('/functions/v1/exit-manager', { method: 'POST', body: JSON.stringify({ action: 'settings_get' }) }).catch(function () { return null; })
    ]).then(function (a) { last.rows = a[0]; last.closed = a[1]; last.events = a[2]; last.settings = a[3] && !a[3].error ? a[3] : last.settings; last.err = ''; return marks(a[0]); })
      .catch(function (e) { last.err = e.message === 'login' ? '' : 'তথ্য আনা যায়নি (' + e.message + ')'; }).then(render);
  }
  function css() {
    var s = el('style'); s.textContent = '#exit-ui{margin:14px 0;padding:12px;border:1px solid rgba(128,128,128,.35);border-radius:10px;font-size:13px}#exit-ui h3{margin:0 0 6px}.xu-health{padding:6px 8px;border-radius:6px;margin:6px 0;background:rgba(128,128,128,.15)}.xu-health.ok{background:rgba(14,203,129,.15)}.xu-set{margin:8px 0;display:flex;flex-wrap:wrap;gap:8px;align-items:center}.xu-note,.xu-empty{opacity:.7;font-size:12px}.xu-err{color:#f6465d;margin:6px 0}.xu-card{border:1px solid rgba(128,128,128,.35);border-radius:8px;padding:8px;margin:8px 0}.xu-h{display:flex;justify-content:space-between;margin-bottom:4px}.xu-tag{opacity:.7}.xu-r{display:flex;justify-content:space-between;gap:10px;padding:2px 0;border-bottom:1px dashed rgba(128,128,128,.2)}.xu-r .k{opacity:.75}.xu-r .v{text-align:right}.xu-ev{margin-top:8px}.xu-evrow{padding:2px 0;font-size:12px}.xu-evrow.bad{color:#f6465d}'; document.head.appendChild(s);
  }
  function mount() {
    if (root || document.getElementById('exit-ui')) return;
    var dock = document.getElementById('tr-pos-dock'), host = dock ? dock.parentNode : document.getElementById('trade-panel'); if (!host) return;
    root = el('div'); root.id = 'exit-ui'; if (dock) dock.insertAdjacentElement('afterend', root); else host.appendChild(root);
    css(); render(); refresh(); timer = setInterval(function () { if (root.offsetParent !== null) refresh(); }, POLL_MS);
  }
  window.CTBExitUI = { refresh: refresh, levels: levels, currentR: currentR, stage: stage };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
})();
