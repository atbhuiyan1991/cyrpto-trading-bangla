// atb_engine.js — the ATB engine files concatenated UNCHANGED (config, adapters, analysis, scanner) + a server Http shim.
// Source: the website's atb/ folder. Do not edit the strategy here; change it in the website and re-generate.

const CONFIG = {
  exchanges: {
    defaultMode: 'BOTH' // 'BOTH' | 'BINANCE' | 'BYBIT'
  },

  timeframes: {
    daily: '1d',
    sweep: '15m',
    mss: '5m',
    ob: '5m',
    confirmation: '1m'
  },

  // How many candles to request per timeframe.
  // Must be large enough to cover the waiting windows in `smc` below:
  //   sweep : 36 x 15m wait + 48 lookback        -> 100
  //   mss   : (36 x 15m + 24 x 5m) in 5m candles -> 160
  //   conf  : 24 x 5m after MSS = 120 x 1m       -> 200
  limits: {
    daily: 5,
    sweep: 100,
    mss: 160,
    confirmation: 200
  },

  network: {
    timeoutMs: 8000,
    retries: 2,          // retries on timeout / 429 / 5xx
    retryBaseMs: 600,    // exponential backoff base
    corsProxy: {
      // Used ONLY when the direct request fails at network level (CORS / DNS /
      // timeout) or the exchange answers 403 / 451 (geo / WAF block).
      // Never used for 429 / 5xx (that would only make rate limits worse).
      enabled: true,
      url: 'https://api.allorigins.win/raw?url='
    }
  },

  scanner: {
    // ---- Altcoin universe -------------------------------------------------
    altOnly: true,                 // skip majors / stables / wrapped / index perps
    excludeBases: [
      'BTC', 'ETH',                                            // majors
      'USDC', 'FDUSD', 'TUSD', 'BUSD', 'USDP', 'DAI', 'USDE',  // stablecoins
      'EUR', 'AEUR', 'EURI',
      'WBTC', 'WBETH', 'STETH', 'WSTETH', 'CBBTC',             // wrapped / staked
      'PAXG', 'XAUT',                                          // tokenised gold
      'BTCDOM', 'DEFI'                                         // index perps
    ],

    // ---- Watchlist filters -------------------------------------------------
    candidatePoolPerExchange: 45,  // liquid alts examined per exchange
    maxWatchlistPerExchange: 15,   // alts that PASS the ATR gate and get full analysis
    minQuoteVolume24h: 15_000_000, // 15M USDT
    maxSpreadPct: 0.0015,          // 0.15%
    max24hPumpPct: 45,             // skip extreme parabolic moves
    minAtrPct: 0.0025,             // 0.25% (5m ATR / price)
    maxAtrPct: 0.05,               // 5%

    // ---- BTC context -------------------------------------------------------
    btcConflictFilter: true,       // reject LONG when BTC dumps / SHORT when BTC pumps
    btcConflictPct: 0.006,         // 0.6% BTC move ...
    btcConflictLookbackCandles: 12,// ... over the last 12 x 5m candles (1h)

    concurrency: 5,
    autoScanIntervalMs: 60_000,
    tickerCacheMs: 20_000
  },

  smc: {
    sweepLookbackCandles: 48,      // 15m candles searched for a PDH/PDL sweep (12h)
    minSweepPct: 0.0005,           // 0.05% minimum beyond PDH/PDL
    maxSweepPct: 0.03,             // 3% maximum wick sweep
    swingLookback: 4,
    displacementBodyMult: 1.4,
    displacementBodyRatio: 0.55,
    maxWaitCandlesAfterSweep: 36,  // 15m candles
    maxWaitCandlesAfterMss: 24,    // 5m candles
    confirmWindowCandles: 3,       // 1m candles allowed between OB touch and confirmation
    maxConfirmAgeCandles: 10,      // 1m candles: older confirmation = stale entry
    maxEntryDriftR: 0.5,           // price already > 0.5R beyond entry = missed
    slBufferAtrMult: 0.25,
    minRiskReward: 1.8,
    maxTargetR: 4,                 // cap TP at 4R so R:R stays realistic
    maxRiskPct: 0.035              // reject if SL distance > 3.5%
  },

  storageKeys: {
    logs: 'smc_engine_logs_v1',
    mode: 'smc_engine_mode_v1',
    sound: 'smc_engine_sound_v1',
    satellite: 'smc_engine_satellite_v1',
    auto: 'smc_engine_auto_v1',
    notify: 'smc_engine_notify_v1',
    alerted: 'smc_engine_alerted_v1'
  }
};


