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
