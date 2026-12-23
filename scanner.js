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
