/* CTB UI glue for the ATB "SMC Sequence Scanner".
 * The ATB engine (config/binance/bybit/marketAdapter/analysis/scanner) is untouched; this file replaces ATB's app.js:
 *  - DOM ids are prefixed "atb-" and live inside CTB's Signal Center,
 *  - VALID SETUPs go to the CTB Alert Center (toast + sound + browser notification + alert history + dashboard) via CTBBridge.alert,
 *  - scanning starts only when the user asks (Scan Now / Auto). Auto and Satellite default to OFF and are remembered,
 *  - "Send to Trade Panel" only FILLS the ticket (CTBBridge.loadTicket, validated against a fresh exchange price). This file never sends an order;
 *    the user must press Place Order in the Trade Panel (server-side risk checks and the LIVE confirmation still apply).
 */
(() => {
  const SAT_POLL_MS = 30_000;
  const ALERT_MEMORY_MS = 24 * 60 * 60 * 1000;
  const K = CONFIG.storageKeys;
  const $a = (id) => document.getElementById('atb-' + id);
  if (!$a('scanBtn')) return;                                   // section not present (e.g. older index.html)

  const readJson = (k, d) => { try { const r = localStorage.getItem(k); return r === null ? d : JSON.parse(r); } catch (_) { return d; } };
  const writeJson = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) { /* quota / private mode */ } };
  const readFlag = (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : v === 'true'; } catch (_) { return d; } };
  const writeFlag = (k, v) => { try { localStorage.setItem(k, String(v)); } catch (_) { /* ignore */ } };
  const escapeHtml = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const cssToken = (v) => String(v).replace(/[^A-Za-z0-9_-]+/g, '-');   // "VALID SETUP" -> "VALID-SETUP" (also strips anything unsafe)

  const storedMode = localStorage.getItem(K.mode);
  const validModes = ['BOTH', 'BINANCE', 'BYBIT'];
  const alertedRaw = readJson(K.alerted, {});
  const alerted = {}; const nowTs = Date.now();
  Object.keys(alertedRaw && typeof alertedRaw === 'object' ? alertedRaw : {}).forEach((id) => { if (nowTs - Number(alertedRaw[id]) < ALERT_MEMORY_MS) alerted[id] = Number(alertedRaw[id]); });
  const logsRaw = readJson(K.logs, []);

  const state = {
    signals: [], logs: Array.isArray(logsRaw) ? logsRaw : [],
    mode: validModes.includes(storedMode) ? storedMode : CONFIG.exchanges.defaultMode,
    satelliteEnabled: readFlag(K.satellite, false),        // CTB default: OFF (ATB default was ON)
    autoEnabled: readFlag(K.auto, false),                  // CTB default: OFF (ATB default was ON)
    alerted, lastWarnings: new Set(), scanTimer: null, satTimer: null, countdownTimer: null, nextScanAt: null, isScanning: false, rescanQueued: false
  };
  const el = {};
  ['exchangeMode', 'stateFilter', 'scanBtn', 'autoBtn', 'satBtn', 'clearLogBtn', 'satellitePanel', 'satBeacon', 'satStatus', 'satTarget', 'satCountdown', 'satMovers', 'statScanned', 'statWatchlist', 'statValid', 'statTime', 'statusText', 'signalsList', 'logList'].forEach((id) => { el[id] = $a(id); });

  function addLog(message) {
    state.logs = [`[${new Date().toLocaleTimeString()}] ${message}`, ...state.logs].slice(0, 120);
    writeJson(K.logs, state.logs); renderLogs();
  }
  function renderLogs() {
    el.logList.innerHTML = state.logs.length ? state.logs.map((i) => `<li>${escapeHtml(i)}</li>`).join('') : '<li>No logs yet.</li>';
  }
  function fmtPrice(val) {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return '—';
    const n = Number(val), abs = Math.abs(n);
    if (abs >= 1000) return n.toFixed(2);
    if (abs >= 1) return n.toFixed(4);
    if (abs === 0) return '0';
    return n.toFixed(Math.min(10, -Math.floor(Math.log10(abs)) - 1 + 4));
  }
  const formatPct = (v) => (v === null || v === undefined || Number.isNaN(Number(v)) ? '0.00%' : `${Number(v) >= 0 ? '+' : ''}${Number(v).toFixed(2)}%`);

  // ---------- auto-scan scheduler (independent from Satellite) ----------
  function updateCountdownDisplay() {
    if (!el.satCountdown) return;
    if (!state.autoEnabled) { el.satCountdown.textContent = 'AUTO OFF'; return; }
    if (state.isScanning) { el.satCountdown.textContent = 'scanning…'; return; }
    el.satCountdown.textContent = state.nextScanAt ? `${Math.max(0, Math.ceil((state.nextScanAt - Date.now()) / 1000))}s` : '—';
  }
  function clearScanTimer() { if (state.scanTimer) clearTimeout(state.scanTimer); state.scanTimer = null; state.nextScanAt = null; }
  function scheduleNextScan() {
    clearScanTimer();
    if (!state.autoEnabled) { updateCountdownDisplay(); return; }
    const interval = CONFIG.scanner.autoScanIntervalMs;
    state.nextScanAt = Date.now() + interval; state.scanTimer = setTimeout(executeScan, interval); updateCountdownDisplay();
  }
  function syncAutoButton() { el.autoBtn.textContent = state.autoEnabled ? 'Auto: ON' : 'Auto: OFF'; el.autoBtn.classList.toggle('active', state.autoEnabled); }
  function toggleAutoScan() {
    state.autoEnabled = !state.autoEnabled; writeFlag(K.auto, state.autoEnabled); syncAutoButton();
    if (state.autoEnabled) { addLog(`Auto scan enabled (${CONFIG.scanner.autoScanIntervalMs / 1000}s). Runs only while CTB is open.`); executeScan(); }
    else { clearScanTimer(); updateCountdownDisplay(); addLog('Auto scan stopped.'); }
  }

  // ---------- satellite (telemetry only: top movers of the liquid alt universe) ----------
  async function pollSatelliteTelemetry() {
    if (!state.satelliteEnabled) return;
    try {
      const exchanges = MarketAdapter.getActiveExchanges(state.mode);
      const all = (await Promise.all(exchanges.map((ex) => MarketAdapter.fetchTickersByExchange(ex)))).flat();
      const universe = SignalScanner.buildUniverse(all, CONFIG);
      const top = universe.slice().sort((a, b) => Math.abs(b.priceChangePct24h) - Math.abs(a.priceChangePct24h)).slice(0, 3);
      el.satMovers.textContent = top.length ? top.map((m) => `${m.symbol} (${formatPct(m.priceChangePct24h)})`).join(' • ') : 'No active movers';
      if (!state.isScanning) el.satTarget.textContent = `${exchanges.join(' + ')} (${universe.length} liquid ${CONFIG.scanner.altOnly ? 'alts' : 'pairs'})`;
    } catch (_) { el.satMovers.textContent = 'Telemetry reconnecting...'; }
  }
  function startSatelliteLoop() {
    if (state.satTimer) clearInterval(state.satTimer); state.satTimer = null;
    if (!state.satelliteEnabled) {
      el.satellitePanel.classList.add('standby'); el.satBeacon.classList.add('paused'); el.satStatus.textContent = 'STANDBY'; el.satStatus.className = 'sat-badge standby'; el.satTarget.textContent = 'Offline'; return;
    }
    el.satellitePanel.classList.remove('standby'); el.satBeacon.classList.remove('paused'); el.satStatus.textContent = 'ORBITAL LIVE'; el.satStatus.className = 'sat-badge live';
    pollSatelliteTelemetry(); state.satTimer = setInterval(pollSatelliteTelemetry, SAT_POLL_MS);
  }
  function toggleSatellite() {
    state.satelliteEnabled = !state.satelliteEnabled; writeFlag(K.satellite, state.satelliteEnabled);
    el.satBtn.textContent = state.satelliteEnabled ? 'Satellite: ON' : 'Satellite: OFF'; el.satBtn.classList.toggle('active', state.satelliteEnabled);
    addLog(state.satelliteEnabled ? 'Satellite telemetry enabled.' : 'Satellite telemetry paused.'); startSatelliteLoop();
  }

  // ---------- rendering (all dynamic text is escaped) ----------
  function renderSignals() {
    const filter = el.stateFilter.value;
    const list = filter === 'ALL' ? state.signals : state.signals.filter((s) => s.state === filter);
    el.statValid.textContent = String(state.signals.filter((s) => s.state === 'VALID SETUP').length);
    if (!list.length) { el.signalsList.innerHTML = '<p class="status-text">No setups match the selected filter.</p>'; return; }
    el.signalsList.innerHTML = list.map((s) => `
      <article class="signal-card">
        <div class="card-top">
          <div class="badges">
            <span class="badge ex-${cssToken(s.exchange)}">${escapeHtml(s.exchange)}</span>
            <strong>${escapeHtml(s.symbol)}</strong>
            <span class="side-${cssToken(s.side)}">${escapeHtml(s.side)}</span>
          </div>
          <span class="badge state-${cssToken(s.state)}">${escapeHtml(s.state)}</span>
        </div>
        <div class="levels">
          <div>Entry: <strong>${fmtPrice(s.entry)}</strong></div><div>R:R: <strong>${escapeHtml(s.rr ?? '—')}</strong></div>
          <div>SL: <strong>${fmtPrice(s.sl)}</strong></div><div>TP: <strong>${fmtPrice(s.tp)}</strong></div>
        </div>
        <div class="reason">${escapeHtml(s.reason)}</div>
        ${s.state === 'VALID SETUP' ? `<div class="card-actions"><button class="btn-primary atb-send" data-atb-send="${escapeHtml(s.id || '')}">⚡ Send to Trade Panel</button><span class="atb-send-hint">fills the ticket only: you press Place Order</span></div>` : ''}
      </article>`).join('');
  }

  // ---------- alerts -> CTB Alert Center ----------
  function handleNewValidSetups(validSetups) {
    const cutoff = Date.now() - ALERT_MEMORY_MS;
    Object.keys(state.alerted).forEach((k) => { if (state.alerted[k] < cutoff) delete state.alerted[k]; });
    let hasNew = false;
    validSetups.forEach((v) => {
      const key = v.id || `${v.exchange}_${v.symbol}_${v.side}_${v.entry}`;
      if (state.alerted[key]) return;                          // one alert per setup id (remembered 24h, survives reload)
      state.alerted[key] = Date.now(); hasNew = true;
      const msg = `SMC Sequence [${v.exchange}] ${v.symbol} ${v.side} VALID SETUP | Entry ${fmtPrice(v.entry)} | SL ${fmtPrice(v.sl)} | TP ${fmtPrice(v.tp)} | RR ${v.rr}`;
      addLog(msg.replace('SMC Sequence ', ''));
      const B = window.CTBBridge;
      if (B && B.alert) B.alert(msg);                          // toast + sound + browser notification + alert history + dashboard
      if (B && B.telegram && $a('tg') && $a('tg').checked) {     // Supabase function "alerts" -> action atb_notify -> the user's verified Telegram chat
        Promise.resolve(B.telegram(msg, v))
          .then((r) => addLog(`Telegram ${r && r.skipped ? 'already sent' : 'sent'}: ${v.symbol} ${v.side}`))
          .catch((err) => addLog(`Telegram failed: ${err && err.message ? err.message : err}`));
      }
    });
    if (hasNew) writeJson(K.alerted, state.alerted);
  }

  async function executeScan() {
    if (state.isScanning) { state.rescanQueued = true; return; }
    clearScanTimer(); state.isScanning = true; updateCountdownDisplay();
    el.scanBtn.disabled = true; el.scanBtn.classList.add('scanning'); el.scanBtn.textContent = 'Scanning...';
    el.statusText.classList.add('scanning'); el.statusText.textContent = `Scanning (${state.mode})...`;
    const signalsPanel = el.signalsList.closest('.panel'); if (signalsPanel) signalsPanel.classList.add('scanning-active');
    try {
      const result = await SignalScanner.runScan(state.mode, CONFIG, (exId, sym) => {
        el.statusText.textContent = `Checking [${exId}] ${sym}...`;
        if (state.satelliteEnabled) el.satTarget.textContent = `[${exId}] ${sym}`;
      });
      state.signals = result.signals;
      el.statScanned.textContent = String(result.totalTickers); el.statWatchlist.textContent = String(result.watchlistCount); el.statTime.textContent = new Date().toLocaleTimeString();
      let status = `Scan complete (${result.signals.length} items`;
      if (result.atrFiltered) status += `, ${result.atrFiltered} low/high-ATR skipped`;
      if (result.errors) status += `, ${result.errors} errors`;
      el.statusText.textContent = `${status})`;
      const current = new Set(result.warnings);
      result.warnings.forEach((w) => { if (!state.lastWarnings.has(w)) addLog(`WARN: ${w}`); });
      state.lastWarnings = current;
      handleNewValidSetups(result.signals.filter((s) => s.state === 'VALID SETUP'));
      renderSignals();
    } catch (err) {
      el.statusText.textContent = 'Scan error'; addLog(`ERROR: ${err.message}`);
    } finally {
      state.isScanning = false; el.scanBtn.disabled = false; el.scanBtn.classList.remove('scanning'); el.scanBtn.textContent = 'Scan Now';
      el.statusText.classList.remove('scanning'); if (signalsPanel) signalsPanel.classList.remove('scanning-active');
      if (state.rescanQueued) { state.rescanQueued = false; executeScan(); } else scheduleNextScan();
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (state.satelliteEnabled) pollSatelliteTelemetry();
    if (state.autoEnabled && !state.isScanning && state.nextScanAt && Date.now() > state.nextScanAt + 2000) executeScan();
    updateCountdownDisplay();
  });

  // ---------- init (no automatic scan on page load) ----------
  el.exchangeMode.value = state.mode; syncAutoButton();
  el.satBtn.textContent = state.satelliteEnabled ? 'Satellite: ON' : 'Satellite: OFF'; el.satBtn.classList.toggle('active', state.satelliteEnabled);
  el.exchangeMode.addEventListener('change', () => { state.mode = el.exchangeMode.value; try { localStorage.setItem(K.mode, state.mode); } catch (_) { /* ignore */ } addLog(`Exchange mode set to ${state.mode}`); if (state.satelliteEnabled) pollSatelliteTelemetry(); executeScan(); });
  el.stateFilter.addEventListener('change', renderSignals);
  el.signalsList.addEventListener('click', async (e) => {
    const btn = e.target.closest && e.target.closest('[data-atb-send]'); if (!btn) return;
    const B = window.CTBBridge; const setup = state.signals.find((x) => (x.id || '') === btn.dataset.atbSend);
    if (!B || !B.loadTicket || !setup) { addLog('Send to Trade Panel: setup not available any more. Scan again.'); return; }
    btn.disabled = true;
    try {
      const r = await B.loadTicket({ ...setup });                    // a copy: the trade code can never change scanner state
      addLog(`${r.ok ? 'Trade Panel' : 'Not sent'}: ${setup.exchange} ${setup.symbol} ${setup.side}. ${r.message}`);
      if (B.toast) B.toast(r.message);
    } catch (err) { addLog(`Send to Trade Panel failed: ${err.message}`); }
    finally { btn.disabled = false; }
  });
  if ($a('tg')) {                                                // remember the Telegram checkbox
    $a('tg').checked = readFlag('smc_engine_tg_v1', false);
    $a('tg').addEventListener('change', () => writeFlag('smc_engine_tg_v1', $a('tg').checked));
  }
  el.scanBtn.addEventListener('click', executeScan);
  el.autoBtn.addEventListener('click', toggleAutoScan);
  el.satBtn.addEventListener('click', toggleSatellite);
  el.clearLogBtn.addEventListener('click', () => { state.logs = []; try { localStorage.removeItem(K.logs); } catch (_) { /* ignore */ } renderLogs(); });
  state.countdownTimer = setInterval(updateCountdownDisplay, 1000);
  renderLogs(); renderSignals(); startSatelliteLoop(); updateCountdownDisplay();
  if (state.autoEnabled) executeScan();                         // user had Auto on: resume it

  window.CTBAtb = { state, executeScan, renderSignals };       // exposed for tests / future Telegram hook
})();
