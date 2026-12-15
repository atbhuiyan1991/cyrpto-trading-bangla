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
