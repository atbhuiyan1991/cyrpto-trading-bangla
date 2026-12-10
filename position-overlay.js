/* CTB Position Overlay — VISUAL ONLY.
 * The TradingView embed is a cross-origin iframe, so nothing can be drawn on it and its price scale
 * cannot be read. This module renders a synchronized chart (free, Apache-2.0 "lightweight-charts",
 * vendored locally) that draws the user's REAL open positions: Entry / SL / TP price lines.
 * It never calls any trading endpoint: it only receives position data and prices from app.js.
 */
(function () {
  'use strict';
  var LW_SRC = 'lightweight-charts.standalone.production.js';
  var S = {
    el: null, host: null, legend: null, chart: null, series: null, ro: null,
    getKlines: null, tr: function (k, v) { return k; },
    symbol: '', tf: '15m', theme: 'dark', visible: false,
    positions: [], lines: new Map(), lastBar: null, timer: null, gen: 0, onPick: null, loading: null
  };

  function fmt(n, d) {
    if (!isFinite(n)) return '—';
    var dec = d != null ? d : (Math.abs(n) >= 1000 ? 2 : Math.abs(n) >= 1 ? 4 : 6);
    return Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: dec });
  }
  function money(n) { return isFinite(n) ? (n < 0 ? '-' : '+') + '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—'; }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function C() {
    var light = S.theme === 'light';
    return {
      bg: light ? '#f4f5f7' : '#0b0e11', text: light ? '#161a1e' : '#eaecef', grid: light ? '#e3e6ea' : '#1c2127',
      green: '#0ecb81', red: '#f6465d', entryL: '#2ebd85', entryS: '#ff6b81', blue: '#3b82f6'
    };
  }
  function loadLib() {
    if (window.LightweightCharts) return Promise.resolve();
    if (S.loading) return S.loading;
    S.loading = new Promise(function (res, rej) {
      var s = document.createElement('script'); s.src = LW_SRC; s.onload = function () { res(); };
      s.onerror = function () { S.loading = null; rej(new Error('chart lib')); }; document.head.appendChild(s);
    });
    return S.loading;
  }
  function tfSec(tf) { return { '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 }[tf] || 900; }

  function build() {
    if (S.chart || !window.LightweightCharts || !S.host) return;
    var c = C();
    S.chart = LightweightCharts.createChart(S.host, {
      autoSize: true,
      layout: { background: { type: 'solid', color: c.bg }, textColor: c.text },
      grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
      rightPriceScale: { borderColor: c.grid, scaleMargins: { top: 0.12, bottom: 0.12 } },
      timeScale: { borderColor: c.grid, timeVisible: true, secondsVisible: false },
      crosshair: { mode: 0 }
    });
    S.series = S.chart.addCandlestickSeries({ upColor: c.green, downColor: c.red, borderVisible: false, wickUpColor: c.green, wickDownColor: c.red });
  }
  function applyTheme() {
    if (!S.chart) return; var c = C();
    S.chart.applyOptions({ layout: { background: { type: 'solid', color: c.bg }, textColor: c.text }, grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } }, rightPriceScale: { borderColor: c.grid }, timeScale: { borderColor: c.grid } });
    S.series.applyOptions({ upColor: c.green, downColor: c.red, wickUpColor: c.green, wickDownColor: c.red });
  }

  async function loadBars() {
    var gen = ++S.gen;
    if (!S.getKlines || !S.symbol || !S.series) return;
    try {
      var rows = await S.getKlines(S.symbol, S.tf);
      if (gen !== S.gen || !S.series) return;      // symbol / timeframe changed while loading
      var bars = rows.map(function (r) { return { time: Math.floor(+r[0] / 1000), open: +r[1], high: +r[2], low: +r[3], close: +r[4] }; })
        .filter(function (b) { return isFinite(b.open) && isFinite(b.close); });
      S.series.setData(bars); S.lastBar = bars.length ? bars[bars.length - 1] : null;
      S.chart.timeScale().fitContent();
      setMsg('');
    } catch (e) { if (gen === S.gen) setMsg(S.tr('pos.noData')); }
  }
  function setMsg(t) {
    var m = S.el && S.el.querySelector('.pos-msg'); if (!m) return; m.textContent = t; m.style.display = t ? '' : 'none';
  }

  function visiblePositions() { return S.positions.filter(function (p) { return p.symbol === S.symbol; }); }

  function lineTitle(p) {
    var arrow = p.side === 'long' ? '▲ LONG' : '▼ SHORT';
    return arrow + ' ' + fmt(p.qty, 6) + (p.lev > 0 ? ' ×' + p.lev : '') + '  ' + money(p.pnl);
  }
  function syncLines() {
    if (!S.series) return;
    var vis = visiblePositions(), keep = new Set(), c = C();
    vis.forEach(function (p) {
      var col = p.side === 'long' ? c.entryL : c.entryS;
      var defs = [['entry', p.entry, col, 0, 2, lineTitle(p)]];
      if (p.sl > 0) defs.push(['sl', p.sl, c.red, 2, 1, 'SL']);
      if (p.tp > 0) defs.push(['tp', p.tp, c.green, 2, 1, 'TP']);
      defs.forEach(function (d) {
        var id = p.key + '|' + d[0]; keep.add(id);
        var opt = { price: d[1], color: d[2], lineWidth: d[4], lineStyle: d[3], axisLabelVisible: true, title: d[5] };
        var ex = S.lines.get(id);
        if (ex) { ex.line.applyOptions(opt); ex.price = d[1]; }
        else S.lines.set(id, { line: S.series.createPriceLine(opt), price: d[1] });
      });
    });
    S.lines.forEach(function (v, id) { if (!keep.has(id)) { try { S.series.removePriceLine(v.line); } catch (e) { } S.lines.delete(id); } });
    renderLegend();
  }
  function renderLegend() {
    if (!S.legend) return;
    var vis = visiblePositions(), others = S.positions.filter(function (p) { return p.symbol !== S.symbol; }), t = S.tr, h = '';
    vis.forEach(function (p) {
      var cls = p.side === 'long' ? 'long' : 'short';
      h += '<div class="pos-card ' + cls + '"><b>' + (p.side === 'long' ? '▲ ' + t('pos.long') : '▼ ' + t('pos.short')) + '</b> ' + esc(p.symbol) +
        ' · ' + t('pos.qty') + ' ' + fmt(p.qty, 6) + (p.lev > 0 ? ' · ' + t('pos.lev') + ' ' + p.lev + 'x' : '') +
        '<br>' + t('pos.entry') + ' ' + fmt(p.entry) + ' · ' + t('pos.mark') + ' ' + fmt(p.mark) +
        '<br>' + t('pos.sl') + ' ' + (p.sl > 0 ? fmt(p.sl) : t('pos.notSet')) + ' · ' + t('pos.tp') + ' ' + (p.tp > 0 ? fmt(p.tp) : t('pos.notSet')) +
        '<br>' + t('pos.upnl') + ' <b class="' + (p.pnl >= 0 ? 'green' : 'red') + '">' + money(p.pnl) + '</b></div>';
    });
    if (!vis.length) h += '<div class="pos-card none">' + esc(t('pos.none')) + '</div>';
    if (others.length) {
      h += '<div class="pos-others">' + esc(t('pos.others')) + ': ' + others.map(function (p) {
        return '<button type="button" data-pos-sym="' + esc(p.symbol) + '">' + esc(p.symbol.replace('USDT', '')) + (p.side === 'long' ? '▲' : '▼') + '</button>';
      }).join(' ') + '</div>';
    }
    S.legend.innerHTML = h;
  }

  var api = {
    init: function (o) {
      S.el = o.container; S.host = S.el.querySelector('.pos-host'); S.legend = S.el.querySelector('.pos-legend');
      S.getKlines = o.getKlines; S.tr = o.t || S.tr; S.onPick = o.onPick || null; S.theme = o.theme || 'dark';
      S.legend.addEventListener('click', function (e) {
        var b = e.target.closest && e.target.closest('[data-pos-sym]'); if (b && S.onPick) S.onPick(b.dataset.posSym);
      });
    },
    // Replace the full position list (called after every exchange refresh). Entries closed on the exchange vanish immediately.
    setPositions: function (list) { S.positions = Array.isArray(list) ? list.slice() : []; if (S.visible) syncLines(); },
    // live price from the app's existing ticker stream: updates PnL + the forming candle
    tick: function (sym, price) {
      if (!(price > 0)) return;
      var changed = false;
      S.positions.forEach(function (p) {
        if (p.symbol !== sym) return; p.mark = price;
        p.pnl = (price - p.entry) * p.qty * (p.side === 'long' ? 1 : -1); changed = true;
      });
      if (!S.visible) return;
      if (sym === S.symbol && S.series && S.lastBar) {
        var b = S.lastBar, nowSec = Math.floor(Date.now() / 1000), span = tfSec(S.tf);
        if (nowSec >= b.time + span) { S.lastBar = b = { time: b.time + Math.floor((nowSec - b.time) / span) * span, open: price, high: price, low: price, close: price }; }
        else { b.close = price; if (price > b.high) b.high = price; if (price < b.low) b.low = price; }
        try { S.series.update(b); } catch (e) { }
      }
      if (changed) syncLines();
    },
    setSymbol: function (sym, tf) {
      var ch = sym !== S.symbol || tf !== S.tf; S.symbol = sym; S.tf = tf || S.tf;
      if (S.visible && ch) { clearLines(); loadBars().then(syncLines); }
    },
    setTheme: function (th) { S.theme = th; applyTheme(); syncLines(); },
    show: async function () {
      S.visible = true;
      try { await loadLib(); } catch (e) { setMsg(S.tr('pos.libFail')); return; }
      build(); applyTheme(); await loadBars(); syncLines();
      clearInterval(S.timer); S.timer = setInterval(function () { if (S.visible && !document.hidden) loadBars().then(syncLines); }, 30000);
    },
    hide: function () { S.visible = false; clearInterval(S.timer); },
    rerender: function () { if (S.visible) syncLines(); },
    // exposed for tests
    _state: function () { return { lines: Array.from(S.lines.keys()), prices: Array.from(S.lines.values()).map(function (v) { return v.price; }), visible: visiblePositions().length }; }
  };
  function clearLines() { S.lines.forEach(function (v) { try { S.series.removePriceLine(v.line); } catch (e) { } }); S.lines.clear(); }
  window.CTBPos = api;
})();
