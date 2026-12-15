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