// ---- server-side Http (same interface as ATB's http.js; no browser, no CORS proxy, no CTBBridge) ----
const Http = (() => {
  class HttpError extends Error { constructor(status) { super(`HTTP ${status}`); this.name = 'HttpError'; this.status = status; } }
  class NetworkError extends Error { constructor(cause) { super(cause && cause.name === 'AbortError' ? 'Request timeout' : 'Network error'); this.name = 'NetworkError'; this.cause = cause; } }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function attempt(url, timeoutMs) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res;
    try { res = await fetch(url, { signal: ctrl.signal }); }
    catch (e) { throw new NetworkError(e); }
    finally { clearTimeout(timer); }
    if (!res.ok) throw new HttpError(res.status);
    try { return await res.json(); } catch (e) { throw new NetworkError(e); }
  }
  const retryable = (e) => e instanceof NetworkError || e.status === 429 || e.status >= 500;
  async function getJson(url) {
    const cfg = CONFIG.network; let lastErr = null;
    for (let i = 0; i <= cfg.retries; i++) {
      try { return await attempt(url, cfg.timeoutMs); }
      catch (e) { lastErr = e instanceof HttpError || e instanceof NetworkError ? e : new NetworkError(e); }
      if (!retryable(lastErr)) break;
      if (i < cfg.retries) await sleep(cfg.retryBaseMs * 2 ** i);
    }
    throw lastErr;
  }
  return { getJson, HttpError, NetworkError };
})();

const BinanceExchange = (() => {
  const BASE_URL = 'https://fapi.binance.com';

  function normalizeKline(symbol, interval, row) {
    return {
      exchange: 'BINANCE',
      symbol,
      interval,
      openTime: Number(row[0]),
      open: Number(row[1]),
      high: Number(row[2]),
      low: Number(row[3]),
      close: Number(row[4]),
      volume: Number(row[5]),
      closeTime: Number(row[6])
    };
  }

  // Crypto-only filter: Binance marks stock/ETF/commodity perps as TRADIFI_PERPETUAL.
  let cryptoCache = null;
  async function cryptoSymbols() {
    if (cryptoCache && Date.now() - cryptoCache.at < 3600000) return cryptoCache.set;
    try {
      const info = await Http.getJson(`${BASE_URL}/fapi/v1/exchangeInfo`);
      const set = new Set(info.symbols.filter((s) => s.contractType === 'PERPETUAL').map((s) => s.symbol));
      if (!set.size) return null;
      cryptoCache = { at: Date.now(), set };
      return set;
    } catch (e) { return cryptoCache ? cryptoCache.set : null; }
  }

  async function fetch24hTickers() {
    // NOTE: /ticker/24hr on Futures has NO bid/ask fields, so the spread has to
    // come from /ticker/bookTicker. If that call fails, spreadPct stays null
    // (unknown) instead of a fake 0.
    const [data, book] = await Promise.all([
      Http.getJson(`${BASE_URL}/fapi/v1/ticker/24hr`),
      Http.getJson(`${BASE_URL}/fapi/v1/ticker/bookTicker`).catch(() => null)
    ]);

    if (!Array.isArray(data)) throw new Error('Binance ticker: unexpected response');
    const cryptoSet = await cryptoSymbols();

    const bookMap = new Map();
    if (Array.isArray(book)) {
      for (const b of book) bookMap.set(b.symbol, b);
    }

    return data
      .filter((t) => typeof t.symbol === 'string' && t.symbol.endsWith('USDT'))
      .map((t) => {
        const b = bookMap.get(t.symbol);
        const bid = b ? Number(b.bidPrice) : NaN;
        const ask = b ? Number(b.askPrice) : NaN;
        const spreadPct = bid > 0 && ask > 0 ? Math.max(0, (ask - bid) / bid) : null;

        return {
          exchange: 'BINANCE',
          exchangeLabel: 'Binance Futures',
          symbol: t.symbol,
          lastPrice: Number(t.lastPrice),
          quoteVolume24h: Number(t.quoteVolume),
          priceChangePct24h: Number(t.priceChangePercent),
          spreadPct,
          nonCrypto: cryptoSet ? !cryptoSet.has(t.symbol) : null
        };
      });
  }

  async function fetchKlines(symbol, interval, limit = 120) {
    const url = `${BASE_URL}/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&limit=${limit}`;
    const rows = await Http.getJson(url);
    if (!Array.isArray(rows)) throw new Error(`Binance klines (${symbol} ${interval}): unexpected response`);
    return rows
      .map((r) => normalizeKline(symbol, interval, r))
      .sort((a, b) => a.openTime - b.openTime);
  }

  return { id: 'BINANCE', label: 'Binance Futures', fetch24hTickers, fetchKlines };
})();

