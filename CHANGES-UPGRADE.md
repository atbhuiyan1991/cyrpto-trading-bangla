# CTB upgrade notes

## Modified files
- index.html — desktop trade layout CSS, Positions toggle + overlay container, script tags
- app.js — language hooks (applyLanguage), TradingView locale, overlay wiring, journal stores sl/tp/lev/qty of orders placed in-app
- sw.js — cache ctb-v9, new files + supabase.js added to the offline shell
## New files
- i18n.js — central bn/en system: CTBI18n.t('key'), CTBI18n.tr(text), setLang(); saved in localStorage (ctb-lang + settings.language)
- position-overlay.js — visual-only position chart (Entry / SL / TP lines, qty, leverage, mark, unrealized PnL)
- lightweight-charts.standalone.production.js (+ LIGHTWEIGHT-CHARTS-LICENSE.txt) — free Apache-2.0 library, vendored
## Unchanged (byte-identical): analysis.js, backtest.js, strategies.js, analysis worker.js, supabase.js, manifest.webmanifest

## Deploy to GitHub Pages
1. Replace the repo contents with this folder (keep all new files), commit, push to the Pages branch.
2. Open the site once online, then reload once: the service worker (ctb-v9) replaces the old cache.
3. Installed PWA users get the update on next launch (network-first code files).

## Known limitations
- Overlay is a separate synced chart (📍 Positions button): the TradingView embed cannot be drawn on.
- SL/TP/leverage come from the exchange response if the `trade` function returns them; otherwise from the in-app journal entry of that order. Positions opened elsewhere show Entry only. Hedge-mode position ids are read if present (positionIdx/positionSide) but were not verifiable without the backend.
- Language: phrase-level translator over the existing text (517 phrases). Some dynamic sentences are assembled from fragments and may read slightly awkwardly. English-only labels stay English in Bangla mode.
- Not tested against real Binance/Bybit/Supabase: all exchange and auth calls were mocked.

---
# Layout redesign (workspace)
Modified: index.html (layout CSS block + #tr-pos-dock container), app.js (setupPosDock: moves the existing positions table), sw.js (cache ctb-v10). Nothing else touched.
- >=1180px: grid 65% chart / 35% ticket (ticket min 360px), aligned at top. Chart height = clamp(380px, 100vh-250px, 720px) (short screens: 340px min); no longer stretched to the ticket.
- Ticket keeps natural height; if taller than the screen it is sticky and scrolls inside itself (single scrollbar).
- Existing positions table (same element/ids/handlers) shows under the chart on wide screens, returns into the ticket when narrower.
- <1180px: stacked; chart clamp(340px,58vh,560px); mobile (<=700px) unchanged at 320px.
- Tip for 1366px screens: the left menu's collapse (rail) mode gives the chart more room.
