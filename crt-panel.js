// CRT Signal panel (4h CRT + 15m MSS). Self-contained: reads public exchange data, never trades. Same rules as the crt-alerts function.
(function () {
  'use strict';
  const root = document.getElementById('crt-panel');
  if (!root) return;
  const $ = (id) => document.getElementById(id);
  const H4 = 4 * 3600000, M15 = 900000, TOP_N = 30, MIN_RR = 1.5;
  let busy = false;
  // follow the site's language setting (bn / en)
  const T = (bn, en) => (window.CTBI18n && window.CTBI18n.getLang() === 'en' ? en : bn);
  const STATES = { 'নজরে': 'Watching', 'কনফার্ম': 'Confirmed', 'TP2 লেগেছে': 'TP2 hit', 'SL লেগেছে': 'SL hit' };
  const stateText = (v) => T(v, STATES[v] || v);

  $('crt-ex').insertAdjacentHTML('afterbegin', '<option value="both">Both (Binance + Bybit)</option>');
  $('crt-scan').insertAdjacentHTML('afterend', ' <button id="crt-auto" type="button">Auto: OFF</button> <select id="crt-filter"><option value="">All States</option><option value="কনফার্ম"></option><option value="নজরে"></option><option value="TP2 লেগেছে"></option><option value="SL লেগেছে"></option></select>');
  let timer = null;
  const alerted = new Set(), key = (s) => s.ex + '|' + s.symbol;

  async function get(url) { const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }

  async function topSymbols(ex) {
    let list;
    if (ex === 'bybit') {
      const bad = new Set(); let cursor = '';
      do {
        const j = await get('https://api.bybit.com/v5/market/instruments-info?category=linear&limit=1000' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
        for (const i of j.result.list) if (/^(stock|etf|commodity|forex)$/i.test(i.symbolType || '') || i.underlyingTicker) bad.add(i.symbol);
        cursor = j.result.nextPageCursor || '';
      } while (cursor);
      const t = await get('https://api.bybit.com/v5/market/tickers?category=linear');
      list = t.result.list.filter((x) => !bad.has(x.symbol)).map((x) => [x.symbol, +x.turnover24h]);
    } else {
      const info = await get('https://fapi.binance.com/fapi/v1/exchangeInfo');
      const ok = new Set(info.symbols.filter((x) => x.contractType === 'PERPETUAL').map((x) => x.symbol));
      const t = await get('https://fapi.binance.com/fapi/v1/ticker/24hr');
      list = t.filter((x) => ok.has(x.symbol)).map((x) => [x.symbol, +x.quoteVolume]);
    }
    return list.filter((x) => /^[A-Z0-9]+USDT$/.test(x[0])).sort((a, b) => b[1] - a[1]).slice(0, TOP_N).map((x) => x[0]);
  }

  async function klines(ex, s, tf, limit) {
    const raw = ex === 'bybit'
      ? (await get(`https://api.bybit.com/v5/market/kline?category=linear&symbol=${s}&interval=${tf === '4h' ? 240 : 15}&limit=${limit}`)).result.list.slice().reverse()
      : await get(`https://fapi.binance.com/fapi/v1/klines?symbol=${s}&interval=${tf}&limit=${limit}`);
    const ms = tf === '4h' ? H4 : M15, all = raw.map((c) => ({ t: +c[0], h: +c[2], l: +c[3], c: +c[4] }));
    return { closed: all.filter((c) => c.t + ms <= Date.now()), price: all[all.length - 1].c };
  }

  function crt(k) {
    if (k.length < 22) return null;
    const c1 = k[k.length - 2], c2 = k[k.length - 1], range = c1.h - c1.l;
    const avg = k.slice(-22, -2).reduce((a, c) => a + (c.h - c.l), 0) / 20;
    if (range <= 0 || range < avg * 0.8) return null;
    const inside = c2.c > c1.l && c2.c < c1.h;
    const long = inside && c2.l < c1.l && c2.h <= c1.h, short = inside && c2.h > c1.h && c2.l >= c1.l;
    if (!long && !short) return null;
    return { long, sl: long ? c2.l * 0.999 : c2.h * 1.001, mid: (c1.h + c1.l) / 2, tp: long ? c1.h : c1.l, end: c2.t + H4 };
  }

  // returns null (cancelled) or { state, entry }
  function follow(x, k) {
    const slHit = (c) => (x.long ? c.l <= x.sl : c.h >= x.sl), tpHit = (c) => (x.long ? c.h >= x.tp : c.l <= x.tp);
    let sweep = -1, level = null, entry = null;
    k.forEach((c, i) => { if (c.t >= x.end - H4 && c.t < x.end && (sweep < 0 || (x.long ? c.l < k[sweep].l : c.h > k[sweep].h))) sweep = i; });
    if (sweep < 0) return null;
    for (let j = sweep + 1; j < k.length; j++) {
      const i = j - 2;
      if (entry === null && i > sweep && (x.long ? k[i].h > k[i - 1].h && k[i].h > k[i + 1].h : k[i].l < k[i - 1].l && k[i].l < k[i + 1].l)) level = x.long ? k[i].h : k[i].l;
      if (k[j].t < x.end) continue;
      if (slHit(k[j])) return entry === null ? null : { state: 'SL লেগেছে', entry };
      if (tpHit(k[j])) return entry === null ? null : { state: 'TP2 লেগেছে', entry };
      if (entry === null && level !== null && (x.long ? k[j].c > level : k[j].c < level)) entry = k[j].c;
    }
    return { state: entry === null ? 'নজরে' : 'কনফার্ম', entry };
  }

  const fp = (v) => String(+v.toPrecision(6));
  function card(s) {
    const side = s.long ? 'LONG' : 'SHORT', midAhead = s.entry !== null && (s.long ? s.mid > s.entry : s.mid < s.entry);
    const left = Math.max(0, Math.round((s.end + H4 - Date.now()) / 60000));
    const body = s.entry === null
      ? `Price ${fp(s.price)}<br>Sweep SL ${fp(s.sl)}<br>Target ${fp(s.tp)}<br>${T('বাকি', 'Time left')} ${Math.floor(left / 60)}${T('ঘ', 'h')} ${left % 60}${T('মি', 'm')}`
      : `Price ${fp(s.price)}<br>Entry ${fp(s.entry)}<br>SL ${fp(s.sl)}<br>TP1 ${midAhead ? fp(s.mid) : '—'}<br>TP2 ${fp(s.tp)}<br>R:R 1:${s.rr.toFixed(2)}`;
    return `<div class="mini"><strong class="${s.long ? 'green' : 'red'}">${s.symbol} ${side}</strong> <small>${s.ex === 'bybit' ? 'Bybit' : 'Binance'}</small><br><small>${stateText(s.state)}</small><div>${body}</div><button type="button" data-crt="${key(s)}">${T('লেভেল চার্ট', 'Level chart')}</button> <button type="button" data-crt-main="${key(s)}">${T('মূল চার্ট', 'Main chart')}</button>${s.state === 'কনফার্ম' || s.state === 'নজরে' ? ` <button type="button" data-crt-trade="${key(s)}">${T('ট্রেড প্যানেলে পাঠান', 'Send to Trade Panel')}</button>` : ` <button type="button" disabled>${T('ট্রেড প্যানেলে পাঠান', 'Send to Trade Panel')} (${T('শেষ হয়ে গেছে', 'closed')})</button>`}</div>`;
  }

  // chart inside this panel; does not touch the site's main chart or positions overlay
  let chart = null, box = null, last = [];
  function loadLib() {
    if (window.LightweightCharts) return Promise.resolve();
    return new Promise((res, rej) => { const el = document.createElement('script'); el.src = 'lightweight-charts.standalone.production.js'; el.onload = res; el.onerror = () => rej(new Error('চার্ট লাইব্রেরি লোড হয়নি')); document.head.appendChild(el); });
  }
  function closeChart() { if (chart) chart.remove(); chart = null; if (box) box.remove(); box = null; }
  async function openChart(s) {
    try {
      await loadLib();
      const raw = s.ex === 'bybit'
        ? (await get(`https://api.bybit.com/v5/market/kline?category=linear&symbol=${s.symbol}&interval=15&limit=200`)).result.list.slice().reverse()
        : await get(`https://fapi.binance.com/fapi/v1/klines?symbol=${s.symbol}&interval=15m&limit=200`);
      closeChart();
      box = document.createElement('div');
      box.innerHTML = `<p><strong>${s.symbol} · 15m · ${s.long ? 'LONG' : 'SHORT'}</strong> <button type="button" data-crt-close>${T('বন্ধ', 'Close')}</button></p><div style="height:360px"></div>`;
      $('crt-status').parentElement.after(box);
      chart = LightweightCharts.createChart(box.lastElementChild, { autoSize: true, layout: { background: { color: 'transparent' }, textColor: '#888' }, timeScale: { timeVisible: true } });
      const series = chart.addCandlestickSeries();
      const ref = +raw[raw.length - 1][4], precision = Math.max(2, Math.min(8, 5 - Math.floor(Math.log10(ref))));
      series.applyOptions({ priceFormat: { type: 'price', precision, minMove: 1 / 10 ** precision } });
      series.setData(raw.map((c) => ({ time: +c[0] / 1000 + 4 * 3600, open: +c[1], high: +c[2], low: +c[3], close: +c[4] }))); // Oman time (UTC+4), like the site
      const midAhead = s.entry !== null && (s.long ? s.mid > s.entry : s.mid < s.entry);
      const lines = s.entry === null ? [['Sweep SL', s.sl, '#f6465d'], ['Target', s.tp, '#0ecb81']]
        : [['Entry', s.entry, '#f0b90b'], ['SL', s.sl, '#f6465d'], ['TP2', s.tp, '#0ecb81']].concat(midAhead ? [['TP1', s.mid, '#0ecb81']] : []);
      lines.forEach(([title, price, color]) => series.createPriceLine({ title, price, color, axisLabelVisible: true }));
      box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (e) { $('crt-status').textContent = T('চার্ট খোলা যায়নি: ', 'Chart failed: ') + e.message; }
  }
  root.addEventListener('click', (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    if (b.hasAttribute('data-crt-close')) return closeChart();
    const s = last.find((x) => key(x) === b.getAttribute('data-crt')); if (s) return openChart(s);
    const m = last.find((x) => key(x) === b.getAttribute('data-crt-main'));
    if (m) { const B = window.CTBBridge; if (!B || !B.openChart) $('crt-status').textContent = T('app.js পুরোনো, নতুন app.js আপলোড করুন', 'app.js is old, upload the new app.js'); else B.openChart(m.symbol, m.ex); return; }
    const t = last.find((x) => key(x) === b.getAttribute('data-crt-trade')); if (t) sendToPanel(t);
  });

  // only fills the Trade Panel / Calculator through the same bridge the ATB scanner uses; never sends an order
  async function sendToPanel(s) {
    const B = window.CTBBridge;
    if (!B || !B.loadTicket) { $('crt-status').textContent = T('ট্রেড প্যানেল পাওয়া যায়নি', 'Trade Panel not found'); return; }
    let entry = s.entry;
    if (entry === null) { // not confirmed yet: warn, then use the last scanned price as entry
      entry = s.price;
      const rr = Math.abs(s.tp - entry) / Math.abs(entry - s.sl);
      if (!window.confirm(T(
        `⚠️ ${s.symbol} এখনো কনফার্ম হয়নি। দাম উল্টো দিকে গিয়ে SL লাগার ঝুঁকি বেশি।\nEntry ${fp(entry)} · SL ${fp(s.sl)} · TP ${fp(s.tp)} · R:R 1:${rr.toFixed(2)}\nতবুও Trade Panel-এ পাঠাবেন?`,
        `⚠️ ${s.symbol} is NOT confirmed yet. Higher risk of price reversing into SL.\nEntry ${fp(entry)} · SL ${fp(s.sl)} · TP ${fp(s.tp)} · R:R 1:${rr.toFixed(2)}\nSend to the Trade Panel anyway?`))) return;
    }
    let r;
    try { r = await B.loadTicket({ symbol: s.symbol, exchange: s.ex.toUpperCase(), side: s.long ? 'LONG' : 'SHORT', entry, sl: s.sl, tp: s.tp, state: 'VALID SETUP', updatedAt: s.scannedAt }); }
    catch (e) { r = { ok: false, message: 'Trade Panel error: ' + e.message }; }
    $('crt-status').textContent = r.message;
    if (B.toast) B.toast(r.message);
    if (!r.ok) window.alert(r.message); // show why it was refused
  }

  function render() {
    const f = $('crt-filter').value, list = last.filter((s) => !f || s.state === f);
    const wait = list.filter((s) => s.entry === null), done = list.filter((s) => s.entry !== null);
    $('crt-ready').innerHTML = done.map(card).join('') || `<small>${T('কোনো সংকেত নেই।', 'No signals.')}</small>`;
    $('crt-watch').innerHTML = wait.map(card).join('') || `<small>${T('নজরে কোনো কয়েন নেই।', 'No coins being watched.')}</small>`;
  }

  function notify() { // new confirmed setups go to the Alert Center, like the other scanners
    const B = window.CTBBridge;
    for (const s of last) {
      const id = key(s) + '|' + s.end;
      if (s.state !== 'কনফার্ম' || alerted.has(id)) continue;
      alerted.add(id);
      const msg = `CRT ${s.symbol} ${s.long ? 'LONG' : 'SHORT'} · Entry ${fp(s.entry)} · SL ${fp(s.sl)} · TP ${fp(s.tp)}`;
      if (B && B.alert) B.alert(msg);
      if (B && B.toast) B.toast(msg);
    }
  }

  async function scan() {
    if (busy) return;
    busy = true; $('crt-scan').disabled = true;
    const choice = $('crt-ex').value, found = [], errors = []; let failed = 0;
    $('crt-status').textContent = T('স্ক্যান চলছে…', 'Scanning…');
    for (const ex of choice === 'both' ? ['binance', 'bybit'] : [choice]) {
      try {
        const symbols = await topSymbols(ex);
        for (let i = 0; i < symbols.length; i += 5) {
          await Promise.all(symbols.slice(i, i + 5).map(async (symbol) => {
            try {
              const x = crt((await klines(ex, symbol, '4h', 30)).closed);
              if (!x) return;
              const k = await klines(ex, symbol, '15m', 48), f = follow(x, k.closed);
              if (!f) return;
              const rr = f.entry === null ? 0 : Math.abs(x.tp - f.entry) / Math.abs(f.entry - x.sl);
              if (f.entry !== null && rr < MIN_RR) return;
              found.push({ ...x, ...f, rr, symbol, ex, price: k.price, scannedAt: new Date().toISOString() });
            } catch (e) { failed++; }
          }));
        }
      } catch (e) { errors.push(`${ex}: ${e.message}`); }
    }
    last = found; render(); notify();
    $('crt-status').textContent = T('শেষ স্ক্যান ', 'Last scan ') + new Date().toLocaleTimeString() + (failed ? ` · ${failed}${T('টি কয়েন পড়া যায়নি', ' coins could not be read')}` : '') + (errors.length ? ' · ' + errors.join(', ') : '');
    busy = false; $('crt-scan').disabled = false;
  }

  $('crt-scan').addEventListener('click', scan);
  $('crt-ex').addEventListener('change', () => { closeChart(); scan(); });
  function applyLang() {
    const h = root.querySelectorAll('h3');
    h[0].textContent = T('কনফার্ম সংকেত', 'Confirmed signals');
    h[1].textContent = T('কনফার্মেশনের অপেক্ষায়', 'Waiting for confirmation');
    root.lastElementChild.firstElementChild.textContent = T('শিক্ষামূলক সংকেত, আর্থিক পরামর্শ নয়।', 'Educational signals, not financial advice.');
    $('crt-scan').textContent = T('স্ক্যান', 'Scan');
    Array.from($('crt-filter').options).forEach((o) => { o.textContent = o.value ? stateText(o.value) : T('সব অবস্থা', 'All states'); });
    if (last.length) render();
  }
  if (window.CTBI18n) window.CTBI18n.onChange(applyLang);
  document.addEventListener('DOMContentLoaded', applyLang);
  applyLang();
  $('crt-filter').addEventListener('change', render);
  $('crt-auto').addEventListener('click', () => {
    if (timer) { clearInterval(timer); timer = null; } else { scan(); timer = setInterval(scan, 5 * 60000); }
    $('crt-auto').textContent = 'Auto: ' + (timer ? 'ON' : 'OFF');
  });
})();
