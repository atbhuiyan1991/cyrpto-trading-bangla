// Pump Scanner panel (15m volume spike + breakout). Reads public exchange data, never trades. Same rules as the pump-alerts function.
(function () {
  'use strict';
  const root = document.getElementById('pump-panel');
  if (!root) return;
  const $ = (id) => document.getElementById(id);
  const M15 = 900000, MIN_24H = 5000000, VOL_X = 3, MIN_MOVE = 2, MAX_MOVE = 5, MAX_RISK = 6, FRESH = 10 * 60000;
  const T = (bn, en) => (window.CTBI18n && window.CTBI18n.getLang() === 'en' ? en : bn);
  const fp = (v) => String(+v.toPrecision(6));
  const key = (s) => s.ex + '|' + s.symbol;
  const alerted = new Set();
  let busy = false, timer = null, last = [];

  async function get(url) { const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }

  async function symbolsOf(ex) {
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
      const ok = new Set(info.symbols.filter((x) => x.contractType === 'PERPETUAL' && x.status === 'TRADING').map((x) => x.symbol));
      const t = await get('https://fapi.binance.com/fapi/v1/ticker/24hr');
      list = t.filter((x) => ok.has(x.symbol)).map((x) => [x.symbol, +x.quoteVolume]);
    }
    return list.filter((x) => /^[A-Z0-9]+USDT$/.test(x[0]) && x[1] >= MIN_24H).map((x) => x[0]);
  }

  async function check(ex, symbol) {
    const raw = ex === 'bybit'
      ? (await get(`https://api.bybit.com/v5/market/kline?category=linear&symbol=${symbol}&interval=15&limit=30`)).result.list.slice().reverse()
      : await get(`https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=15m&limit=30`);
    const qi = ex === 'bybit' ? 6 : 7, now = Date.now();
    const all = raw.map((c) => ({ t: +c[0], o: +c[1], h: +c[2], l: +c[3], c: +c[4], v: +c[qi] }));
    const k = all.filter((c) => c.t + M15 <= now);
    if (k.length < 21) return null;
    const c = k[k.length - 1], prev = k.slice(-21, -1);
    if (now - (c.t + M15) > FRESH) return null;
    const avg = prev.reduce((a, x) => a + x.v, 0) / 20, volX = avg > 0 ? c.v / avg : 0, move = (c.c / c.o - 1) * 100;
    if (volX < VOL_X || move < MIN_MOVE || move > MAX_MOVE || c.c <= Math.max(...prev.map((x) => x.h))) return null;
    const entry = c.c, sl = c.l * 0.998, risk = entry - sl;
    if ((risk / entry) * 100 > MAX_RISK) return null;
    return { symbol, ex, entry, sl, tp1: entry + 1.5 * risk, tp2: entry + 2.5 * risk, volX, move, price: all[all.length - 1].c, closed: c.t + M15, scannedAt: new Date().toISOString() };
  }

  const card = (s) => `<div class="mini"><strong class="green">${s.symbol} LONG</strong> <small>${s.ex === 'bybit' ? 'Bybit' : 'Binance'} · ${new Date(s.closed).toLocaleTimeString()}</small><div>${T('ভলিউম', 'Volume')} ${s.volX.toFixed(1)}x · +${s.move.toFixed(2)}%<br>Price ${fp(s.price)}<br>Entry ${fp(s.entry)}<br>SL ${fp(s.sl)}<br>TP1 ${fp(s.tp1)}<br>TP2 ${fp(s.tp2)}</div><button type="button" data-pump-chart="${key(s)}">${T('মূল চার্ট', 'Main chart')}</button> <button type="button" data-pump-trade="${key(s)}">${T('ট্রেড প্যানেলে পাঠান', 'Send to Trade Panel')}</button></div>`;

  function render() {
    $('pump-list').innerHTML = last.map(card).join('') || `<small>${T('এই মুহূর্তে কোনো সংকেত নেই।', 'No signals right now.')}</small>`;
  }

  // only fills the Trade Panel / Calculator through the site's bridge; never sends an order
  async function send(s) {
    const B = window.CTBBridge;
    if (!B || !B.loadTicket) { $('pump-status').textContent = T('ট্রেড প্যানেল পাওয়া যায়নি', 'Trade Panel not found'); return; }
    let r;
    try { r = await B.loadTicket({ symbol: s.symbol, exchange: s.ex.toUpperCase(), side: 'LONG', entry: s.entry, sl: s.sl, tp: s.tp2, state: 'VALID SETUP', updatedAt: s.scannedAt }); }
    catch (e) { r = { ok: false, message: 'Trade Panel error: ' + e.message }; }
    $('pump-status').textContent = r.message;
    if (B.toast) B.toast(r.message);
    if (!r.ok) window.alert(r.message);
  }

  async function scan() {
    if (busy) return;
    busy = true; $('pump-scan').disabled = true;
    const choice = $('pump-ex').value, found = [], errors = []; let failed = 0, total = 0;
    $('pump-status').textContent = T('স্ক্যান চলছে…', 'Scanning…');
    try {
      for (const ex of choice === 'both' ? ['binance', 'bybit'] : [choice]) {
        try {
          const symbols = await symbolsOf(ex); total += symbols.length;
          for (let i = 0; i < symbols.length; i += 8) {
            await Promise.all(symbols.slice(i, i + 8).map(async (s) => {
              try { const x = await check(ex, s); if (x) found.push(x); } catch (e) { failed++; }
            }));
          }
        } catch (e) { errors.push(`${ex}: ${e.message}`); }
      }
      last = found.sort((a, b) => b.volX - a.volX); render();
      const B = window.CTBBridge;
      for (const s of last) {
        const id = key(s) + '|' + s.closed;
        if (alerted.has(id)) continue;
        alerted.add(id);
        const msg = `Pump ${s.symbol} LONG · Entry ${fp(s.entry)} · SL ${fp(s.sl)} · TP ${fp(s.tp2)}`;
        if (B && B.alert) B.alert(msg);
        if (B && B.toast) B.toast(msg);
      }
      $('pump-status').textContent = `${T('শেষ স্ক্যান', 'Last scan')} ${new Date().toLocaleTimeString()} · ${total} ${T('কয়েন', 'coins')}${failed ? ` · ${failed} ${T('টি পড়া যায়নি', 'failed')}` : ''}${errors.length ? ' · ' + errors.join(', ') : ''}`;
    } finally { busy = false; $('pump-scan').disabled = false; }
  }

  root.addEventListener('click', (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    const c = last.find((x) => key(x) === b.getAttribute('data-pump-chart'));
    if (c && window.CTBBridge && window.CTBBridge.openChart) window.CTBBridge.openChart(c.symbol, c.ex);
    const t = last.find((x) => key(x) === b.getAttribute('data-pump-trade')); if (t) send(t);
  });
  $('pump-scan').addEventListener('click', scan);
  $('pump-ex').addEventListener('change', scan);
  $('pump-auto').addEventListener('click', () => {
    if (timer) { clearInterval(timer); timer = null; } else { scan(); timer = setInterval(scan, 5 * 60000); }
    $('pump-auto').textContent = 'Auto: ' + (timer ? 'ON' : 'OFF');
  });
  function applyLang() {
    $('pump-scan').textContent = T('স্ক্যান', 'Scan');
    $('pump-note').textContent = T('উচ্চ ঝুঁকি। শিক্ষামূলক সংকেত, আর্থিক পরামর্শ নয়।', 'High risk. Educational signals, not financial advice.');
    if (last.length) render();
  }
  if (window.CTBI18n) window.CTBI18n.onChange(applyLang);
  document.addEventListener('DOMContentLoaded', applyLang);
  applyLang();
})();