const BybitExchange = (() => {
  const BASE_URL = 'https://api.bybit.com';

  const INTERVAL_MAP = { '1m': '1', '5m': '5', '15m': '15', '1h': '60', '4h': '240', '1d': 'D' };
  const INTERVAL_MS = {
    '1m': 60_000,
    '5m': 300_000,
    '15m': 900_000,
    '1h': 3_600_000,
    '4h': 14_400_000,
    '1d': 86_400_000
  };

  function assertOk(json, label) {
    if (!json || json.retCode !== 0) {
      throw new Error(`${label}: ${json && json.retMsg ? json.retMsg : 'unexpected response'}`);
    }
  }

  function normalizeKline(symbol, interval, row) {
    const openTime = Number(row[0]);
    return {
      exchange: 'BYBIT',
      symbol,
      interval,
      openTime,
      open: Number(row[1]),
      high: Number(row[2]),
      low: Number(row[3]),
      close: Number(row[4]),
      volume: Number(row[5]),
      closeTime: openTime + (INTERVAL_MS[interval] || 900_000) - 1
    };
  }

  // Crypto-only filter: Bybit labels TradFi perps with symbolType.
  let tradfiCache = null;
  async function tradfiSymbols() {
    if (tradfiCache && Date.now() - tradfiCache.at < 3600000) return tradfiCache.set;
    try {
      const set = new Set();
      let cursor = '';
      do {
        const j = await Http.getJson(`${BASE_URL}/v5/market/instruments-info?category=linear&limit=1000${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`);
        assertOk(j, 'Bybit instruments');
        for (const i of j.result.list) if (/^(stock|etf|commodity|forex)$/i.test(i.symbolType || '') || i.underlyingTicker) set.add(i.symbol);
        cursor = j.result.nextPageCursor || '';
      } while (cursor);
      tradfiCache = { at: Date.now(), set };
      return set;
    } catch (e) { return tradfiCache ? tradfiCache.set : null; }
  }

  async function fetch24hTickers() {
    const json = await Http.getJson(`${BASE_URL}/v5/market/tickers?category=linear`);
    assertOk(json, 'Bybit ticker');
    const list = (json.result && json.result.list) || [];
    const tradfi = await tradfiSymbols();

    return list
      .filter((t) => typeof t.symbol === 'string' && t.symbol.endsWith('USDT'))
      .map((t) => {
        const bid = Number(t.bid1Price);
        const ask = Number(t.ask1Price);
        const spreadPct = bid > 0 && ask > 0 ? Math.max(0, (ask - bid) / bid) : null;

        return {
          exchange: 'BYBIT',
          exchangeLabel: 'Bybit Futures',
          symbol: t.symbol,
          lastPrice: Number(t.lastPrice),
          quoteVolume24h: Number(t.turnover24h),
          priceChangePct24h: Number(t.price24hPcnt) * 100,
          spreadPct,
          nonCrypto: tradfi ? tradfi.has(t.symbol) : null
        };
      });
  }

  async function fetchKlines(symbol, interval, limit = 120) {
    const mapped = INTERVAL_MAP[interval] || interval;
    const url = `${BASE_URL}/v5/market/kline?category=linear&symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(mapped)}&limit=${limit}`;
    const json = await Http.getJson(url);
    assertOk(json, `Bybit klines (${symbol} ${interval})`);
    const rows = (json.result && json.result.list) || [];
    // Bybit returns newest-first; normalise to oldest-first.
    return rows
      .map((r) => normalizeKline(symbol, interval, r))
      .sort((a, b) => a.openTime - b.openTime);
  }

  return { id: 'BYBIT', label: 'Bybit Futures', fetch24hTickers, fetchKlines };
})();

const MarketAdapter = (() => {
  const ADAPTERS = { BINANCE: BinanceExchange, BYBIT: BybitExchange };

  const tickerCache = new Map();     // exchangeId -> { at, data }
  const inflightTickers = new Map(); // exchangeId -> Promise
  const klineCache = new Map();      // key -> { at, value }
  const KLINE_TTL_MS = { '1d': 30 * 60_000 }; // previous-day levels barely change
  const KLINE_CACHE_MAX = 600;

  function getAdapter(exchangeId) {
    const adapter = ADAPTERS[exchangeId];
    if (!adapter) throw new Error(`Unsupported exchange: ${exchangeId}`);
    return adapter;
  }

  function getActiveExchanges(mode) {
    if (mode === 'BOTH') return ['BINANCE', 'BYBIT'];
    getAdapter(mode);
    return [mode];
  }

  // Concurrent callers (scan + satellite) share one request, and results are
  // reused for `maxAgeMs` so the heavy "all tickers" endpoint is not hammered.
  async function fetchTickersByExchange(exchangeId, maxAgeMs = CONFIG.scanner.tickerCacheMs) {
    const hit = tickerCache.get(exchangeId);
    if (hit && Date.now() - hit.at < maxAgeMs) return hit.data;
    if (inflightTickers.has(exchangeId)) return inflightTickers.get(exchangeId);

    const p = getAdapter(exchangeId)
      .fetch24hTickers()
      .then((data) => {
        tickerCache.set(exchangeId, { at: Date.now(), data });
        return data;
      })
      .finally(() => inflightTickers.delete(exchangeId));

    inflightTickers.set(exchangeId, p);
    return p;
  }

  // Splits candles into fully CLOSED ones and the still-forming ("live") one.
  // Analysis must only use closed candles, otherwise signals repaint.
  function splitClosed(candles, now = Date.now()) {
    const closed = [];
    let live = null;
    for (const c of candles) {
      if (c.closeTime < now) closed.push(c);
      else live = c;
    }
    return { closed, live };
  }

  function pruneKlineCache() {
    if (klineCache.size <= KLINE_CACHE_MAX) return;
    const oldest = [...klineCache.entries()].sort((a, b) => a[1].at - b[1].at);
    for (let i = 0; i < oldest.length - KLINE_CACHE_MAX / 2; i++) klineCache.delete(oldest[i][0]);
  }

  // NOTE: no cross-exchange fallback on purpose. Mixing Bybit candles into a
  // Binance signal (or the other way round) produces wrong levels.
  async function fetchKlines(exchangeId, symbol, interval, limit = 120) {
    const ttl = KLINE_TTL_MS[interval] || 0;
    const dayKey = interval === '1d' ? new Date().toISOString().slice(0, 10) : '';
    const key = `${exchangeId}|${symbol}|${interval}|${limit}|${dayKey}`;

    if (ttl) {
      const hit = klineCache.get(key);
      if (hit && Date.now() - hit.at < ttl) return hit.value;
    }

    const raw = await getAdapter(exchangeId).fetchKlines(symbol, interval, limit);
    const value = splitClosed(raw);

    if (ttl) {
      klineCache.set(key, { at: Date.now(), value });
      pruneKlineCache();
    }
    return value;
  }

  return {
    getAdapter,
    getActiveExchanges,
    fetchTickersByExchange,
    fetchKlines,
    splitClosed
  };
})();

