/* exit-ui.js — Dynamic Exit status panel for the CTB website.
   A self-contained add-on: it does not touch app.js. It READS your own rows (position_state / position_events, protected by Row Level Security)
   and lets you switch the exit manager on/off for Demo/Testnet/Live (Live uses real money).
   Text: this panel carries its own Bangla/English strings (follows the site language `ctb-lang`) and is marked data-no-i18n so the site's
   text translator cannot half-translate it. All data is rendered with textContent only (no innerHTML). */
(function () {
  'use strict';
  var SB = 'https://yswbiogwhklhfrkeatpp.supabase.co';
  var KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inlzd2Jpb2d3aGtsaGZya2VhdHBwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTMzMjAyNTQsImV4cCI6MjEwODg5NjI1NH0.ZH3zfylWWLAIcwPOciIbObbchf38bD-cTmc3v2Dv8Go'; // public anon key (same as the site)
  var REF_KEY = 'sb-yswbiogwhklhfrkeatpp-auth-token'; // supabase-js default storage key (the site sets no custom storageKey)
  var POLL_MS = 15000, root = null, shownLang = '', last = { rows: [], closed: [], events: [], settings: null, adopt: [], trail: null, marks: {}, err: '' };

  var I = {
    bn: { title: 'Dynamic Exit — স্ট্যাটাস', adopt: ' এক্সচেঞ্জে খোলা ট্রেডও সামলাবে (Bybit ও Binance)', adoptAsk: 'এক্সচেঞ্জে সরাসরি খোলা ট্রেডেও SL সরানো ও ৫০% ক্লোজ হবে (dry-run ছাড়া)। SL থাকা আর লাভ +1R-এর কম হতে হবে। চালু করবেন?', login: 'অটো-এক্সিট দেখতে আগে লগইন করুন।', unknown: 'ম্যানেজারের অবস্থা আনা যায়নি', mOff: 'ম্যানেজার: বন্ধ (গ্লোবাল সুইচ)', mDry: 'ম্যানেজার: চালু (শুধু পরীক্ষামূলক Dry-run, কিছু সরায় না)', mOn: 'ম্যানেজার: চালু', uOn: 'আপনার অটো-এক্সিট: চালু', uOff: 'আপনার অটো-এক্সিট: বন্ধ', lastWork: 'শেষ কাজ',
      exch: 'এক্সচেঞ্জ', auto: ' অটো-এক্সিট চালু (BE → ৫০% → ট্রেইলিং)', liveNote: 'Live Auto-Exit আসল পজিশনের Stop Loss সরায় ও আংশিক ক্লোজ করে। নিচের বাড়তি অপশন চালু না করলে শুধু এই সাইটের অর্ডার দেখে।', saving: 'সংরক্ষণ হচ্ছে…', saved: 'সংরক্ষিত', failed: 'ব্যর্থ: ', needLogin: 'আগে লগইন করুন',
      noPos: 'কোনো খোলা পজিশনের এক্সিট স্টেট নেই। (নতুন অর্ডারের পর এখানে দেখা যাবে।)', recent: 'সাম্প্রতিক বন্ধ পজিশন', journal: 'Exit জার্নাল (কারণসহ)', loadErr: 'তথ্য আনা যায়নি', noPrice: '— (মূল্য আনা যায়নি)',
      kCur: 'Current R', kStage: 'Exit Stage', kEntry: 'Entry (fill) / মূল SL / R', kLev: 'লেভেল (BE · +1R · +1.5R · +2R)', kBE: 'Break Even', kPT: 'Partial Profit', kTr: 'Trailing SL', kSL: 'এক্সচেঞ্জে SL (শেষ যাচাইকৃত)', kRv: 'Strong Reversal', kQty: 'অবশিষ্ট পরিমাণ', kAct: 'শেষ Exit Action', kHealth: 'Exit Manager Health', trOff: '— (বন্ধ বা অপেক্ষায়)',
      s_err: 'ত্রুটি — ম্যানেজার থেমেছে', s_rev: 'Strong Reversal Exit চলছে', s3: 'Stage 3 — Trailing সক্রিয়', s2: 'Stage 2 — আংশিক মুনাফা নেওয়া হয়েছে', s1: 'Stage 1 — Break-even সম্পন্ন', s0: 'Stage 0 — Break-even লেভেলের অপেক্ষা',
      be: { none: 'অপেক্ষায়', pending: 'চলছে (যাচাই বাকি)', done: 'সম্পন্ন (এক্সচেঞ্জে যাচাইকৃত)', failed: 'ব্যর্থ — মূল SL অক্ষত' },
      pt: { none: 'অপেক্ষায়', pending: 'চলছে (যাচাই বাকি)', done: 'সম্পন্ন', skipped_min_qty: 'বাদ — এক্সচেঞ্জের ন্যূনতম পরিমাণ', failed: 'ব্যর্থ' },
      rv: { none: 'বন্ধ/অপেক্ষায়', watching: 'পর্যবেক্ষণ', triggered: 'ট্রিগার — ক্লোজ চলছে', closed: 'ক্লোজ সম্পন্ন', failed: 'ক্লোজ ব্যর্থ' },
      ago: ['সেকেন্ড আগে', 'মিনিট আগে', 'ঘণ্টা আগে', 'দিন আগে'], dry: '[Dry-run] ' },
    en: { title: 'Dynamic Exit — Status', adopt: ' Also manage trades opened on the exchange (Bybit and Binance)', adoptAsk: 'Trades opened directly on the exchange will also get SL moves and a 50% close (no dry-run). They need a stop-loss and profit below +1R. Turn on?', login: 'Log in to see Auto-Exit.', unknown: 'Manager status unavailable', mOff: 'Manager: OFF (global switch)', mDry: 'Manager: ON (Dry-run only, moves nothing)', mOn: 'Manager: ON', uOn: 'Your Auto-Exit: ON', uOff: 'Your Auto-Exit: OFF', lastWork: 'Last action',
      exch: 'Exchange', auto: ' Auto-Exit on (BE → 50% → trailing)', liveNote: 'Live Auto-Exit moves stop-losses and closes part of real positions. It only manages orders from this site unless the extra option below is on.', saving: 'Saving…', saved: 'Saved', failed: 'Failed: ', needLogin: 'Log in first',
      noPos: 'No open position has exit state yet. (It appears here after a new order.)', recent: 'Recently closed positions', journal: 'Exit journal (with reasons)', loadErr: 'Could not load data', noPrice: '— (price unavailable)',
      kCur: 'Current R', kStage: 'Exit stage', kEntry: 'Entry (fill) / original SL / R', kLev: 'Levels (BE · +1R · +1.5R · +2R)', kBE: 'Break-even', kPT: 'Partial profit', kTr: 'Trailing SL', kSL: 'SL on exchange (last verified)', kRv: 'Strong reversal', kQty: 'Remaining quantity', kAct: 'Last exit action', kHealth: 'Exit manager health', trOff: '— (off, or waiting)',
      s_err: 'Error — manager stopped', s_rev: 'Strong-reversal exit in progress', s3: 'Stage 3 — Trailing active', s2: 'Stage 2 — partial profit taken', s1: 'Stage 1 — Break-even done', s0: 'Stage 0 — waiting for break-even level',
      be: { none: 'waiting', pending: 'in progress (not yet verified)', done: 'done (verified on the exchange)', failed: 'failed — original SL kept' },
      pt: { none: 'waiting', pending: 'in progress (not yet verified)', done: 'done', skipped_min_qty: 'skipped — exchange minimum quantity', failed: 'failed' },
      rv: { none: 'off / waiting', watching: 'watching', triggered: 'triggered — closing', closed: 'closed', failed: 'close failed' },
      ago: ['s ago', 'min ago', 'h ago', 'd ago'], dry: '[Dry-run] ' } };
  // ---- per-user exit levels (shown only when the server reports levels_supported) ----
  var DEF = { be_r: 1, partial_r: 1.5, partial_pct: 50, trail_r: 2 };
  var LIM = { be_r: [0.2, 5], partial_r: [0.3, 10], partial_pct: [10, 90], trail_r: [0.5, 20] };
  var sel = (function (d) { try { var v = JSON.parse(localStorage.getItem('ctb-exit-sel')); if (v && /^(bybit|binance)$/.test(v.ex) && /^(demo|testnet|live)$/.test(v.env)) return v; } catch (e) {} return d; })({ ex: 'bybit', env: 'demo' }), draft = {}, lvMsg = '';
  var LT = {
    bn: { head: 'আপনার এক্সিট লেভেল', be_r: 'Break-even (R)', partial_r: 'আংশিক ক্লোজ (R)', partial_pct: 'ক্লোজ %', trail_r: 'Trailing শুরু (R)', save: 'সেভ', reset: 'ডিফল্টে ফেরত', range: 'সীমার বাইরে: ', order: 'Break-even আংশিক ক্লোজের চেয়ে বড় হতে পারবে না।', ask: 'নতুন ভ্যালু খোলা পজিশনেও সাথে সাথে প্রযোজ্য হবে; SL সরতে বা আংশিক ক্লোজ হতে পারে। সেভ করবেন?' },
    en: { head: 'Your exit levels', be_r: 'Break-even (R)', partial_r: 'Partial close (R)', partial_pct: 'Close %', trail_r: 'Trailing starts (R)', save: 'Save', reset: 'Reset to default', range: 'Out of range: ', order: 'Break-even cannot be above the partial close level.', ask: 'New values apply to open positions immediately; the stop may move or part may close. Save?' } };
  function lv(ex, env) {
    var r = (last.settings ? last.settings.rows : []).filter(function (q) { return q.ex === ex && q.env === env; })[0] || {}, o = {};
    Object.keys(DEF).forEach(function (k) { o[k] = r[k] === null || r[k] === undefined ? DEF[k] : Number(r[k]); });
    return o;
  }
  function levelsBox() {
    var t = LT[lang()], box = el('div', 'xu-lv'), key = sel.ex + ':' + sel.env, cur = draft[key] || lv(sel.ex, sel.env), inputs = {};
    box.appendChild(el('b', '', t.head + ' (' + sel.ex + '/' + sel.env + ')'));
    Object.keys(DEF).forEach(function (k) {
      var lab = el('label', '', t[k] + ' '), i = el('input'); i.type = 'number'; i.step = k === 'partial_pct' ? '5' : '0.1'; i.min = LIM[k][0]; i.max = LIM[k][1]; i.value = cur[k];
      i.oninput = function () { var d = draft[key] || lv(sel.ex, sel.env); d[k] = i.value; draft[key] = d; };
      inputs[k] = i; lab.appendChild(i); box.appendChild(lab);
    });
    function send(vals) {
      if (!window.confirm(t.ask)) return;
      var body = Object.assign({ action: 'levels_set', ex: sel.ex, env: sel.env }, vals);
      lvMsg = T().saving; render();
      api('/functions/v1/exit-manager', { method: 'POST', body: JSON.stringify(body) })
        .then(function (j) { if (j && j.error) throw new Error(j.error); delete draft[key]; lvMsg = T().saved; return refresh(); })
        .catch(function (e) { lvMsg = T().failed + e.message; render(); });
    }
    var save = el('button', '', t.save), reset = el('button', '', t.reset); save.type = reset.type = 'button';
    save.onclick = function () {
      var v = {}, bad = Object.keys(DEF).filter(function (k) { v[k] = Number(inputs[k].value); return !(v[k] >= LIM[k][0] && v[k] <= LIM[k][1]); });
      if (bad.length) { lvMsg = t.range + bad.map(function (k) { return t[k] + ' ' + LIM[k].join('–'); }).join(', '); render(); return; }
      if (v.be_r > v.partial_r) { lvMsg = t.order; render(); return; }
      send(v);
    };
    reset.onclick = function () { send({ be_r: null, partial_r: null, partial_pct: null, trail_r: null }); };
    box.appendChild(save); box.appendChild(reset); box.appendChild(el('span', 'xu-msg', lvMsg));
    return box;
  }
  // ---- admin only: trailing on/off + distance (RLS returns this row to admins only) ----
  var trDraft = null, trMsg = '';
  var TR = {
    bn: { head: 'Trailing সেটিং (অ্যাডমিন)', on: ' Trailing চালু', dist: 'দূরত্ব (× ATR, 0.5–2)', save: 'সেভ', bad: '0.5 থেকে 2 এর মধ্যে দিন।', ask: 'এটা সব ইউজারের Demo ও Live পজিশনে প্রযোজ্য হবে। একবার সরে যাওয়া SL আর পিছাবে না। সেভ করবেন?' },
    en: { head: 'Trailing settings (admin)', on: ' Trailing on', dist: 'Distance (× ATR, 0.5–2)', save: 'Save', bad: 'Enter a value from 0.5 to 2.', ask: 'This applies to every user, Demo and Live. A stop that has moved will not move back. Save?' } };
  function trailBox() {
    var t = TR[lang()], box = el('div', 'xu-lv'), cur = trDraft || { on: !!last.trail.trailing_enabled, mult: last.trail.trail_atr_mult === null ? 2 : Number(last.trail.trail_atr_mult) };
    var onLab = el('label'), on = el('input'), lab = el('label', '', t.dist + ' '), i = el('input'), save = el('button', '', t.save);
    on.type = 'checkbox'; on.checked = cur.on; onLab.appendChild(on); onLab.appendChild(document.createTextNode(t.on));
    i.type = 'number'; i.step = '0.1'; i.min = 0.5; i.max = 2; i.value = cur.mult; lab.appendChild(i);
    on.onchange = i.oninput = function () { trDraft = { on: on.checked, mult: i.value }; };
    save.type = 'button';
    save.onclick = function () {
      var m = Number(i.value);
      if (!(m >= 0.5 && m <= 2)) { trMsg = t.bad; render(); return; }
      if (!window.confirm(t.ask)) return;
      var body = { action: 'admin_config_set', trailing_enabled: on.checked, trail_atr_mult: m };
      trMsg = T().saving; render();
      api('/functions/v1/exit-manager', { method: 'POST', body: JSON.stringify(body) })
        .then(function (j) { if (j && j.error) throw new Error(j.error); trDraft = null; trMsg = T().saved; return refresh(); })
        .catch(function (e) { trMsg = T().failed + e.message; render(); });
    };
    box.appendChild(el('b', '', t.head)); box.appendChild(onLab); box.appendChild(lab); box.appendChild(save); box.appendChild(el('span', 'xu-msg', trMsg));
    return box;
  }
  function lang() { try { return localStorage.getItem('ctb-lang') === 'en' ? 'en' : 'bn'; } catch (e) { return 'bn'; } }
  var T = function () { return I[lang()]; };

  // ---- session: supabase-js stores it under sb-<project-ref>-auth-token ----
  function pick(j) { if (!j) return null; if (Array.isArray(j)) j = j[0]; return (j && (j.access_token || (j.currentSession && j.currentSession.access_token))) || null; }
  function token() {
    try {
      var keys = [REF_KEY, 'supabase.auth.token'];
      for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (/^sb-.+-auth-token$/.test(k) && keys.indexOf(k) < 0) keys.push(k); }
      for (var n = 0; n < keys.length; n++) { var raw = localStorage.getItem(keys[n]); if (!raw) continue; var t = pick(JSON.parse(raw)); if (t) return t; }
    } catch (e) { /* storage blocked or bad JSON */ }
    return null;
  }
  function api(path, init) {
    var t = token(); if (!t) return Promise.reject(new Error('login'));
    init = init || {}; init.headers = Object.assign({ apikey: KEY, Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }, init.headers || {});
    return fetch(SB + path, init).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
  }
  function el(tag, cls, txt) { var e = document.createElement(tag); if (cls) e.className = cls; if (txt !== undefined) e.textContent = txt; return e; }
  var num = function (x) { return x === null || x === undefined ? NaN : Number(x); };
  var fp = function (x) { return Number.isFinite(x) ? String(+x.toPrecision(7)) : '—'; };
  var ago = function (iso) { if (!iso) return '—'; var s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000), v = s < 90 ? [Math.round(s), 0] : s < 5400 ? [Math.round(s / 60), 1] : s < 172800 ? [Math.round(s / 3600), 2] : [Math.round(s / 86400), 3]; return v[0] + ' ' + T().ago[v[1]]; };

  // ---- pure helpers (same maths as the server: R = |fill - original SL|) ----
  function dir(side) { return side === 'LONG' ? 1 : -1; }
  function levels(p) { var f = num(p.fill_price), R = num(p.initial_risk), d = dir(p.side); var v = lv(p.ex, p.env); return { r1: f + d * v.be_r * R, r15: f + d * v.partial_r * R, r2: f + d * v.trail_r * R }; }
  function currentR(p, mark) { return Number.isFinite(mark) ? ((mark - num(p.fill_price)) * dir(p.side)) / num(p.initial_risk) : NaN; }
  function stage(p) {
    var x = T();
    if (p.exit_manager_status === 'error') return x.s_err;
    if (p.reversal_status === 'triggered') return x.s_rev;
    if (num(p.trailing_sl) > 0) return x.s3;
    if (p.partial_status === 'done') return x.s2;
    if (p.be_status === 'done') return x.s1;
    return x.s0;
  }

  function health() {
    var x = T(), g = last.settings && last.settings.global, row = el('div', 'xu-health');
    if (!g) { row.textContent = x.unknown; return row; }
    var on = last.settings.rows.some(function (r) { return r.enabled; }), lastEv = last.events.length ? last.events[0].ts : null;
    row.textContent = [g.enabled ? (g.dry_run ? x.mDry : x.mOn) : x.mOff, on ? x.uOn : x.uOff, x.lastWork + ': ' + ago(lastEv)].join('  ·  ');
    row.className = 'xu-health ' + (g.enabled && on ? 'ok' : 'off'); return row;
  }
  function settingsBox() {
    var x = T(), box = el('div', 'xu-set'), ex = el('select'), env = el('select'), cb = el('input'), lab = el('label'), msg = el('span', 'xu-msg'), loggedIn = !!token();
    [['bybit', 'Bybit'], ['binance', 'Binance']].forEach(function (o) { var e = el('option', '', o[1]); e.value = o[0]; ex.appendChild(e); });
    [['demo', 'Demo'], ['testnet', 'Testnet'], ['live', 'Live']].forEach(function (o) { var e = el('option', '', o[1]); e.value = o[0]; env.appendChild(e); });
    cb.type = 'checkbox'; cb.disabled = !loggedIn; lab.appendChild(cb); lab.appendChild(document.createTextNode(x.auto));
    var cb2 = el('input'), lab2 = el('label'); cb2.type = 'checkbox'; lab2.appendChild(cb2); lab2.appendChild(document.createTextNode(x.adopt));
    function sync2() { var on = (last.settings ? last.settings.rows : []).some(function (q) { return q.ex === ex.value && q.env === env.value && q.enabled; });
      cb2.checked = last.adopt.some(function (q) { return (q.ex || 'bybit') === ex.value && q.env === env.value && q.adopt_external; });
      cb2.disabled = !loggedIn || !on; }
    cb2.onchange = function () {
      if (cb2.checked && !window.confirm(x.adoptAsk)) { cb2.checked = false; return; }
      cb2.disabled = true; msg.textContent = x.saving;
      api('/functions/v1/exit-adopt', { method: 'POST', body: JSON.stringify({ action: 'set', ex: ex.value, env: env.value, adopt: cb2.checked }) })
        .then(function () { msg.textContent = x.saved; return refresh(); })
        .catch(function (e) { msg.textContent = x.failed + (e.message === 'login' ? x.needLogin : e.message); cb2.checked = !cb2.checked; })
        .then(function () { cb2.disabled = false; });
    };
    function sync() { sync2(); var r = (last.settings ? last.settings.rows : []).filter(function (q) { return q.ex === ex.value && q.env === env.value; })[0]; cb.checked = !!(r && r.enabled); }
    ex.value = sel.ex; env.value = sel.env; ex.onchange = env.onchange = function () { sel.ex = ex.value; sel.env = env.value; try { localStorage.setItem('ctb-exit-sel', JSON.stringify(sel)); } catch (e) {} lvMsg = ''; render(); }; sync();
    cb.onchange = function () {
      if (cb.checked && env.value === 'live' && !window.confirm(x.liveNote)) { cb.checked = false; return; }
      cb.disabled = true; msg.textContent = x.saving;
      api('/functions/v1/exit-manager', { method: 'POST', body: JSON.stringify({ action: 'settings_set', ex: ex.value, env: env.value, enabled: cb.checked }) })
        .then(function (j) { msg.textContent = j && j.error ? j.error : x.saved; refresh(); })
        .catch(function (e) { msg.textContent = x.failed + (e.message === 'login' ? x.needLogin : e.message); cb.checked = !cb.checked; })
        .then(function () { cb.disabled = false; });
    };
    box.appendChild(el('span', '', x.exch + ': ')); box.appendChild(ex); box.appendChild(env); box.appendChild(lab); box.appendChild(lab2); box.appendChild(msg);
    box.appendChild(el('div', 'xu-note', x.liveNote)); return box;
  }
  function card(p) {
    var x = T(), v = lv(p.ex, p.env), c = el('div', 'xu-card'), L = levels(p), mark = last.marks[p.ex + ':' + p.symbol], cr = currentR(p, mark), q = num(p.remaining_qty), q0 = num(p.entry_qty);
    var h = el('div', 'xu-h'); h.appendChild(el('b', '', p.symbol + ' ' + p.side)); h.appendChild(el('span', 'xu-tag', p.ex + '/' + p.env)); c.appendChild(h);
    var rows = [[x.kCur, Number.isFinite(cr) ? (cr >= 0 ? '+' : '') + cr.toFixed(2) + 'R' : x.noPrice], [x.kStage, stage(p)],
      [x.kEntry, fp(num(p.fill_price)) + ' / ' + fp(num(p.initial_sl)) + ' / ' + fp(num(p.initial_risk))],
      ['BE ' + v.be_r + 'R · ' + v.partial_pct + '% @ ' + v.partial_r + 'R · Trail ' + v.trail_r + 'R', fp(num(p.fill_price)) + ' · ' + fp(L.r1) + ' · ' + fp(L.r15) + ' · ' + fp(L.r2)],
      [x.kBE, x.be[p.be_status] || p.be_status], [x.kPT, (x.pt[p.partial_status] || p.partial_status) + (p.partial_status === 'skipped_min_qty' && p.last_error ? ' (' + p.last_error + ')' : '')],
      [x.kTr, num(p.trailing_sl) > 0 ? fp(num(p.trailing_sl)) : x.trOff], [x.kSL, fp(num(p.current_sl))],
      [x.kRv, x.rv[p.reversal_status] || p.reversal_status], [x.kQty, fp(q) + ' / ' + fp(q0)],
      [x.kAct, p.last_action ? p.last_action + ' · ' + ago(p.last_action_at) : '—'], [x.kHealth, p.exit_manager_status + (p.last_error ? ' — ' + p.last_error : '')]];
    rows.forEach(function (r) { var d = el('div', 'xu-r'); d.appendChild(el('span', 'k', r[0])); d.appendChild(el('span', 'v', r[1])); c.appendChild(d); });
    return c;
  }
  function render() {
    if (!root) return; var a = document.activeElement; if (a && a.type === 'number' && root.contains(a)) return; var x = T(); shownLang = lang(); root.textContent = '';
    var head = el('div', 'xu-title'); head.appendChild(el('h3', '', x.title)); root.appendChild(head);
    if (!token()) { root.appendChild(el('div', 'xu-empty', x.login)); return; }
    root.appendChild(health()); root.appendChild(settingsBox());
    if (last.settings && last.settings.levels_supported) root.appendChild(levelsBox());
    if (last.trail) root.appendChild(trailBox());
    if (last.err) root.appendChild(el('div', 'xu-err', last.err));
    if (!last.rows.length) root.appendChild(el('div', 'xu-empty', x.noPos));
    last.rows.forEach(function (p) { root.appendChild(card(p)); });
    if (last.closed.length) {
      var d = el('details', 'xu-ev'); d.appendChild(el('summary', '', x.recent + ' (' + last.closed.length + ')'));
      last.closed.forEach(function (p) { d.appendChild(el('div', 'xu-evrow', p.symbol + ' ' + p.side + ' — ' + (p.closed_reason || '') + ' · ' + ago(p.closed_at))); }); root.appendChild(d);
    }
    var ev = el('details', 'xu-ev'); ev.appendChild(el('summary', '', x.journal + ' (' + last.events.length + ')'));
    last.events.forEach(function (e) {
      var t = ''; try { t = e.detail && e.detail.reason ? ' — ' + e.detail.reason : e.detail && e.detail.err ? ' — ' + e.detail.err : ''; } catch (z) { /* ignore */ }
      ev.appendChild(el('div', 'xu-evrow' + (e.ok ? '' : ' bad'), (e.dry_run ? x.dry : '') + e.symbol + ' · ' + e.event + t + ' · ' + ago(e.ts)));
    });
    root.appendChild(ev);
  }
  function marks(rows) {
    return Promise.all(rows.map(function (p) {
      var key = p.ex + ':' + p.symbol, url = p.ex === 'bybit' ? 'https://api.bybit.com/v5/market/tickers?category=linear&symbol=' + p.symbol : 'https://fapi.binance.com/fapi/v1/premiumIndex?symbol=' + p.symbol;
      return fetch(url).then(function (r) { return r.json(); }).then(function (j) { last.marks[key] = Number(p.ex === 'bybit' ? j.result.list[0].markPrice : j.markPrice); }).catch(function () { /* keep old */ });
    }));
  }
  function refresh() {
    if (!root) return Promise.resolve();
    if (!token()) { last.err = ''; last.trail = null; trDraft = null; trMsg = ''; render(); return Promise.resolve(); }
    return Promise.all([
      api('/rest/v1/position_state?status=eq.open&select=*&order=opened_at.desc&limit=20'),
      api('/rest/v1/position_state?status=eq.closed&select=symbol,side,closed_reason,closed_at&order=closed_at.desc&limit=5'),
      api('/rest/v1/position_events?select=ts,symbol,event,ok,dry_run,detail&order=ts.desc&limit=15'),
      api('/functions/v1/exit-manager', { method: 'POST', body: JSON.stringify({ action: 'settings_get' }) }).catch(function () { return null; }),
      api('/functions/v1/exit-adopt', { method: 'POST', body: JSON.stringify({ action: 'get' }) }).catch(function () { return null; }),
      api('/rest/v1/exit_config?id=eq.1&select=trailing_enabled,trail_atr_mult').catch(function () { return null; })
    ]).then(function (a) { last.rows = a[0]; last.closed = a[1]; last.events = a[2]; last.settings = a[3] && !a[3].error ? a[3] : last.settings; last.adopt = a[4] && a[4].rows ? a[4].rows : last.adopt; last.trail = a[5] ? a[5][0] || null : last.trail; last.err = ''; return marks(a[0]); })
      .catch(function (e) { last.err = e.message === 'login' ? '' : T().loadErr + ' (' + e.message + ')'; }).then(render);
  }
  function css() {
    var s = el('style'); s.textContent = '#exit-ui{margin:14px 0;padding:12px;border:1px solid rgba(128,128,128,.35);border-radius:10px;font-size:13px}#exit-ui h3{margin:0 0 6px}.xu-health{padding:6px 8px;border-radius:6px;margin:6px 0;background:rgba(128,128,128,.15)}.xu-health.ok{background:rgba(14,203,129,.15)}.xu-set{margin:8px 0;display:flex;flex-wrap:wrap;gap:8px;align-items:center}.xu-note,.xu-empty{opacity:.7;font-size:12px;margin:6px 0}.xu-err{color:#f6465d;margin:6px 0}.xu-card{border:1px solid rgba(128,128,128,.35);border-radius:8px;padding:8px;margin:8px 0}.xu-h{display:flex;justify-content:space-between;margin-bottom:4px}.xu-tag{opacity:.7}.xu-r{display:flex;justify-content:space-between;gap:10px;padding:2px 0;border-bottom:1px dashed rgba(128,128,128,.2)}.xu-r .k{opacity:.75}.xu-r .v{text-align:right}.xu-lv{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:8px 0}.xu-lv b{width:100%}.xu-lv input{width:64px}.xu-ev{margin-top:8px}.xu-evrow{padding:2px 0;font-size:12px}.xu-evrow.bad{color:#f6465d}'; document.head.appendChild(s);
  }
  function mount() {
    if (root || document.getElementById('exit-ui')) return;
    var dock = document.getElementById('tr-pos-dock'), host = dock ? dock.parentNode : document.getElementById('trade-panel'); if (!host) return;
    root = el('div'); root.id = 'exit-ui'; root.setAttribute('data-no-i18n', ''); if (dock) dock.insertAdjacentElement('afterend', root); else host.appendChild(root);
    css(); render(); refresh();
    setInterval(function () { if (root.offsetParent !== null) refresh(); }, POLL_MS);
    setInterval(function () { if (lang() !== shownLang) render(); }, 1500);     // site language switched -> redraw in that language
    window.addEventListener('storage', function () { refresh(); });                // login/logout in another tab
  }
  window.CTBExitUI = { refresh: refresh, levels: levels, currentR: currentR, stage: stage, token: token };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
})();
