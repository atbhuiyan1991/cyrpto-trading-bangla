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