// All functions here expect CLOSED candles only (oldest -> newest).
// `liveCandle` (the still-forming 1m candle) is used ONLY to notice that SL/TP
// has already been touched; it never creates a signal by itself.
const SMCAnalysis = (() => {
  function calcATR(candles, period = 14) {
    if (!candles || candles.length < period + 1) return 0;
    const trs = [];
    for (let i = 1; i < candles.length; i++) {
      const curr = candles[i];
      const prev = candles[i - 1];
      trs.push(
        Math.max(
          curr.high - curr.low,
          Math.abs(curr.high - prev.close),
          Math.abs(curr.low - prev.close)
        )
      );
    }
    const slice = trs.slice(-period);
    return slice.reduce((a, b) => a + b, 0) / slice.length;
  }

  function calcAvgBody(candles, period = 20) {
    if (!candles || candles.length === 0) return 0;
    const slice = candles.slice(-period);
    return slice.reduce((sum, c) => sum + Math.abs(c.close - c.open), 0) / slice.length;
  }

  function isDisplacement(candle, avgBody, cfg) {
    const body = Math.abs(candle.close - candle.open);
    const range = candle.high - candle.low;
    if (range <= 0 || avgBody <= 0) return false;
    return body >= avgBody * cfg.displacementBodyMult && body / range >= cfg.displacementBodyRatio;
  }

  // dailyCandles are closed candles, so the last one is "yesterday" (UTC).
  function getPreviousDayLevels(dailyCandles) {
    if (!dailyCandles || dailyCandles.length < 1) return null;
    const prevDay = dailyCandles[dailyCandles.length - 1];
    return { pdh: prevDay.high, pdl: prevDay.low, prevDayClose: prevDay.close };
  }

  function detectLiquiditySweep(sweepCandles, pdh, pdl, cfg) {
    if (!sweepCandles || sweepCandles.length < 5) return null;
    const lookback = sweepCandles.slice(-cfg.sweepLookbackCandles);

    // Most recent valid sweep first.
    for (let i = lookback.length - 1; i >= 0; i--) {
      const c = lookback[i];
      const later = lookback.slice(i + 1);

      // LONG: sell-side sweep below PDL + close back above PDL.
      if (c.low < pdl) {
        const pct = (pdl - c.low) / pdl;
        if (
          pct >= cfg.minSweepPct &&
          pct <= cfg.maxSweepPct &&
          c.close > pdl &&
          !later.some((x) => x.close < pdl) // reclaim failed later = sweep is void
        ) {
          return {
            side: 'LONG',
            sweepPrice: c.low,
            levelSwept: pdl,
            sweepOpenTime: c.openTime,
            sweepTime: c.closeTime
          };
        }
      }

      // SHORT: buy-side sweep above PDH + close back below PDH.
      if (c.high > pdh) {
        const pct = (c.high - pdh) / pdh;
        if (
          pct >= cfg.minSweepPct &&
          pct <= cfg.maxSweepPct &&
          c.close < pdh &&
          !later.some((x) => x.close > pdh)
        ) {
          return {
            side: 'SHORT',
            sweepPrice: c.high,
            levelSwept: pdh,
            sweepOpenTime: c.openTime,
            sweepTime: c.closeTime
          };
        }
      }
    }
    return null;
  }

  function detectMSSAndOB(mssCandles, side, sweep, cfg) {
    const none = { mss: null, ob: null };
    if (!mssCandles || mssCandles.length < cfg.swingLookback * 2 + 2) return none;

    // MSS must come from candles that START after the sweep candle has closed.
    // (Previously findIndex() === -1 made the scan start from index 4, i.e. it
    // could pick an MSS that happened BEFORE the sweep.)
    const startIdx = mssCandles.findIndex((c) => c.openTime > sweep.sweepTime);
    if (startIdx === -1) return none;

    for (let i = Math.max(startIdx, cfg.swingLookback); i < mssCandles.length; i++) {
      const c = mssCandles[i];
      const windowSlice = mssCandles.slice(Math.max(0, i - cfg.swingLookback * 2), i);
      if (windowSlice.length < cfg.swingLookback) continue;

      // Average body from candles BEFORE i only (no look-ahead).
      const avgBody = calcAvgBody(mssCandles.slice(Math.max(0, i - 20), i), 20);

      if (side === 'LONG') {
        const swingHigh = Math.max(...windowSlice.map((x) => x.high));
        if (c.close > c.open && c.close > swingHigh && isDisplacement(c, avgBody, cfg)) {
          for (let j = i - 1; j >= Math.max(0, i - 6); j--) {
            const o = mssCandles[j];
            if (o.close < o.open && o.closeTime >= sweep.sweepOpenTime) {
              return {
                mss: { side, breakLevel: swingHigh, breakClose: c.close, mssIndex: i, mssTime: c.closeTime },
                ob: { side, low: o.low, high: Math.max(o.open, o.close), createdTime: o.closeTime }
              };
            }
          }
        }
      } else {
        const swingLow = Math.min(...windowSlice.map((x) => x.low));
        if (c.close < c.open && c.close < swingLow && isDisplacement(c, avgBody, cfg)) {
          for (let j = i - 1; j >= Math.max(0, i - 6); j--) {
            const o = mssCandles[j];
            if (o.close > o.open && o.closeTime >= sweep.sweepOpenTime) {
              return {
                mss: { side, breakLevel: swingLow, breakClose: c.close, mssIndex: i, mssTime: c.closeTime },
                ob: { side, low: Math.min(o.open, o.close), high: o.high, createdTime: o.closeTime }
              };
            }
          }
        }
      }
    }
    return none;
  }

  // Looks ONLY at 1m candles that opened after the MSS candle closed.
  //  - invalidated : a 1m candle closed through the far side of the OB
  //  - retested    : price has touched the OB zone
  //  - confirmed   : bullish/bearish candle beating the touch candle within
  //                  `confirmWindowCandles` of the touch
  function checkRetestAndConfirmation(confCandles, ob, side, mssTime, cfg) {
    const out = { retested: false, confirmed: false, invalidated: false, entryPrice: null, confirmIndex: -1, confirmTime: null };
    if (!confCandles || !ob) return out;

    const startIdx = confCandles.findIndex((c) => c.openTime > mssTime);
    if (startIdx === -1) return out;

    let lastTouch = -1;
    for (let i = startIdx; i < confCandles.length; i++) {
      const c = confCandles[i];

      if (side === 'LONG' && c.close < ob.low) return { ...out, invalidated: true };
      if (side === 'SHORT' && c.close > ob.high) return { ...out, invalidated: true };

      // Confirmation is judged against the previous touch candle.
      if (lastTouch >= 0 && i - lastTouch <= cfg.confirmWindowCandles) {
        const t = confCandles[lastTouch];
        if (side === 'LONG' && c.close > c.open && c.close > t.high) {
          return { ...out, retested: true, confirmed: true, entryPrice: c.close, confirmIndex: i, confirmTime: c.closeTime };
        }
        if (side === 'SHORT' && c.close < c.open && c.close < t.low) {
          return { ...out, retested: true, confirmed: true, entryPrice: c.close, confirmIndex: i, confirmTime: c.closeTime };
        }
      }

      if (c.low <= ob.high && c.high >= ob.low) lastTouch = i;
    }

    return { ...out, retested: lastTouch >= 0 };
  }

  // Which came first after entry: SL or TP? Same candle -> SL (conservative).
  function firstHit(afterCandles, side, sl, tp) {
    for (const c of afterCandles) {
      const slHit = side === 'LONG' ? c.low <= sl : c.high >= sl;
      const tpHit = side === 'LONG' ? c.high >= tp : c.low <= tp;
      if (slHit) return 'SL';
      if (tpHit) return 'TP';
    }
    return null;
  }

  function evaluateSymbol({ ticker, dailyCandles, sweepCandles, mssCandles, confCandles, liveCandle = null, btcMove = null, cfg }) {
    const levels = getPreviousDayLevels(dailyCandles);
    const atr = calcATR(mssCandles, 14);
    const currentPrice = ticker.lastPrice;

    const baseResult = {
      id: `${ticker.exchange}_${ticker.symbol}_PENDING`,
      exchange: ticker.exchange,
      exchangeLabel: ticker.exchangeLabel,
      symbol: ticker.symbol,
      volume24h: ticker.quoteVolume24h,
      side: 'NEUTRAL',
      state: 'WATCH',
      entry: null,
      sl: null,
      tp: null,
      rr: null,
      pdh: levels ? levels.pdh : null,
      pdl: levels ? levels.pdl : null,
      reason: 'Watching for PDH/PDL liquidity sweep',
      updatedAt: new Date().toISOString()
    };

    if (!levels || !currentPrice) {
      return { ...baseResult, state: 'REJECT', reason: 'Insufficient candle or price data' };
    }

    const sweep = detectLiquiditySweep(sweepCandles, levels.pdh, levels.pdl, cfg.smc);
    if (!sweep) {
      return {
        ...baseResult,
        id: `${ticker.exchange}_${ticker.symbol}_${levels.pdh}_${levels.pdl}_WATCH`,
        reason: `No valid PDH (${levels.pdh}) / PDL (${levels.pdl}) sweep yet`
      };
    }

    const candlesSinceSweep = sweepCandles.filter((c) => c.closeTime >= sweep.sweepTime).length;
    if (candlesSinceSweep > cfg.smc.maxWaitCandlesAfterSweep) {
      return {
        ...baseResult,
        id: `${ticker.exchange}_${ticker.symbol}_${sweep.side}_${sweep.sweepTime}_EXPIRED`,
        side: sweep.side,
        state: 'EXPIRED',
        reason: `${sweep.side} sweep expired after ${candlesSinceSweep} candles without setup`
      };
    }

    const { mss, ob } = detectMSSAndOB(mssCandles, sweep.side, sweep, cfg.smc);
    if (!mss || !ob) {
      return {
        ...baseResult,
        id: `${ticker.exchange}_${ticker.symbol}_${sweep.side}_${sweep.sweepTime}_WAIT_MSS`,
        side: sweep.side,
        state: 'WAIT',
        reason: `${sweep.side} sweep detected — waiting for MSS & valid OB`
      };
    }

    const candlesSinceMss = mssCandles.filter((c) => c.closeTime >= mss.mssTime).length;
    if (candlesSinceMss > cfg.smc.maxWaitCandlesAfterMss) {
      return {
        ...baseResult,
        id: `${ticker.exchange}_${ticker.symbol}_${sweep.side}_${mss.mssTime}_EXPIRED`,
        side: sweep.side,
        state: 'EXPIRED',
        reason: `Setup expired waiting for ${sweep.side} OB retest`
      };
    }

    const signalId = `${ticker.exchange}_${ticker.symbol}_${sweep.side}_${mss.mssTime}`;
    const ret = checkRetestAndConfirmation(confCandles, ob, sweep.side, mss.mssTime, cfg.smc);

    if (ret.invalidated) {
      return {
        ...baseResult,
        id: `${signalId}_INVALID_OB`,
        side: sweep.side,
        state: 'REJECT',
        reason: `OB [${ob.low.toFixed(4)} - ${ob.high.toFixed(4)}] invalidated — price closed through the zone`
      };
    }

    if (!ret.retested) {
      return {
        ...baseResult,
        id: `${signalId}_WAIT_RETEST`,
        side: sweep.side,
        state: 'WAIT',
        reason: `MSS & OB ready [${ob.low.toFixed(4)} - ${ob.high.toFixed(4)}] — waiting for OB retest`
      };
    }

    if (!ret.confirmed) {
      return {
        ...baseResult,
        id: `${signalId}_WAIT_CONF`,
        side: sweep.side,
        state: 'WAIT',
        reason: 'OB retested — waiting for confirmation candle'
      };
    }

    // ---- Build the trade plan -------------------------------------------
    const buffer = atr > 0 ? atr * cfg.smc.slBufferAtrMult : currentPrice * 0.002;
    const entry = ret.entryPrice;
    const isLong = sweep.side === 'LONG';
    const sl = isLong ? Math.min(ob.low, sweep.sweepPrice) - buffer : Math.max(ob.high, sweep.sweepPrice) + buffer;
    const risk = isLong ? entry - sl : sl - entry;

    if (!(risk > 0)) {
      return { ...baseResult, id: `${signalId}_REJECT_LEVELS`, side: sweep.side, state: 'REJECT', reason: 'Rejected: invalid SL/entry geometry' };
    }

    const targetLevel = isLong ? levels.pdh : levels.pdl;
    const levelUsable = isLong ? targetLevel > entry : targetLevel < entry;
    let tp = levelUsable ? targetLevel : isLong ? entry + risk * cfg.smc.minRiskReward : entry - risk * cfg.smc.minRiskReward;

    const maxTp = isLong ? entry + risk * cfg.smc.maxTargetR : entry - risk * cfg.smc.maxTargetR;
    let tpCapped = false;
    if (isLong ? tp > maxTp : tp < maxTp) {
      tp = maxTp;
      tpCapped = true;
    }

    const reward = Math.abs(tp - entry);
    const riskPct = risk / entry;
    const rr = reward / risk;
    const plan = { entry, sl, tp, rr: Number(rr.toFixed(2)) };

    if (riskPct > cfg.smc.maxRiskPct) {
      return {
        ...baseResult, ...plan, id: `${signalId}_REJECT_SL`, side: sweep.side, state: 'REJECT',
        reason: `Rejected: SL distance (${(riskPct * 100).toFixed(2)}%) exceeds max allowed`
      };
    }
    if (rr < cfg.smc.minRiskReward) {
      return {
        ...baseResult, ...plan, id: `${signalId}_REJECT_RR`, side: sweep.side, state: 'REJECT',
        reason: `Rejected: R:R (${rr.toFixed(2)}) below minimum (${cfg.smc.minRiskReward})`
      };
    }

    // ---- Is the entry still actionable? ----------------------------------
    const after = confCandles.slice(ret.confirmIndex + 1).concat(liveCandle ? [liveCandle] : []);
    const hit = firstHit(after, sweep.side, sl, tp);
    if (hit === 'SL') {
      return {
        ...baseResult, ...plan, id: `${signalId}_SL_HIT`, side: sweep.side, state: 'REJECT',
        reason: 'Setup failed: SL was already touched after the entry candle'
      };
    }
    if (hit === 'TP') {
      return {
        ...baseResult, ...plan, id: `${signalId}_TP_DONE`, side: sweep.side, state: 'EXPIRED',
        reason: 'Setup played out: TP was already reached'
      };
    }

    const ageCandles = confCandles.length - 1 - ret.confirmIndex;
    if (ageCandles > cfg.smc.maxConfirmAgeCandles) {
      return {
        ...baseResult, ...plan, id: `${signalId}_STALE`, side: sweep.side, state: 'EXPIRED',
        reason: `Entry is stale: confirmation was ${ageCandles + 1}m ago`
      };
    }

    const driftR = (isLong ? currentPrice - entry : entry - currentPrice) / risk;
    if (driftR > cfg.smc.maxEntryDriftR) {
      return {
        ...baseResult, ...plan, id: `${signalId}_MISSED`, side: sweep.side, state: 'EXPIRED',
        reason: `Missed: price already ${driftR.toFixed(2)}R beyond entry`
      };
    }

    // ---- BTC context (alts follow BTC) -----------------------------------
    if (cfg.scanner.btcConflictFilter && btcMove !== null && btcMove !== undefined) {
      const thr = cfg.scanner.btcConflictPct;
      if ((isLong && btcMove <= -thr) || (!isLong && btcMove >= thr)) {
        return {
          ...baseResult, ...plan, id: `${signalId}_BTC_CONFLICT`, side: sweep.side, state: 'REJECT',
          reason: `BTC conflict: BTC ${(btcMove * 100).toFixed(2)}% over last hour against this ${sweep.side}`
        };
      }
    }

    return {
      ...baseResult,
      ...plan,
      id: signalId,
      side: sweep.side,
      state: 'VALID SETUP',
      reason:
        `Sweep + MSS + OB retest confirmed ${ageCandles + 1}m ago on ${ticker.exchangeLabel}` +
        (tpCapped ? ` (TP capped at ${cfg.smc.maxTargetR}R)` : ''),
      updatedAt: new Date().toISOString()
    };
  }

  return { calcATR, evaluateSymbol, detectLiquiditySweep, detectMSSAndOB, checkRetestAndConfirmation };
})();

