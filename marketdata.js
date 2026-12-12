/* marketdata.js — shared kline client for the page AND the Autopilot worker (no DOM, no globals except root.CTBMD).
 *  - cache per exchange|symbol|timeframe; a larger cached series also serves smaller requests (limit 300 serves 100)
 *  - entries expire by TTL AND when a new candle period starts, so signals made right after a candle close never use pre-close data
 *  - identical in-flight requests share one network call (de-duplication)
 *  - concurrency cap + a rolling request-weight budget per exchange (estimate of Binance/Bybit IP limits)
 *  - HTTP 429 / 418 => cooldown honouring Retry-After; requests wait for short cooldowns and fail fast for long ones
 * All time sources are injectable so the behaviour is unit-testable without a network.
 */
(function (root) {
  'use strict';
  var TF_MS = { '1m': 6e4, '5m': 3e5, '15m': 9e5, '30m': 18e5, '1h': 36e5, '4h': 144e5, '1d': 864e5 };
  var TTL = { '1m': 5e3, '5m': 1e4, '15m': 15e3, '30m': 2e4, '1h': 3e4, '4h': 6e4, '1d': 12e4 };
  // Binance USD-M klines weight by limit; Bybit counted as 1 request.
  function binanceCost(limit) { return limit < 100 ? 1 : limit < 500 ? 2 : limit <= 1000 ? 5 : 10; }
  var DEFAULT_BUDGET = {
    binance: { windowMs: 60000, max: 600, cost: binanceCost },     // exchange limit is 2400/min per IP; this context keeps well below it
    bybit: { windowMs: 5000, max: 120, cost: function () { return 1; } }
  };

  function createKlineClient(opt) {
    opt = opt || {};
    var now = opt.now || Date.now;
    var sleep = opt.sleep || function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    var fetchRows = opt.fetchRows;
    var maxConc = opt.maxConcurrent || 6;
    var maxWait = opt.maxCooldownWaitMs != null ? opt.maxCooldownWaitMs : 20000;
    var budgets = Object.assign({}, DEFAULT_BUDGET, opt.budgets || {});
    var cache = new Map(), inflight = new Map(), cool = {}, spent = {};
    var stats = { hits: 0, sliced: 0, misses: 0, deduped: 0, network: 0, throttled: 0, rateLimited: 0, errors: 0, maxActive: 0 };
    var active = 0, queue = [];

    function ttlFor(tf) { return TTL[tf] || 15000; }
    function fresh(e, tf) {
      var t = now(), ms = TF_MS[tf] || 9e5;
      return (t - e.t) < ttlFor(tf) && Math.floor(t / ms) === Math.floor(e.t / ms);
    }

    // ---- rolling budget ----
    function used(ex) {
      var b = budgets[ex]; if (!b) return 0; var list = spent[ex] || (spent[ex] = []), cut = now() - b.windowMs, s = 0, i = 0;
      while (i < list.length && list[i][0] <= cut) i++; if (i) list.splice(0, i);
      for (var k = 0; k < list.length; k++) s += list[k][1];
      return s;
    }
    async function waitBudget(ex, cost) {
      var b = budgets[ex]; if (!b) return;
      var guard = 0;
      while (used(ex) + cost > b.max && guard++ < 1000) {
        var list = spent[ex] || [], oldest = list.length ? list[0][0] : now();
        var wait = Math.max(25, oldest + b.windowMs - now() + 1);
        stats.throttled++; await sleep(wait);
      }
      (spent[ex] || (spent[ex] = [])).push([now(), cost]);
    }

    // ---- scheduler ----
    function limited(ex, cost, task) {
      return new Promise(function (res, rej) { queue.push({ ex: ex, cost: cost, task: task, res: res, rej: rej }); pump(); });
    }
    function pump() {
      while (active < maxConc && queue.length) {
        var j = queue.shift(); active++; if (active > stats.maxActive) stats.maxActive = active;
        run(j).then(function () { active--; pump(); }, function () { active--; pump(); });
      }
    }
    async function run(j) {
      try {
        var wait = (cool[j.ex] || 0) - now();
        if (wait > 0) {
          if (wait > maxWait) { stats.rateLimited++; var e = new Error('rate-limited: retry in ' + Math.ceil(wait / 1000) + 's'); e.status = 429; throw e; }
          stats.throttled++; await sleep(wait);
        }
        await waitBudget(j.ex, j.cost);
        stats.network++;
        j.res(await j.task());
      } catch (e) {
        stats.errors++;
        if (e && (e.status === 429 || e.status === 418)) {
          var ra = e.retryAfter > 0 ? e.retryAfter * 1000 : (e.status === 418 ? 120000 : 15000);
          cool[j.ex] = Math.max(cool[j.ex] || 0, now() + ra);
        }
        j.rej(e);
      }
    }

    // ---- public: klines ----
    function get(ex, sym, tf, limit) {
      limit = limit || 500; var key = ex + '|' + sym + '|' + tf, e = cache.get(key);
      if (e && e.limit >= limit && fresh(e, tf)) {
        if (limit < e.rows.length) { stats.sliced++; return Promise.resolve(e.rows.slice(-limit)); }
        stats.hits++; return Promise.resolve(e.rows.slice());
      }
      var f = inflight.get(key);
      if (f && f.limit >= limit) { stats.deduped++; return f.promise.then(function (rows) { return rows.length > limit ? rows.slice(-limit) : rows.slice(); }); }
      stats.misses++;
      var b = budgets[ex], cost = b ? b.cost(limit) : 1;
      var p = limited(ex, cost, function () { return fetchRows(ex, sym, tf, limit); }).then(function (rows) {
        var cur = cache.get(key);
        if (!cur || limit >= cur.limit || !fresh(cur, tf)) cache.set(key, { rows: rows, limit: limit, t: now() });
        return rows;
      });
      var rec = { limit: limit, promise: p };
      inflight.set(key, rec);
      var done = function () { if (inflight.get(key) === rec) inflight.delete(key); };
      p.then(done, done);
      return p.then(function (rows) { return rows.slice(); });
    }
    function invalidate(ex, sym) {
      if (!ex) { cache.clear(); return; }
      cache.forEach(function (v, k) { if (k.indexOf(ex + '|' + (sym ? sym + '|' : '')) === 0) cache.delete(k); });
    }
    return {
      get: get, limited: limited, invalidate: invalidate,
      stats: function () { return Object.assign({}, stats, { cached: cache.size, inflight: inflight.size, queued: queue.length, active: active }); },
      budgetUsed: used, _cool: cool
    };
  }

  // Standard fetch implementation (Binance USD-M / Bybit v5 linear). Normalised row: [t,o,h,l,c,v], oldest first.
  var BYBIT_TF = { '1m': '1', '5m': '5', '15m': '15', '30m': '30', '1h': '60', '4h': '240', '1d': 'D' };
  function httpError(r, what) { var e = new Error(what + ' HTTP ' + r.status); e.status = r.status; var ra = r.headers && r.headers.get && r.headers.get('retry-after'); if (ra) e.retryAfter = +ra; return e; }
  function makeFetchRows(fetchFn) {
    fetchFn = fetchFn || function () { return root.fetch.apply(root, arguments); };
    return async function (ex, sym, tf, limit) {
      if (ex === 'bybit') {
        var iv = BYBIT_TF[tf]; if (!iv) throw new Error('interval');
        var r = await fetchFn('https://api.bybit.com/v5/market/kline?category=linear&symbol=' + encodeURIComponent(sym) + '&interval=' + iv + '&limit=' + limit);
        if (!r.ok) throw httpError(r, 'klines');
        var j = await r.json(); if (j.retCode !== 0 || !j.result || !Array.isArray(j.result.list) || !j.result.list.length) throw new Error('klines');
        return j.result.list.slice().reverse().map(function (c) { return [+c[0], c[1], c[2], c[3], c[4], c[5]]; });
      }
      var r2 = await fetchFn('https://fapi.binance.com/fapi/v1/klines?symbol=' + encodeURIComponent(sym) + '&interval=' + tf + '&limit=' + limit);
      if (!r2.ok) throw httpError(r2, 'klines');
      return r2.json();
    };
  }
  root.CTBMD = { createKlineClient: createKlineClient, makeFetchRows: makeFetchRows, binanceCost: binanceCost, TF_MS: TF_MS };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.CTBMD;
})(typeof self !== 'undefined' ? self : this);
