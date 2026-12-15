// ATB SMC Sequence backtest core. Replays the UNMODIFIED ATB engine (SMCAnalysis.evaluateSymbol)
// minute by minute over historical 1m candles. Only candles closed at time t are ever shown to the engine.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ATBBacktest = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const MIN = 60000;
  const DEFAULTS = {
    stepMin: 1,            // replay step (live scanner scans every 60s)
    entryMode: 'next-open',// 'next-open' (realistic) | 'signal' (engine's own entry price)
    feePct: 0.0005,        // taker fee per side (0.05%)
    slipPct: 0.0003,       // slippage per side (0.03%)
    maxHoldMin: 1440       // close at market after 24h if neither SL nor TP hit
  };

  function aggregate(c1, mins) {
    const size = mins * MIN, out = [];
    let cur = null, cnt = 0, bucket = null;
    for (const c of c1) {
      const b = Math.floor(c.openTime / size) * size;
      if (b !== bucket) {
        if (cur && cnt === mins) out.push(cur);
        bucket = b; cnt = 0;
        cur = { openTime: b, closeTime: b + size - 1, open: c.open, high: c.high, low: c.low, close: c.close, volume: 0 };
      }
      if (c.high > cur.high) cur.high = c.high;
      if (c.low < cur.low) cur.low = c.low;
      cur.close = c.close; cur.volume += c.volume; cnt++;
    }
    if (cur && cnt === mins) out.push(cur);
    return out;
  }

  function advance(arr, p, t) { while (p + 1 < arr.length && arr[p + 1].closeTime <= t) p++; return p; }

  function backtestSymbol({ symbol, c1, btc1, SMC, CFG, opts }) {
    const o = Object.assign({}, DEFAULTS, opts || {});
    const n = c1.length;
    const m5 = aggregate(c1, 5), m15 = aggregate(c1, 15), d1 = aggregate(c1, 1440);
    const btc5 = btc1 && symbol !== 'BTCUSDT' ? aggregate(btc1, 5) : null;
    const pre = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + c1[i].close * c1[i].volume;

    const diag = { steps: 0, gateFiltered: 0, validSignals: 0, skippedGeometry: 0, unresolved: 0 };
    const trades = [], seen = new Set();
    let p5 = -1, p15 = -1, pd = -1, pb = -1, busyUntil = -1;
    const start = 1440;

    for (let i = start; i < n - 1; i += o.stepMin) {
      if (i <= busyUntil) continue;
      const t = c1[i].closeTime;
      p5 = advance(m5, p5, t); p15 = advance(m15, p15, t); pd = advance(d1, pd, t);
      if (btc5) pb = advance(btc5, pb, t);
      if (pd < 0 || p5 < 159 || p15 < 99) continue;
      diag.steps++;

      const price = c1[i].close;
      const qv24 = pre[i + 1] - pre[i + 1 - 1440];
      const chg24 = (price / c1[i - 1440].close - 1) * 100;
      const mssWin = m5.slice(p5 - 159, p5 + 1);
      const atrPct = SMC.calcATR(mssWin, 14) / price;
      if (qv24 < CFG.scanner.minQuoteVolume24h || Math.abs(chg24) > CFG.scanner.max24hPumpPct ||
          atrPct < CFG.scanner.minAtrPct || atrPct > CFG.scanner.maxAtrPct) { diag.gateFiltered++; continue; }

      let btcMove = null;
      if (btc5 && pb > CFG.scanner.btcConflictLookbackCandles) {
        const ref = btc5[pb - CFG.scanner.btcConflictLookbackCandles].close;
        if (ref > 0) btcMove = btc5[pb].close / ref - 1;
      }

      const r = SMC.evaluateSymbol({
        ticker: { exchange: 'BACKTEST', exchangeLabel: 'Backtest', symbol, lastPrice: price, quoteVolume24h: qv24 },
        dailyCandles: d1.slice(Math.max(0, pd - 3), pd + 1),
        sweepCandles: m15.slice(p15 - 99, p15 + 1),
        mssCandles: mssWin,
        confCandles: c1.slice(i - 199, i + 1),
        liveCandle: null, btcMove, cfg: CFG
      });
      if (r.state !== 'VALID SETUP' || seen.has(r.id)) continue;
      seen.add(r.id); diag.validSignals++;

      const isLong = r.side === 'LONG';
      const fill = o.entryMode === 'signal' ? r.entry : c1[i + 1].open;
      const sl = r.sl, tp = r.tp;
      const ok = isLong ? (sl < fill && fill < tp) : (tp < fill && fill < sl);
      if (!ok) { diag.skippedGeometry++; continue; }
      const risk = Math.abs(fill - sl), reward = Math.abs(tp - fill);

      let exitIdx = -1, outcome = null, exitPx = null;
      const last = Math.min(n - 1, i + o.maxHoldMin);
      for (let j = i + 1; j <= last; j++) {
        const c = c1[j];
        const slHit = isLong ? c.low <= sl : c.high >= sl;
        const tpHit = isLong ? c.high >= tp : c.low <= tp;
        if (slHit) { outcome = 'SL'; exitIdx = j; exitPx = sl; break; }
        if (tpHit) { outcome = 'TP'; exitIdx = j; exitPx = tp; break; }
      }
      if (!outcome) {
        if (i + o.maxHoldMin <= n - 1) { outcome = 'TIMEOUT'; exitIdx = last; exitPx = c1[last].close; }
        else { diag.unresolved++; break; }
      }
      const gross = (isLong ? exitPx - fill : fill - exitPx) / risk;
      const costR = 2 * (o.feePct + o.slipPct) * fill / risk;
      trades.push({
        symbol, side: r.side, signalTime: t, entryTime: c1[i + 1].openTime, exitTime: c1[exitIdx].closeTime,
        entry: fill, sl, tp, planRR: reward / risk, riskPct: risk / fill, outcome,
        grossR: gross, costR, netR: gross - costR, holdMin: exitIdx - i
      });
      busyUntil = exitIdx;
    }
    return { trades, diag };
  }

  // ---------- statistics ----------
  function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  const mean = (a) => a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0;
  function wilson(k, n) { if (!n) return [0, 0]; const z = 1.96, p = k / n, d = 1 + z * z / n; const c = p + z * z / (2 * n); const m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [(c - m) / d, (c + m) / d]; }
  function bootMean(a, boots = 3000, seed = 7) {
    if (a.length < 2) return [0, 0];
    const rnd = mulberry32(seed), ms = [];
    for (let b = 0; b < boots; b++) { let s = 0; for (let k = 0; k < a.length; k++) s += a[Math.floor(rnd() * a.length)]; ms.push(s / a.length); }
    ms.sort((x, y) => x - y);
    return [ms[Math.floor(boots * 0.025)], ms[Math.floor(boots * 0.975)]];
  }
  function block(trades) {
    const n = trades.length;
    if (!n) return { n: 0 };
    const net = trades.map((t) => t.netR), gross = trades.map((t) => t.grossR);
    const wins = net.filter((x) => x > 0), losses = net.filter((x) => x <= 0);
    const sorted = trades.slice().sort((a, b) => a.signalTime - b.signalTime);
    let cum = 0, peak = 0, dd = 0, streak = 0, maxStreak = 0;
    for (const t of sorted) {
      cum += t.netR; peak = Math.max(peak, cum); dd = Math.max(dd, peak - cum);
      if (t.netR <= 0) { streak++; maxStreak = Math.max(maxStreak, streak); } else streak = 0;
    }
    const avgRR = mean(trades.map((t) => t.planRR)), avgCost = mean(trades.map((t) => t.costR));
    return {
      n, tp: trades.filter((t) => t.outcome === 'TP').length, sl: trades.filter((t) => t.outcome === 'SL').length,
      timeout: trades.filter((t) => t.outcome === 'TIMEOUT').length,
      winRate: wins.length / n, winCI: wilson(wins.length, n),
      avgGrossR: mean(gross), avgNetR: mean(net), netCI: bootMean(net),
      totalNetR: net.reduce((s, x) => s + x, 0),
      profitFactor: losses.length ? wins.reduce((s, x) => s + x, 0) / -losses.reduce((s, x) => s + x, 0) : Infinity,
      maxDrawdownR: dd, maxLossStreak: maxStreak, avgPlanRR: avgRR, avgCostR: avgCost,
      breakEvenWinRate: (1 + avgCost) / (1 + avgRR), avgHoldMin: mean(trades.map((t) => t.holdMin))
    };
  }
  function summarize(trades) {
    const sorted = trades.slice().sort((a, b) => a.signalTime - b.signalTime);
    const mid = Math.floor(sorted.length / 2);
    const syms = {}; for (const t of trades) (syms[t.symbol] = syms[t.symbol] || []).push(t);
    const hours = {}; for (const t of trades) { const h = new Date(t.signalTime).getUTCHours(); const k = h < 8 ? 'Asia 00-08 UTC' : h < 16 ? 'Europe 08-16 UTC' : 'US 16-24 UTC'; (hours[k] = hours[k] || []).push(t); }
    return {
      overall: block(trades),
      long: block(trades.filter((t) => t.side === 'LONG')), short: block(trades.filter((t) => t.side === 'SHORT')),
      firstHalf: block(sorted.slice(0, mid)), secondHalf: block(sorted.slice(mid)),
      bySymbol: Object.entries(syms).map(([s, a]) => ({ symbol: s, ...block(a) })).sort((a, b) => b.n - a.n),
      bySession: Object.entries(hours).map(([s, a]) => ({ session: s, ...block(a) }))
    };
  }
  function verdict(s) {
    const o = s.overall;
    if (!o.n || o.n < 30) return { code: 'LOW_SAMPLE', text: 'ট্রেড সংখ্যা ৩০-এর কম, তাই কোনো সিদ্ধান্ত নেওয়া যায় না। বেশি দিন বা বেশি কয়েন নিয়ে আবার চালান।' };
    if (o.netCI[0] > 0) return { code: 'POSITIVE', text: 'এই সময়ের ডেটায় ফি-স্লিপেজ বাদেও ইতিবাচক এবং পরিসংখ্যানগতভাবে শূন্যের ওপরে। তবুও অন্য সময়ে (ট্রেন্ডিং/সাইডওয়েজ) আবার যাচাই করুন।' };
    if (o.netCI[1] < 0) return { code: 'NEGATIVE', text: 'এই সময়ের ডেটায় ফি-স্লিপেজ বাদে স্পষ্টভাবে লসে। এই সেটিংসে রিয়েল টাকায় ব্যবহার করা ঠিক হবে না।' };
    return { code: 'INCONCLUSIVE', text: 'গড় ফলাফল শূন্যের কাছাকাছি এবং অনিশ্চয়তার পরিসর দুই দিকেই যায়। প্রমাণ হয়নি যে এজ আছে।' };
  }

  // ---------- data fetching (browser + node, global fetch) ----------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function getJson(url, tries = 4) {
    for (let a = 0; a < tries; a++) {
      const res = await fetch(url);
      if (res.ok) return res.json();
      if (res.status === 418) throw new Error('IP temporarily banned by exchange (418). Wait and retry later.');
      if (res.status === 451 || res.status === 403) throw new Error(`Exchange blocked this region (HTTP ${res.status}). Try the other exchange or a VPN.`);
      if (res.status === 429 || res.status >= 500) { await sleep(1500 * (a + 1)); continue; }
      throw new Error(`HTTP ${res.status}`);
    }
    throw new Error('Too many retries');
  }
  const baseAsset = (s) => s.replace(/USDT$/, '').replace(/^(1000000|10000|1000|1M)/, '');

  async function fetchUniverse(exchange, n, CFG) {
    let list;
    if (exchange === 'BINANCE') {
      const d = await getJson('https://fapi.binance.com/fapi/v1/ticker/24hr');
      list = d.map((t) => ({ symbol: t.symbol, vol: +t.quoteVolume, chg: +t.priceChangePercent }));
    } else {
      const d = await getJson('https://api.bybit.com/v5/market/tickers?category=linear');
      list = d.result.list.map((t) => ({ symbol: t.symbol, vol: +t.turnover24h, chg: +t.price24hPcnt * 100 }));
    }
    return list.filter((t) => /^[A-Z0-9]+USDT$/.test(t.symbol) && t.vol >= CFG.scanner.minQuoteVolume24h &&
      Math.abs(t.chg) <= CFG.scanner.max24hPumpPct && !CFG.scanner.excludeBases.includes(baseAsset(t.symbol)))
      .sort((a, b) => b.vol - a.vol).slice(0, n).map((t) => t.symbol);
  }

  async function fetch1m(exchange, symbol, startMs, endMs, throttleMs = 300) {
    const out = [];
    if (exchange === 'BINANCE') {
      let cur = startMs;
      while (cur < endMs) {
        const rows = await getJson(`https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=1m&startTime=${cur}&endTime=${endMs}&limit=1500`);
        if (!rows.length) break;
        for (const r of rows) out.push({ openTime: +r[0], open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5], closeTime: +r[6] });
        cur = +rows[rows.length - 1][0] + MIN;
        if (rows.length < 1500) break;
        await sleep(throttleMs);
      }
    } else {
      let end = endMs;
      while (end > startMs) {
        const d = await getJson(`https://api.bybit.com/v5/market/kline?category=linear&symbol=${symbol}&interval=1&end=${end}&limit=1000`);
        const list = d.result && d.result.list ? d.result.list : [];
        if (!list.length) break;
        for (const r of list) out.push({ openTime: +r[0], open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5], closeTime: +r[0] + MIN - 1 });
        end = +list[list.length - 1][0] - 1;
        await sleep(throttleMs);
      }
      out.sort((a, b) => a.openTime - b.openTime);
    }
    const seenT = new Set();
    return out.filter((c) => c.openTime >= startMs && !seenT.has(c.openTime) && seenT.add(c.openTime));
  }

  function toCSV(trades) {
    const cols = ['symbol', 'side', 'signalTime', 'entryTime', 'exitTime', 'entry', 'sl', 'tp', 'planRR', 'riskPct', 'outcome', 'grossR', 'costR', 'netR', 'holdMin'];
    const iso = (k) => k.endsWith('Time');
    return [cols.join(',')].concat(trades.map((t) => cols.map((k) => iso(k) ? new Date(t[k]).toISOString() : (typeof t[k] === 'number' ? +t[k].toPrecision(8) : t[k])).join(','))).join('\n');
  }

  return { DEFAULTS, aggregate, backtestSymbol, summarize, verdict, fetch1m, fetchUniverse, toCSV };
});
