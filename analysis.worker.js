/* analysis.worker.js — runs Signal Engine on symbols.
   Supports Binance + Bybit. Fetches funding, verifies freshness, tags roundId.
   Uses analysis.js via importScripts. Sends results back to main thread. */
'use strict';
importScripts('./analysis.js', './marketdata.js');
const C = self.CTB;

const BYBIT_TF = { '5m': '5', '15m': '15', '1h': '60', '4h': '240', '1d': 'D' };

// ---------- Klines (Binance + Bybit) ----------
// Market data: shared client (cache + de-dup + weight budget + 429/418 cooldown). The 15m MTF fetch (100) is served from the 300-bar base fetch.
// Budget here is separate from the page's (each context counts its own requests), so the worker is capped below the exchange limit too.
const MD = self.CTBMD;
const mdClient = MD.createKlineClient({ fetchRows: MD.makeFetchRows(function(){ return fetch.apply(self, arguments); }),
  budgets: { binance: { windowMs: 60000, max: 900, cost: MD.binanceCost }, bybit: { windowMs: 5000, max: 120, cost: function(){ return 1; } } } });
async function fetchKlines(symbol, tf, limit, ex) {
  ex = ex || 'binance';
  const rows = await mdClient.get(ex, symbol, tf, limit || 300);
  if (ex !== 'bybit' && rows.length < 60) throw new Error('not enough candles');
  return rows;
}

// ---------- Funding ----------
async function fetchFunding(symbol, ex) {
  ex = ex || 'binance';
  try {
    if (ex === 'bybit') {
      const url = 'https://api.bybit.com/v5/market/tickers?category=linear&symbol=' + encodeURIComponent(symbol);
      const r = await fetch(url);
      if (!r.ok) return null;
      const j = await r.json();
      if (j.retCode !== 0 || !j.result || !j.result.list || !j.result.list[0]) return null;
      const d = j.result.list[0];
      const rate = +d.fundingRate;
      if (!Number.isFinite(rate)) return null;
      const hours = +d.fundingIntervalHour || 8;
      // Normalize to 8h equivalent for consistent scoring
      return C.fundingFromRaw(rate * 100, hours);
    }
    const url = 'https://fapi.binance.com/fapi/v1/premiumIndex?symbol=' + encodeURIComponent(symbol);
    const r = await fetch(url);
    if (!r.ok) return null;
    const j = await r.json();
    const rate = +j.lastFundingRate;
    if (!Number.isFinite(rate)) return null;
    return C.fundingFromRaw(rate * 100, 8);
  } catch (e) { return null; }
}

// ---------- MTF ----------
async function fetchMtf(symbol, ex) {
  const tfs = ['5m', '15m', '1h', '4h'];
  const results = await Promise.allSettled(tfs.map(function(tf){
    // closes = CLOSED candles only (the forming candle is dropped)
    return fetchKlines(symbol, tf, 100, ex).then(function(c){ return { tf: tf, closes: c.slice(0, -1).map(function(x){ return +x[4]; }) }; });
  }));
  const per = {};
  let partial = false;
  for (let i = 0; i < tfs.length; i++) {
    const tf = tfs[i], r = results[i];
    if (r.status !== 'fulfilled') { per[tf] = 'Neutral'; partial = true; continue; }
    const closes = r.value.closes;
    const b = C.mtfBias(closes);
    if (!b) { per[tf] = 'Neutral'; partial = true; continue; }
    per[tf] = b;
  }
  return { per: per, sym: symbol, partial: partial };
}

// ---------- Process one symbol ----------
async function processOne(symbol, tf, ex, roundId, minScore, ltfOn) {
  ex = ex || 'binance';

  const candles = await fetchKlines(symbol, tf, 300, ex);
  if (!Array.isArray(candles) || candles.length < 60) throw new Error('not enough candles');

  // MTF (best-effort)
  let mtf = null;
  try { mtf = await fetchMtf(symbol, ex); } catch (e) { mtf = null; }

  // Optional lower-timeframe confirmation data (only fetched when the user switched it on)
  let ltf = null; const ltfTf = (C.LTF_MAP || {})[tf] || '';
  if (ltfOn && ltfTf) { try { ltf = await fetchKlines(symbol, ltfTf, 200, ex); } catch (e) { ltf = null; } }

  // Funding (best-effort)
  let fund = null;
  try { fund = await fetchFunding(symbol, ex); } catch (e) { fund = null; }

  // SAME shared pipeline as Master AI and the main-thread fallback (analysis.js runSignal)
  const R = C.runSignal({ symbol: symbol, tf: tf, candles: candles, mtf: mtf, fund: fund, ltfConfirm: !!ltfOn, ltfTf: ltfTf, ltf: ltf, minScore: minScore });
  const sig = R.sig;

  return {
    ok: true,
    roundId: roundId,
    symbol: symbol,
    tf: tf,
    ex: ex,
    price: R.price,
    score: sig.score,
    dir: sig.dir,
    status: sig.finalStatus,
    plan: sig.plan,
    notes: sig.notes,
    event: R.smc.event,
    mtf: mtf ? mtf.per : null,
    mtfPartial: mtf ? !!mtf.partial : true,
    fund: fund ? { rate: fund.rate } : null,
    fresh: R.fresh,
    gate: sig.gate
  };
}

self.onmessage = async function(e) {
  const data = e.data || {};
  const id = data.id;
  const symbol = data.symbol;
  const tf = data.tf;
  const ex = data.ex || 'binance';
  const roundId = data.roundId || '';
  const minScore = data.minScore || 0;
  try {
    const res = await processOne(symbol, tf, ex, roundId, minScore, !!data.ltfConfirm);
    res.id = id;
    self.postMessage(res);
  } catch (err) {
    self.postMessage({ id: id, roundId: roundId, symbol: symbol, tf: tf, ex: ex, ok: false, err: String((err && err.message) || err) });
  }
};