const SignalScanner = (() => {
  // "1000PEPEUSDT" -> "PEPE", "BTCUSDT" -> "BTC"
  function baseAsset(symbol) {
    return symbol.replace(/USDT$/, '').replace(/^(1000000|10000|1000|1M)/, '');
  }

  function isExcluded(symbol, cfg) {
    if (!cfg.scanner.altOnly) return false;
    return cfg.scanner.excludeBases.includes(baseAsset(symbol));
  }

  function passesScannerFilters(t, cfg) {
    if (!t || !(t.lastPrice > 0)) return false;
    // crypto only; null = could not verify, so skip rather than risk a stock/commodity signal
    if (cfg.scanner.altOnly && (t.nonCrypto === true || t.nonCrypto === null)) return false;
    if (!(t.quoteVolume24h >= cfg.scanner.minQuoteVolume24h)) return false;
    // spreadPct === null means "unknown" -> don't reject on missing data.
    if (t.spreadPct !== null && t.spreadPct > cfg.scanner.maxSpreadPct) return false;
    if (Math.abs(t.priceChangePct24h) > cfg.scanner.max24hPumpPct) return false;
    if (isExcluded(t.symbol, cfg)) return false;
    return true;
  }

  // Liquid, tradable universe (alts only when altOnly), most liquid first.
  function buildUniverse(tickers, cfg) {
    return tickers
      .filter((t) => passesScannerFilters(t, cfg))
      .sort((a, b) => b.quoteVolume24h - a.quoteVolume24h);
  }

  async function runPool(items, concurrency, worker) {
    const results = new Array(items.length);
    let cursor = 0;
    async function runner() {
      while (true) {
        const i = cursor++;
        if (i >= items.length) return;
        results[i] = await worker(items[i], i);
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, runner));
    return results;
  }

  async function getBtcMove(exchangeId, cfg) {
    const { closed } = await MarketAdapter.fetchKlines(exchangeId, 'BTCUSDT', cfg.timeframes.mss, 40);
    const n = cfg.scanner.btcConflictLookbackCandles;
    if (closed.length <= n) return null;
    const last = closed[closed.length - 1].close;
    const ref = closed[closed.length - 1 - n].close;
    return ref > 0 ? last / ref - 1 : null;
  }

  async function scanExchange(exchangeId, cfg, onProgress) {
    const warnings = [];
    const tickers = await MarketAdapter.fetchTickersByExchange(exchangeId);
    const pool = buildUniverse(tickers, cfg).slice(0, cfg.scanner.candidatePoolPerExchange);

    let btcMove = null;
    if (cfg.scanner.btcConflictFilter) {
      try {
        btcMove = await getBtcMove(exchangeId, cfg);
      } catch (err) {
        warnings.push(`[${exchangeId}] BTC context unavailable (${err.message}) — BTC filter skipped`);
      }
    }

    const cap = cfg.scanner.maxWatchlistPerExchange;
    let accepted = 0;
    let atrFiltered = 0;
    let errors = 0;
    const errorSamples = [];

    const results = await runPool(pool, cfg.scanner.concurrency, async (ticker) => {
      if (accepted >= cap) return null;
      try {
        // 1) cheap gate first: 5m candles -> ATR%. Coins that fail never take a watchlist slot.
        const mss = await MarketAdapter.fetchKlines(exchangeId, ticker.symbol, cfg.timeframes.mss, cfg.limits.mss);
        const atr = SMCAnalysis.calcATR(mss.closed, 14);
        const atrPct = atr / ticker.lastPrice;
        if (mss.closed.length < 30 || atrPct < cfg.scanner.minAtrPct || atrPct > cfg.scanner.maxAtrPct) {
          atrFiltered++;
          return null;
        }
        if (accepted >= cap) return null; // re-check: another worker may have filled the list
        accepted++;

        // 2) full analysis only for accepted coins
        const [daily, sweep, conf] = await Promise.all([
          MarketAdapter.fetchKlines(exchangeId, ticker.symbol, cfg.timeframes.daily, cfg.limits.daily),
          MarketAdapter.fetchKlines(exchangeId, ticker.symbol, cfg.timeframes.sweep, cfg.limits.sweep),
          MarketAdapter.fetchKlines(exchangeId, ticker.symbol, cfg.timeframes.confirmation, cfg.limits.confirmation)
        ]);

        return SMCAnalysis.evaluateSymbol({
          ticker,
          dailyCandles: daily.closed,
          sweepCandles: sweep.closed,
          mssCandles: mss.closed,
          confCandles: conf.closed,
          liveCandle: conf.live,
          btcMove,
          cfg
        });
      } catch (err) {
        errors++;
        if (errorSamples.length < 3) errorSamples.push(`${ticker.symbol}: ${err.message}`);
        return null;
      } finally {
        if (typeof onProgress === 'function') onProgress(exchangeId, ticker.symbol);
      }
    });

    if (errors > 0) {
      warnings.push(`[${exchangeId}] ${errors} symbol(s) failed to load (${errorSamples.join('; ')})`);
    }

    const signals = results.filter(Boolean);
    return { totalTickers: tickers.length, watchlistCount: signals.length, atrFiltered, errors, warnings, signals };
  }

  async function runScan(mode, cfg, onProgress) {
    const exchanges = MarketAdapter.getActiveExchanges(mode);
    const settled = await Promise.allSettled(exchanges.map((ex) => scanExchange(ex, cfg, onProgress)));

    const out = { totalTickers: 0, watchlistCount: 0, atrFiltered: 0, errors: 0, warnings: [], signals: [] };
    let failed = 0;

    settled.forEach((r, i) => {
      if (r.status === 'fulfilled') {
        out.totalTickers += r.value.totalTickers;
        out.watchlistCount += r.value.watchlistCount;
        out.atrFiltered += r.value.atrFiltered;
        out.errors += r.value.errors;
        out.warnings.push(...r.value.warnings);
        out.signals.push(...r.value.signals);
      } else {
        failed++;
        out.warnings.push(`[${exchanges[i]}] scan failed: ${r.reason && r.reason.message ? r.reason.message : r.reason}`);
      }
    });

    if (failed === exchanges.length) throw new Error(out.warnings.join(' | '));

    const order = { 'VALID SETUP': 1, WAIT: 2, WATCH: 3, REJECT: 4, EXPIRED: 5 };
    out.signals.sort(
      (a, b) =>
        (order[a.state] || 99) - (order[b.state] || 99) ||
        (b.volume24h || 0) - (a.volume24h || 0)
    );
    return out;
  }

  return { runScan, buildUniverse, baseAsset };
})();


export { SignalScanner, CONFIG };
