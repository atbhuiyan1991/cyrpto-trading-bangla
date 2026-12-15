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
