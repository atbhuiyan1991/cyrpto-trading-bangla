/* CTB replacement for ATB's http.js (same interface: Http.getJson / HttpError / NetworkError).
 * Differences from the original, on purpose:
 *  - NO third-party CORS proxy. Market data must come straight from the exchange (a proxy could alter candles/prices and it is blocked by CTB's CSP).
 *  - Every request goes through CTB's shared limiter (CTBBridge.limited): rolling request-weight budget per exchange,
 *    429/418 cooldown honouring Retry-After. ATB scans therefore cannot starve or ban CTB's own market requests.
 *  - Same timeout + retry/backoff behaviour for timeouts, 429 and 5xx.
 */
const Http = (() => {
  class HttpError extends Error {
    constructor(status) { super(`HTTP ${status}`); this.name = 'HttpError'; this.status = status; }
  }
  class NetworkError extends Error {
    constructor(cause) { super(cause && cause.name === 'AbortError' ? 'Request timeout' : 'Network error'); this.name = 'NetworkError'; this.cause = cause; }
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const exchangeOf = (url) => (String(url).includes('bybit.com') ? 'bybit' : 'binance');
  // Binance USD-M request weights (documented): klines by limit, all-symbol 24h ticker 40, all-symbol bookTicker 5.
  function costOf(url) {
    const u = String(url);
    if (u.includes('bybit.com')) return 1;
    if (u.includes('/ticker/24hr')) return u.includes('symbol=') ? 1 : 40;
    if (u.includes('/ticker/bookTicker')) return u.includes('symbol=') ? 1 : 5;
    const m = u.match(/[?&]limit=(\d+)/); const n = m ? +m[1] : 500;
    return n < 100 ? 1 : n < 500 ? 2 : n <= 1000 ? 5 : 10;
  }

  async function attempt(url, timeoutMs) {
    const run = async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      let res;
      try {
        res = await fetch(url, { signal: ctrl.signal });
      } catch (e) {
        throw new NetworkError(e);
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok) {
        const err = new HttpError(res.status);
        const ra = res.headers && res.headers.get && res.headers.get('retry-after');
        if (ra) err.retryAfter = +ra;                       // the shared limiter honours this
        throw err;
      }
      try { return await res.json(); } catch (e) { throw new NetworkError(e); }
    };
    const bridge = (typeof window !== 'undefined' && window.CTBBridge) || (typeof globalThis !== 'undefined' && globalThis.CTBBridge);
    return bridge && bridge.limited ? bridge.limited(exchangeOf(url), costOf(url), run) : run();
  }

  const retryable = (e) => e instanceof NetworkError || e.status === 429 || e.status >= 500;

  async function getJson(url) {
    const cfg = CONFIG.network;
    let lastErr = null;
    for (let i = 0; i <= cfg.retries; i++) {
      try {
        return await attempt(url, cfg.timeoutMs);
      } catch (e) {
        lastErr = e instanceof HttpError || e instanceof NetworkError ? e : new NetworkError(e);
      }
      if (!retryable(lastErr)) break;
      if (i < cfg.retries) await sleep(cfg.retryBaseMs * 2 ** i);
    }
    throw lastErr;
  }

  return { getJson, HttpError, NetworkError, _costOf: costOf };
})();
