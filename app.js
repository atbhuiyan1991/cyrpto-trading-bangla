(() => {
'use strict';
const $ = id => document.getElementById(id);
const fmtPrice = n => Number.isFinite(n) ? n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:n>=1000?2:6}) : '—';
const fmtMoney = n => Number.isFinite(n) ? (n<0?'-':'')+'$'+Math.abs(n).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}) : '—';
const fmtPct = n => Number.isFinite(n) ? `${n>=0?'+':''}${n.toFixed(2)}%` : '—';
const safe = s => String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const load = (k,d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch(e){ return d; } };
const defaultPairs = ['BTCUSDT','ETHUSDT','SOLUSDT','BNBUSDT','XRPUSDT'];
const tickers = new Map();
let selectedSymbol='BTCUSDT', selectedInterval='15m', scannerMode='gainers', marketRows=[];
let alerts = load('ctb-alerts',[]), journal = load('ctb-journal',[]), alertLog = load('ctb-alertlog',[]);
let watchlist = load('ctb-watchlist',null); if(!Array.isArray(watchlist)||!watchlist.length) watchlist=[...defaultPairs];
let settings = {balance:0,symbol:'BTCUSDT',language:'bn',refresh:30000,theme:'dark',apAutoAlert:true,...load('ctb-settings',{})};
let mtfGen=0, smcGen=0, tvKey="", lastSMC=null, lastMTF=null, lastFund=null, wsSet=new Set(), aiTimer=null, ws=null, reconnectTimer=null, refreshTimer=null, renderQueued=false;

// ---- analytics from analysis.js ----
const CTB = window.CTB || {};
const emaF = CTB.ema || (function(v,p){ if(v.length<p) return NaN; const k=2/(p+1); let e=v.slice(0,p).reduce(function(a,b){return a+b;},0)/p; for(let i=p;i<v.length;i++) e=(v[i]-e)*k+e; return e; });
const rsiF = CTB.rsi || (function(c,p){ p=p||14; if(c.length<p+1) return 50; let g=0,l=0; for(let i=1;i<=p;i++){const d=c[i]-c[i-1]; if(d>=0) g+=d; else l-=d;} let ag=g/p,al=l/p; for(let i=p+1;i<c.length;i++){const d=c[i]-c[i-1]; ag=(ag*(p-1)+Math.max(d,0))/p; al=(al*(p-1)+Math.max(-d,0))/p;} return al===0?100:100-100/(1+ag/al); });
const smcF = CTB.smcAnalyze || null;
const fibPxF = CTB.fibPx || (function(f,r){ return f.bull?f.hi-f.d*r:f.lo+f.d*r; });
const fibExtF = CTB.fibExt || (function(f,r){ return f.bull?f.lo+f.d*r:f.hi-f.d*r; });
const fibStateF = CTB.fibState || null;
const kzNowF = CTB.kzNow || (function(){ const n=new Date(),m=((n.getUTCHours()+4)%24)*60+n.getUTCMinutes(); return {london:m>=660&&m<900, ny:m>=960&&m<1200}; });
const computeSignalF = CTB.computeSignal || null;
const journalStatsF = CTB.journalStats || null;

if (!CTB.computeSignal) console.error('❌ analysis.js লোড হয়নি — Autopilot / Signal Engine / Backtest disabled');

const setStatus=(id,t,ok=true)=>{const e=$(id); if(e){e.textContent=t; e.className=ok?'good-status':'bad-status';}};
const persist=()=>{ try{ localStorage.setItem('ctb-journal',JSON.stringify(journal)); localStorage.setItem('ctb-watchlist',JSON.stringify(watchlist)); localStorage.setItem('ctb-alerts',JSON.stringify(alerts)); localStorage.setItem('ctb-settings',JSON.stringify(settings)); }catch(e){} scheduleCloudSave(); };
function applyLanguage(l){
  l=(l==='en')?'en':'bn'; settings.language=l; persist();
  if(window.CTBI18n) CTBI18n.setLang(l); else document.documentElement.lang=l;
  loadTradingView(); if(window.CTBPos) CTBPos.rerender();
}
const tvInterval = i => ({'5m':'5','15m':'15','1h':'60','4h':'240','1d':'D'}[i]||'15');
const normSymbol = s => { s=String(s).toUpperCase().replace(/[^A-Z0-9]/g,''); return s.endsWith('USDT')?s:s+'USDT'; };
const download = (name,text,type) => { const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob([text],{type})); a.download=name; a.click(); setTimeout(()=>URL.revokeObjectURL(a.href),1000); };
const csvCell=v=>{ let s=String(v==null?'':v); if(/^[=+\-@\t\r]/.test(s)&&Number.isNaN(Number(s))) s="'"+s; return /[",\n\r]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s; };
const EXCH={binance:{name:'Binance',tv:'BINANCE'},bybit:{name:'Bybit',tv:'BYBIT'}};
let EX='binance';
const BYBIT_TF={'1m':'1','5m':'5','15m':'15','1h':'60','4h':'240','1d':'D'};
// Shared market-data client (marketdata.js): cache + in-flight de-duplication + concurrency/weight budget + 429/418 cooldown.
const mdClient = window.CTBMD ? CTBMD.createKlineClient({ fetchRows: CTBMD.makeFetchRows((...a)=>fetch(...a)) }) : null;
const klinesDirect = async (sym,tf,limit,ex=EX) => {
  if(ex==='bybit'){
    const iv=BYBIT_TF[tf]; if(!iv) throw new Error('interval');
    const r=await fetch(`https://api.bybit.com/v5/market/kline?category=linear&symbol=${encodeURIComponent(sym)}&interval=${iv}&limit=${limit}`); if(!r.ok) throw new Error('klines');
    const j=await r.json(); if(j.retCode!==0||!j.result||!Array.isArray(j.result.list)||!j.result.list.length) throw new Error('klines');
    return j.result.list.slice().reverse().map(c=>[+c[0],c[1],c[2],c[3],c[4],c[5]]);
  }
  const r=await fetch(`https://fapi.binance.com/fapi/v1/klines?symbol=${encodeURIComponent(sym)}&interval=${tf}&limit=${limit}`); if(!r.ok) throw new Error('klines'); return r.json();
};
const klines = (sym,tf,limit,ex=EX) => mdClient ? mdClient.get(ex,sym,tf,limit) : klinesDirect(sym,tf,limit,ex);
// Paged history requests go through the same limiter (rate budget + 429 cooldown) but are not cached.
async function limitedFetch(ex,n,url){
  const run=async()=>{ const r=await fetch(url); if(!r.ok){ const e=new Error('klines HTTP '+r.status); e.status=r.status; const ra=r.headers&&r.headers.get('retry-after'); if(ra) e.retryAfter=+ra; throw e; } return r; };
  return mdClient ? mdClient.limited(ex, ex==='bybit'?1:CTBMD.binanceCost(n), run) : run();
}

// Long history: pages backwards (Binance 1500 / Bybit 1000 bars per request). Returns oldest-first, same row shape as klines().
async function klinesPaged(sym,tf,total,ex=EX,shift=0){   // shift>0: end the history `shift` bars ago (independent hold-out period)
  const per=ex==='bybit'?1000:1500; if(total<=per&&!(shift>0)) return klines(sym,tf,total,ex);
  const TFMS={'1m':6e4,'5m':3e5,'15m':9e5,'1h':36e5,'4h':144e5,'1d':864e5};
  let all=[], end=shift>0?Date.now()-shift*(TFMS[tf]||9e5):0;
  while(all.length<total){
    const n=Math.min(per,total-all.length); let chunk;
    if(ex==='bybit'){
      const iv=BYBIT_TF[tf]; if(!iv) throw new Error('interval');
      const r=await limitedFetch(ex,n,`https://api.bybit.com/v5/market/kline?category=linear&symbol=${encodeURIComponent(sym)}&interval=${iv}&limit=${n}${end?'&end='+end:''}`);
      const j=await r.json(); if(j.retCode!==0||!j.result||!Array.isArray(j.result.list)) throw new Error('klines');
      chunk=j.result.list.slice().reverse().map(c=>[+c[0],c[1],c[2],c[3],c[4],c[5]]);
    } else {
      const r=await limitedFetch(ex,n,`https://fapi.binance.com/fapi/v1/klines?symbol=${encodeURIComponent(sym)}&interval=${tf}&limit=${n}${end?'&endTime='+end:''}`);
      chunk=await r.json();
    }
    if(!chunk.length) break;
    all=chunk.concat(all); end=+chunk[0][0]-1;
    if(chunk.length<n) break;
    await new Promise(res=>setTimeout(res,120));
  }
  return all;
}

/* ---------- Global data ---------- */
async function fetchGlobal(){
  try{
    const r=await fetch('https://api.coingecko.com/api/v3/global'); if(!r.ok) throw 0;
    const d=(await r.json()).data;
    $('global-mcap').textContent='$'+(d.total_market_cap.usd/1e12).toFixed(2)+' T';
    const c=d.market_cap_change_percentage_24h_usd, el=$('global-mcap-change'); el.textContent=fmtPct(c); el.className='small '+(c>=0?'green':'red');
    $('global-volume').textContent='$'+(d.total_volume.usd/1e9).toFixed(1)+' B';
    $('global-btc-dom').textContent=d.market_cap_percentage.btc.toFixed(1)+'%';
    $('global-coins').textContent=d.active_cryptocurrencies.toLocaleString();
  }catch(e){ ['global-mcap','global-volume','global-btc-dom','global-coins'].forEach(i=>{const el=$(i); if(el) el.textContent='—';}); }
}

/* ---------- Indicators ---------- */

// ---- Backtest real-context loader (Phase 3): actual HTF candles, LTF candles and settled funding for the SAME period as `raw` ----
const btCtxCache=new Map();
async function fundingHistory(sym,startT,endT){
  if(EX!=='binance') return null;                                   // Bybit: no equivalent settled-rate series wired; stays neutral (documented)
  const out=[]; let from=startT;
  for(let guard=0;guard<30;guard++){
    const r=await limitedFetch('binance',0,`https://fapi.binance.com/fapi/v1/fundingRate?symbol=${encodeURIComponent(sym)}&startTime=${from}&endTime=${endT}&limit=1000`);
    const j=await r.json(); if(!Array.isArray(j)||!j.length) break;
    j.forEach(x=>out.push({t:+x.fundingTime,ratePct:+x.fundingRate*100}));
    if(j.length<1000) break; from=+j[j.length-1].fundingTime+1;
  }
  return out.filter(x=>Number.isFinite(x.t)&&Number.isFinite(x.ratePct)).sort((a,b)=>a.t-b.t);
}
async function btContext(sym,tf,raw,notes){
  const TFMIN={'1m':1,'5m':5,'15m':15,'1h':60,'4h':240,'1d':1440}, base=TFMIN[tf]||15, ms=m=>m*60000;
  const t0=raw[0][0], tEnd=raw[raw.length-1][0]+ms(base), key=[EX,sym,tf,t0,tEnd,!!settings.ltfConfirm].join('|');
  if(btCtxCache.has(key)) return btCtxCache.get(key);
  const ctx={htf:{},ltf:null,funding:null};
  const fetchRange=async(k,extraBars)=>{                           // candles of timeframe k covering [t0 - warm-up, tEnd]
    const kms=ms(TFMIN[k]), need=Math.ceil((tEnd-t0)/kms)+extraBars, shiftBars=Math.max(0,Math.floor((Date.now()-tEnd)/kms));
    if(need>30000) throw new Error('too many '+k+' bars');
    return klinesPaged(sym,k,need,EX,shiftBars>0?shiftBars:0);
  };
  for(const k of ['1h','4h']){                                      // only timeframes LARGER than the base use real candles; the rest stay approximated
    if(TFMIN[k]<=base) continue;
    try{ ctx.htf[k]=await fetchRange(k,110); }catch(e){ notes.push(k+' real candles unavailable → approximation'); }
  }
  const ltfTf=(CTB.LTF_MAP||{})[tf];
  if(settings.ltfConfirm&&ltfTf){
    try{ ctx.ltf={tf:ltfTf,rows:await fetchRange(ltfTf,260)}; }catch(e){ notes.push('LTF '+ltfTf+' history unavailable → LTF gate off in backtest'); }
  }
  try{ const f=await fundingHistory(sym,t0-8*3600000*3,tEnd); if(f&&f.length) ctx.funding=f; else if(EX==='binance') notes.push('no funding history returned → neutral'); }catch(e){ notes.push('funding history unavailable → neutral'); }
  btCtxCache.set(key,ctx); if(btCtxCache.size>12) btCtxCache.delete(btCtxCache.keys().next().value);
  return ctx;
}
function calcEMA(values,period){ return emaF(values,period); }
function calcRSI(c,p){ return rsiF(c,p||14); }
async function updateEMA(){
  const periods=[9,21,50,200], sym=selectedSymbol, tf=selectedInterval;
  $('ema-symbol').textContent=sym.replace('USDT','/USDT'); $('ema-timeframe').textContent=' · '+tf;
  try{
    const candles=await klines(sym,tf,300);
    if(sym!==selectedSymbol||tf!==selectedInterval) return;
    const closes=candles.map(c=>+c[4]), v={};
    periods.forEach(p=>{v[p]=calcEMA(closes,p); $('ema-'+p).textContent=fmtPrice(v[p]);});
    const price=closes[closes.length-1];
    const bull=price>v[9]&&v[9]>v[21]&&v[21]>v[50], bear=price<v[9]&&v[9]<v[21]&&v[21]<v[50];
    const t=$('ema-trend'); t.textContent=bull?'Bullish Alignment':bear?'Bearish Alignment':'Mixed / Range'; t.className=bull?'green':bear?'red':'muted';
  }catch(e){ periods.forEach(p=>$('ema-'+p).textContent='ডেটা নেই'); $('ema-trend').textContent='লোড করা যায়নি'; }
}

/* ---------- Chart ---------- */
let tvLoading=false, tvMode='iframe';
try{ const m=localStorage.getItem('ctb-tvmode'); if(m==='script'||m==='iframe') tvMode=m; }catch(e){}
function tvIframeUrl(){
  const light=settings.theme==='light';
  const q=new URLSearchParams({frameElementId:'tradingview_chart',symbol:EXCH[EX].tv+':'+selectedSymbol+'.P',interval:tvInterval(selectedInterval),hidesidetoolbar:'0',symboledit:'0',saveimage:'1',toolbarbg:light?'f1f3f6':'161a1e',studies:'[]',theme:light?'light':'dark',style:'1',timezone:'Asia/Muscat',withdateranges:'1',locale:(settings.language==='en'?'en':'bn_BD')});
  return 'https://s.tradingview.com/widgetembed/?'+q.toString();
}
function ensureTV(){
  if(tvLoading) return; tvLoading=true;
  const sc=document.createElement('script'); sc.src='https://s3.tradingview.com/tv.js'; sc.async=true;
  sc.onload=()=>{ tvLoading=false; if(typeof TradingView!=='undefined') loadTradingView(); };
  sc.onerror=()=>{ tvLoading=false; $('tradingview_chart').innerHTML='<div class="empty">TradingView লোড হয়নি <button id="tv-retry">আবার চেষ্টা</button></div>'; const b=$('tv-retry'); if(b) b.onclick=()=>loadTradingView(); };
  document.head.appendChild(sc);
}
function loadTradingView(){
  const box=$('tradingview_chart');
  $('chart-symbol-label').textContent=selectedSymbol.replace('USDT','')+'/USDT · '+selectedInterval;
  const key=selectedSymbol+'|'+selectedInterval+'|'+settings.theme+'|'+tvMode+'|'+EX+'|'+settings.language;
  if(key!==tvKey||!box.firstChild){
    if(tvMode==='iframe'){
      tvKey=key; box.innerHTML='';
      const f=document.createElement('iframe'); f.src=tvIframeUrl(); f.title='TradingView chart'; f.referrerPolicy='strict-origin-when-cross-origin'; f.setAttribute('allowfullscreen','');
      f.setAttribute('sandbox','allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms'); box.appendChild(f);
    } else if(typeof TradingView==='undefined'){ box.innerHTML='<div class="empty">চার্ট লোড হচ্ছে…</div>'; ensureTV(); }
    else { tvKey=key; box.innerHTML=''; try{ new TradingView.widget({autosize:true,symbol:EXCH[EX].tv+':'+selectedSymbol+'.P',interval:tvInterval(selectedInterval),timezone:'Asia/Muscat',theme:settings.theme==='light'?'light':'dark',style:'1',locale:(settings.language==='en'?'en':'bn_BD'),container_id:'tradingview_chart'}); }catch(e){ box.innerHTML='<div class="empty">চার্ট লোড ব্যর্থ</div>'; } }
  }
  updateEMA();
}
function syncFollowers(){
  if($('tr-sym')) $('tr-sym').textContent=selectedSymbol.replace('USDT','/USDT');
  if(typeof tkRefresh==='function') tkRefresh();
  ['mtf-symbol','smc-auto-symbol','ai-symbol','alert-symbol','j-symbol','setting-symbol','chart-symbol-input','bt-symbol'].forEach(i=>{const e=$(i); if(e) e.value=selectedSymbol;});
  if($('alert-tf')) $('alert-tf').value=selectedInterval;
  if($('smc-auto-tf')) $('smc-auto-tf').value=selectedInterval;
  if($('ai-timeframe')) $('ai-timeframe').value=selectedInterval;
  const t=tickers.get(selectedSymbol); if($('ai-price')) $('ai-price').value=t?t.lastPrice:'';
  if($('ai-support')) $('ai-support').value='';
  if($('ai-resistance')) $('ai-resistance').value='';
}
let firstRun=true;
function runAll(){ clearTimeout(aiTimer); const d=firstRun?1500:300; firstRun=false; aiTimer=setTimeout(async()=>{ await Promise.all([runMTF(),runSMC(),runFunding()]); buildAI(); },d); }
function selectSymbol(symbol){
  if(!symbol) return;
  selectedSymbol=normSymbol(symbol); settings.symbol=selectedSymbol; persist();
  syncFollowers();
  if(!wsSet.has(selectedSymbol.toLowerCase()+'@ticker')) connectSocket();
  loadTradingView(); syncOverlay(); if(window.CTBPos) CTBPos.setSymbol(selectedSymbol,selectedInterval); runAll();
}
function changeInterval(tf){
  selectedInterval=tf; settings.interval=tf; persist();
  document.querySelectorAll('#timeframes button').forEach(b=>b.classList.toggle('active',b.dataset.interval===tf));
  syncFollowers(); loadTradingView(); if(window.CTBPos) CTBPos.setSymbol(selectedSymbol,selectedInterval); runAll();
}
// Crypto majors (fixed list) — avoids Bybit's stock/ETF/commodity perpetuals (NVDA, QQQ, XAU...) that trade with market-hours gaps
const MAJORS=['BTCUSDT','ETHUSDT','SOLUSDT','XRPUSDT','DOGEUSDT','BNBUSDT','ADAUSDT','AVAXUSDT','LINKUSDT','SUIUSDT','NEARUSDT','HYPEUSDT','LTCUSDT','BCHUSDT','DOTUSDT','TRXUSDT','ARBUSDT','OPUSDT','APTUSDT','ENAUSDT','WLDUSDT','INJUSDT','AAVEUSDT','UNIUSDT','TONUSDT','FILUSDT','ATOMUSDT','ETCUSDT','TAOUSDT','1000PEPEUSDT'];
function btPool(N){
  const mode=$('bt-pool')?$('bt-pool').value:'majors';
  if(mode==='majors'){ const l=MAJORS.filter(s=>tickers.has(s)); if(l.length>=5) return l.slice(0,N); }
  return [...tickers.values()].filter(t=>/USDT$/.test(t.symbol)&&Number.isFinite(t.quoteVolume)).sort((a,b)=>b.quoteVolume-a.quoteVolume).slice(0,N).map(t=>t.symbol);
}
function openTradePanel(){   // Calculator is already filled; open the Trade Panel only for approved users
  if(access&&access.canTrade){ goPanel('trade-panel'); toast('Calculator ভরা হয়েছে। অর্ডার মার্কেট প্রাইসে যাবে (zone-এ নয়); সাইজ সার্ভার হিসাব করবে।'); }
  else { goPanel('calculator'); toast('Calculator ভরা হয়েছে। ট্রেড প্যানেলের জন্য লগইন ও অ্যাডমিনের অনুমোদন লাগবে।'); }
}
function goChart(){ const v=$('chart-symbol-input').value.trim(); if(v) selectSymbol(v); }

/* ---------- Live data ---------- */
let lastRender=0;
function scheduleRender(){
  if(renderQueued) return; renderQueued=true;
  setTimeout(()=>requestAnimationFrame(()=>{renderQueued=false; lastRender=Date.now(); renderWatchlist(); renderMiniCards(); renderScanner(); updateTopCards(); renderFib();}),Math.max(0,800-(Date.now()-lastRender)));
}
function updateTopCards(){
  const b=tickers.get('BTCUSDT'), e=tickers.get('ETHUSDT');
  if(b){ $('top-btc-price').textContent='$'+fmtPrice(b.lastPrice); $('top-btc-change').textContent=fmtPct(b.change); $('top-btc-change').className='small '+(b.change>=0?'green':'red'); $('ticker-change').textContent=fmtPct(b.change); $('ticker-change').className='stat-value '+(b.change>=0?'green':'red'); }
  if(e){ $('top-eth-price').textContent='$'+fmtPrice(e.lastPrice); $('top-eth-change').textContent=fmtPct(e.change); $('top-eth-change').className='small '+(e.change>=0?'green':'red'); }
}
/* ---------- Alerts ---------- */
function toast(msg){
  let box=$('toasts'); if(!box){ box=document.createElement('div'); box.id='toasts'; box.style.cssText='position:fixed;right:12px;bottom:12px;z-index:60;display:flex;flex-direction:column;gap:8px;max-width:min(360px,90vw)'; document.body.appendChild(box); }
  const d=document.createElement('div'); d.textContent=msg; d.style.cssText='background:var(--panel);color:var(--text);border:1px solid var(--yellow);border-radius:10px;padding:10px 12px;box-shadow:0 4px 18px rgba(0,0,0,.4);font-size:13px';
  box.appendChild(d); setTimeout(()=>d.remove(),9000);
}
function beep(){ try{ const c=new (window.AudioContext||window.webkitAudioContext)(), o=c.createOscillator(), g=c.createGain(); o.connect(g); g.connect(c.destination); o.frequency.value=880; g.gain.value=0.15; o.start(); setTimeout(()=>{o.stop(); c.close();},350); }catch(e){} }
function notify(msg){
  toast(msg); if(settings.sound!==false) beep();
  try{ if(navigator.vibrate) navigator.vibrate(200); }catch(e){}
  try{
    if('Notification' in window&&Notification.permission==='granted'){
      const o={body:msg,icon:'icon-192.png',badge:'icon-192.png',tag:'ctb-alert'};
      if('serviceWorker' in navigator&&navigator.serviceWorker.controller) navigator.serviceWorker.ready.then(r=>r.showNotification('Smart Alert',o)).catch(()=>{});
      else new Notification('Smart Alert',o);
    }
  }catch(e){}
}
function normAlert(a){ if(!a.ex) a.ex='binance'; if(!a.type) a.type='price'; if(a.value===undefined) a.value=a.price; if(a.enabled===undefined) a.enabled=true; return a; }
function alertText(a){
  const tf=a.tf||'15m', sy=a.symbol+(a.ex==='bybit'?' [Bybit]':'');
  if(a.type==='ema') return `${sy} · EMA 9/21 (${tf}) ${a.condition==='bull'?'Bullish':'Bearish'} cross`;
  if(a.type==='smc') return `${sy} · SMC (${tf}) ${a.condition==='bull'?'Bullish':a.condition==='bear'?'Bearish':'যেকোনো'} BOS/CHoCH`;
  if(a.type==='fib') return `${sy} · Fib OTE (${tf}) ${a.condition==='bull'?'Long জোন':a.condition==='bear'?'Short জোন':'যেকোনো দিক'}`;
  if(a.type==='signal') return `${sy} · Autopilot ${a.condition==='long'?'LONG':a.condition==='short'?'SHORT':'READY'}`;
  const t={price:'Price',change:'24h %',rsi:`RSI(${tf})`}[a.type]||'Price';
  return `${sy} · ${t} ${a.condition==='above'?'≥ ':'≤ '}${a.type==='price'?fmtPrice(a.value):a.value}`;
}
function fireAlert(a,detail){
  const now=Date.now();
  if(a.repeat){ if(now-(a.lastFired||0)<900000) return; a.lastFired=now; } else a.triggered=true;
  const msg=`${alertText(a)} → ${detail}`; notify(msg);
  alertLog.unshift({t:now,m:msg}); alertLog=alertLog.slice(0,20);
  try{ localStorage.setItem('ctb-alertlog',JSON.stringify(alertLog)); }catch(e){}
  persist(); renderAlerts(); try{ renderDashSummary(); }catch(e){}
}
function checkAlerts(t){ if(!window.atbAllowed) return;
  if(!alerts.length) return; alerts.forEach(normAlert);
  alerts.forEach(a=>{
    if(!a.enabled||a.triggered||a.symbol!==t.symbol||(a.ex||'binance')!==EX) return;
    if(a.type==='price'&&((a.condition==='above'&&t.lastPrice>=a.value)||(a.condition==='below'&&t.lastPrice<=a.value))) fireAlert(a,'$'+fmtPrice(t.lastPrice));
    else if(a.type==='change'&&Number.isFinite(t.change)&&((a.condition==='above'&&t.change>=a.value)||(a.condition==='below'&&t.change<=a.value))) fireAlert(a,fmtPct(t.change));
  });
}
async function checkIndicatorAlerts(){ if(!window.atbAllowed) return;
  alerts.forEach(normAlert);
  const T=['rsi','ema','smc','fib'], act=alerts.filter(a=>a.enabled&&!a.triggered&&T.includes(a.type)); if(!act.length) return;
  const groups=new Map(); act.forEach(a=>{ const k=(a.ex||'binance')+'|'+a.symbol+'|'+(a.tf||'15m'); if(!groups.has(k)) groups.set(k,[]); groups.get(k).push(a); });
  for(const [k,list] of groups){
    const [ex,sym,tf]=k.split('|');
    try{
      const raw=await klines(sym,tf,200,ex), closed=raw.slice(0,-1), bar=closed[closed.length-1][0], closes=closed.map(c=>+c[4]);
      const rr=calcRSI(closes), e9=calcEMA(closes,9), e21=calcEMA(closes,21), p9=calcEMA(closes.slice(0,-1),9), p21=calcEMA(closes.slice(0,-1),21);
      const sm=(list.some(a=>a.type==='smc'||a.type==='fib')&&smcF)?smcF(raw):null;
      list.forEach(a=>{
        if(a.lastBar===bar) return;
        if(a.type==='smc'&&sm){ a.lastBar=bar; const ev=sm.event, first=a.lastEvent===undefined; const hit=!first&&ev!==a.lastEvent&&((a.condition==='bull'&&ev.startsWith('Bullish'))||(a.condition==='bear'&&ev.startsWith('Bearish'))||(a.condition==='any'&&ev!=='No Break')); a.lastEvent=ev; if(hit) fireAlert(a,ev); }
        else if(a.type==='fib'&&sm){ a.lastBar=bar; const st=sm.fib?fibStateF(sm.fib,sm.last):null, inz=!!(st&&st.ote)&&(a.condition==='any'||(a.condition==='bull')===sm.fib.bull), first=a.lastIn===undefined; const hit=!first&&inz&&!a.lastIn; a.lastIn=inz; if(hit) fireAlert(a,`OTE জোনে প্রবেশ ${(st.r*100).toFixed(0)}%`); }
        else if(a.type==='rsi'&&((a.condition==='above'&&rr>=a.value)||(a.condition==='below'&&rr<=a.value))){ a.lastBar=bar; fireAlert(a,'RSI '+rr.toFixed(1)); }
        else if(a.type==='ema'&&((a.condition==='bull'&&p9<=p21&&e9>e21)||(a.condition==='bear'&&p9>=p21&&e9<e21))){ a.lastBar=bar; fireAlert(a,a.condition==='bull'?'EMA 9 উপরে ক্রস':'EMA 9 নিচে ক্রস'); }
      });
    }catch(e){}
  }
}
/* ---------- Sockets ---------- */
let byTimer=null, byState=new Map();
// Reconnect policy: exponential backoff 1s,2s,4s… capped at 60s, ±25% jitter. Reset only after a real data message (not merely 'open'), so an
// accept-then-drop server cannot cause a tight reconnect loop. A manual connect (symbol/watchlist/exchange change) restarts from 1s.
let wsAttempt=0;
function wsDelay(){ const d=Math.min(60000,1000*Math.pow(2,wsAttempt)); wsAttempt=Math.min(wsAttempt+1,10); return Math.round(d*(0.75+Math.random()*0.5)); }
function wsScheduleReconnect(){ clearTimeout(reconnectTimer); reconnectTimer=setTimeout(()=>connectSocket(true),wsDelay()); }
function connectSocket(retry){ if(retry!==true) wsAttempt=0; return EX==='bybit'?connectBybitSocket():connectBinanceSocket(); }
function connectBybitSocket(){
  clearTimeout(reconnectTimer); clearInterval(byTimer);
  try{ if(ws){ ws.onclose=null; ws.onmessage=null; ws.close(); } }catch(_){}
  const syms=[...new Set([...defaultPairs,...watchlist,selectedSymbol])]; wsSet=new Set(syms.map(s=>s.toLowerCase()+'@ticker')); byState=new Map();
  try{
    ws=new WebSocket('wss://stream.bybit.com/v5/public/linear');
    ws.onopen=()=>{
      for(let i=0;i<syms.length;i+=10) ws.send(JSON.stringify({op:'subscribe',args:syms.slice(i,i+10).map(s=>'tickers.'+s)}));
      byTimer=setInterval(()=>{ try{ ws.send('{"op":"ping"}'); }catch(e){} },20000);
      setStatus('binance-status','Connected (Bybit)'); setStatus('market-status','Live');
    };
    ws.onmessage=ev=>{
      if(EX!=='bybit') return;
      let m; try{m=JSON.parse(ev.data);}catch(_){return;}
      if(!m.topic||m.topic.indexOf('tickers.')!==0||!m.data) return;
      wsAttempt=0;
      const s=m.data.symbol||m.topic.slice(8), st=byState.get(s)||{}; Object.assign(st,m.data); byState.set(s,st);
      if(st.lastPrice===undefined) return;
      const row={symbol:s,lastPrice:+st.lastPrice,change:+st.price24hPcnt*100,quoteVolume:+st.turnover24h};
      tickers.set(s,row); checkAlerts(row); if(window.CTBPos) CTBPos.tick(s,row.lastPrice); scheduleRender();
    };
    ws.onerror=()=>setStatus('binance-status','Polling Active');
    ws.onclose=()=>{ clearInterval(byTimer); wsScheduleReconnect(); };
  }catch(e){ setStatus('binance-status','Polling Active'); }
}
function connectBinanceSocket(){
  clearTimeout(reconnectTimer); clearInterval(byTimer);
  try{ if(ws){ws.onclose=null; ws.onmessage=null; ws.close();} }catch(_){}
  const streams=[...new Set([...defaultPairs,...watchlist,selectedSymbol].map(s=>s.toLowerCase()+'@ticker'))]; wsSet=new Set(streams);
  try{
    ws=new WebSocket('wss://fstream.binance.com/stream?streams='+streams.join('/'));
    ws.onopen=()=>{setStatus('binance-status','Connected (Futures)'); setStatus('market-status','Live');};
    ws.onmessage=ev=>{
      if(EX!=='binance') return;
      let m; try{m=JSON.parse(ev.data);}catch(_){return;}
      const d=m.data||m; if(!d||!d.s||!d.c) return;
      wsAttempt=0;
      const row={symbol:d.s,lastPrice:+d.c,change:+d.P,quoteVolume:+d.q};
      tickers.set(row.symbol,row); checkAlerts(row); if(window.CTBPos) CTBPos.tick(row.symbol,row.lastPrice); scheduleRender();
    };
    ws.onerror=()=>setStatus('binance-status','Polling Active');
    ws.onclose=()=>{ wsScheduleReconnect(); };
  }catch(e){ setStatus('binance-status','Polling Active'); }
}
async function fetchTickerRows(ex){
  if(ex==='bybit'){
    const r=await fetch('https://api.bybit.com/v5/market/tickers?category=linear',{cache:'no-store'}); if(!r.ok) throw 0;
    const j=await r.json(); if(j.retCode!==0||!j.result||!Array.isArray(j.result.list)) throw 0;
    return j.result.list.filter(t=>/USDT$/.test(t.symbol)&&!t.symbol.includes('-')).map(t=>({symbol:t.symbol,lastPrice:+t.lastPrice,change:+t.price24hPcnt*100,quoteVolume:+t.turnover24h}));
  }
  const r=await fetch('https://fapi.binance.com/fapi/v1/ticker/24hr',{cache:'no-store'}); if(!r.ok) throw 0;
  return (await r.json()).filter(t=>t.symbol.endsWith('USDT')&&!t.symbol.includes('_')).map(t=>({symbol:t.symbol,lastPrice:+t.lastPrice,change:+t.priceChangePercent,quoteVolume:+t.quoteVolume}));
}
async function fetchMarket(){
  const ex=EX;
  try{
    const rows=await fetchTickerRows(ex); if(ex!==EX) return;
    marketRows=rows; marketRows.forEach(x=>{ tickers.set(x.symbol,x); checkAlerts(x); });
    $('sym-list').innerHTML=marketRows.map(t=>`<option value="${safe(t.symbol)}">`).join(''); if(!$('ai-price').value&&tickers.has(selectedSymbol)) $('ai-price').value=tickers.get(selectedSymbol).lastPrice;
    setStatus('binance-status',ex==='bybit'?'Live (Bybit)':'Live Futures Data'); setStatus('market-status','Active');
    renderMarketTable(); scheduleRender();
  }catch(e){ if(ex!==EX) return; setStatus('binance-status','ডেটা নেই',false); $('market-table').innerHTML='<tr><td colspan="5" class="empty">'+EXCH[ex].name+'-এর ডেটা পাওয়া যায়নি।</td></tr>'; }
}

/* ---------- Renderers ---------- */
function renderMiniCards(){
  $('mini-tickers').innerHTML=defaultPairs.map(s=>{const t=tickers.get(s); return `<button class="mini" data-symbol="${safe(s)}"><strong>${safe(s.replace('USDT','/USDT'))}</strong><div class="price">${t?'$'+fmtPrice(t.lastPrice):'—'}</div><div class="${t&&t.change>=0?'green':'red'} small">${t?fmtPct(t.change):'…'}</div></button>`;}).join('');
}
function renderWatchlist(){
  $('watchlist-cards').innerHTML=watchlist.map(s=>{const t=tickers.get(s); return `<div class="mini"><div style="display:flex;justify-content:space-between;gap:6px"><button data-symbol="${safe(s)}" style="padding:0;background:none;border:0;font-weight:700">${safe(s.replace('USDT','/USDT'))}</button><button data-remove-watch="${safe(s)}" style="padding:2px 7px">×</button></div><div class="price">${t?'$'+fmtPrice(t.lastPrice):'—'}</div><div class="${t&&t.change>=0?'green':'red'} small">${t?fmtPct(t.change):'…'}</div></div>`;}).join('')||'<div class="empty">Watchlist খালি।</div>';
}
function renderScanner(){
  const rows=[...tickers.values()].filter(t=>Number.isFinite(t.change));
  rows.sort((a,b)=>scannerMode==='gainers'?b.change-a.change:scannerMode==='losers'?a.change-b.change:b.quoteVolume-a.quoteVolume);
  $('scanner-results').innerHTML=rows.slice(0,10).map(t=>`<button class="mini" data-symbol="${safe(t.symbol)}"><strong>${safe(t.symbol.replace('USDT','/USDT'))}</strong><div class="price">$${fmtPrice(t.lastPrice)}</div><div class="${t.change>=0?'green':'red'} small">${fmtPct(t.change)}</div><div class="small muted">Vol $${(t.quoteVolume/1e6).toFixed(1)}M</div></button>`).join('')||'<div class="empty">অপেক্ষমাণ…</div>';
}
function renderMarketTable(){
  const q=$('market-search').value.trim().toUpperCase().replace('/','');
  let rows=marketRows.filter(t=>t.symbol.includes(q)); const s=$('market-sort').value;
  rows.sort((a,b)=>s==='change-desc'?b.change-a.change:s==='change-asc'?a.change-b.change:b.quoteVolume-a.quoteVolume);
  rows=rows.slice(0,Number($('market-limit').value)||50); $('market-count').textContent=rows.length+' symbols';
  $('market-table').innerHTML=rows.map(t=>`<tr><td><button data-symbol="${safe(t.symbol)}" style="padding:0;border:0;background:none;font-weight:700">${safe(t.symbol.replace('USDT','/USDT'))}</button></td><td>$${fmtPrice(t.lastPrice)}</td><td class="${t.change>=0?'green':'red'}">${fmtPct(t.change)}</td><td>$${(t.quoteVolume/1e6).toFixed(1)}M</td><td><button data-symbol="${safe(t.symbol)}">Chart</button> <button data-add-watch="${safe(t.symbol)}">+ Watch</button></td></tr>`).join('')||'<tr><td colspan="5" class="empty">নেই।</td></tr>';
}
// ---- journal helpers: planned risk, R-multiple, session, setup tag (so the journal can show real R-based statistics) ----
const rOf=(pnl,risk)=>(risk>0&&Number.isFinite(pnl))?pnl/risk:undefined;
function sessionLabel(d){ const n=d||new Date(), m=((n.getUTCHours()+4)%24)*60+n.getUTCMinutes(); return (m>=960&&m<1200)?'NewYork':(m>=660&&m<900)?'London':(m>=180&&m<720)?'Asia':'Other'; }
function addAutoJournal(data,body){
  const fill=Number(data.fill)||Number(data.mark)||0, sl=Number(data.sl), qty=Number(data.qty);
  const risk=(fill>0&&sl>0&&qty>0)?Math.abs(qty*(fill-sl)):0;   // $ at risk if the stop is hit
  const row={id:Date.now(),date:new Date().toISOString().slice(0,10),symbol:data.symbol,side:(data.side==='SELL'?'Short':'Long'),setup:(($('tr-setup')&&$('tr-setup').value.trim())||(atbActive()?'SMC Sequence (ATB)':'Manual (Trade Panel)')).slice(0,60),pnl:0,open:true,ex:EX,env:(body&&body.env)||'',ts:Number(data.ts)||Date.now(),risk:+risk.toFixed(4),sl:sl>0?sl:undefined,tp:(body&&Number(body.tp)>0)?Number(body.tp):undefined,lev:(body&&Number(body.leverage)>0)?Number(body.leverage):undefined,qty:qty>0?qty:undefined,session:sessionLabel(),note:($('tr-note')?$('tr-note').value.trim():'').slice(0,200)};
  journal.push(row); return row;
}
function closeJournalTrade(t,pnl){ t.pnl=pnl; t.open=false; const r=rOf(pnl,t.risk); if(r!==undefined) t.rMultiple=+r.toFixed(3); }
function journalCsvRows(){
  return [['Date','Symbol','Side','Setup','Session','Risk $','PnL','R','Note','Followed plan','Followed SL','Overtrading','Emotional entry','Rule violation']].concat(journal.map(t=>[t.date,t.symbol,t.side,t.setup||'',t.session||'',t.risk>0?t.risk:'',t.pnl,Number.isFinite(t.rMultiple)?t.rMultiple:'',t.note||'',...['plan','sl','over','emo','viol'].map(k=>t.disc?(t.disc[k]?'yes':'no'):'')]));
}
function renderJournal(){ try{ renderDashSummary(); renderDiscipline(); }catch(e){}
  const bal=effectiveBalance();
  const st=journalStatsF&&bal>0?journalStatsF(journal,bal):null;
  const kpi=(label,v,cls)=>{cls=cls||'';return `<div class="result"><span>${label}</span><b class="${cls}">${v}</b></div>`;};
  if(st){
    $('journal-kpi').innerHTML=
      kpi('Trades',st.n)+
      kpi('Win Rate',st.winRate.toFixed(1)+'%',st.winRate>=50?'green':'red')+
      kpi('Total P&L',fmtMoney(st.totalPnl),st.totalPnl>=0?'green':'red')+
      kpi('Profit Factor',Number.isFinite(st.profitFactor)?st.profitFactor.toFixed(2):'∞',st.profitFactor>=1.5?'green':st.profitFactor>=1?'yellow':'red')+
      kpi('Expectancy',fmtMoney(st.expectancy),st.expectancy>=0?'green':'red')+
      kpi('Max DD',fmtMoney(st.maxDD)+' ('+st.maxDDpct.toFixed(1)+'%)','red')+
      kpi('Loss Streak',st.maxLossStreak)+
      kpi('Avg R',st.avgR!==null?st.avgR.toFixed(2):'—');
    const tagRow=(obj,label)=>{ const ks=Object.keys(obj); if(!ks.length) return '';
      return `<div class="result" style="grid-column:1/-1;text-align:left"><span>${label}</span><div class="small">`+
        ks.sort((a,b)=>obj[b].n-obj[a].n).map(k=>`${safe(k)}: ${obj[k].n} trades · WR ${(obj[k].wins/obj[k].n*100).toFixed(0)}% · PnL ${fmtMoney(obj[k].pnl)}${obj[k].rn?` · গড় ${(obj[k].r/obj[k].rn).toFixed(2)}R (${obj[k].rn} ট্রেডে)`:''}`).join('<br>')+'</div></div>'; };
    $('journal-breakdown-setup').innerHTML=tagRow(st.bySetup,'Setup-wise')+tagRow(st.bySession,'Session-wise')+tagRow(st.bySymbol,'Symbol-wise');
  } else {
    const pnl=journal.reduce((s,t)=>s+Number(t.pnl||0),0), wins=journal.filter(t=>t.pnl>0).length, losses=journal.filter(t=>t.pnl<0).length;
    $('journal-kpi').innerHTML=kpi('Trades',journal.length)+kpi('Win Rate',(journal.length?wins/journal.length*100:0).toFixed(1)+'%')+kpi('Total P&L',fmtMoney(pnl))+kpi('Wins/Losses',wins+'/'+losses);
    $('journal-breakdown-setup').innerHTML='';
  }
  $('journal-table').innerHTML=journal.slice().reverse().map(t=>`<tr><td>${safe(t.date)}</td><td>${safe(t.symbol)}${t.ex==='bybit'?' (Bybit)':''}</td><td>${safe(t.side)}</td><td>${safe(t.setup||'—')}${t.session?` <span class="small muted">${safe(t.session)}</span>`:''}</td><td class="${t.open?'muted':t.pnl>=0?'green':'red'}">${t.open?'⏳ open'+(t.risk>0?` <span class="small">(ঝুঁকি ${fmtMoney(t.risk)})</span>`:'')+' <button type="button" data-close-trade="'+safe(t.id)+'" title="PnL হাতে লিখে বন্ধ করুন">✎</button>':fmtMoney(t.pnl)+(Number.isFinite(t.rMultiple)?` <span class="small">(${t.rMultiple>=0?'+':''}${t.rMultiple.toFixed(2)}R)</span>`:'')}</td><td><button data-delete-trade="${safe(t.id)}">×</button></td></tr>`).join('')||'<tr><td colspan="6" class="empty">কোনো ট্রেড নেই।</td></tr>';
}
function renderAlerts(){
  alerts.forEach(normAlert);
  try{ const ch=$('alert-channels-text'); if(ch){ const np=(window.Notification?Notification.permission:'unsupported'); ch.textContent=`Browser notifications: ${np==='granted'?'ON':np==='denied'?'blocked in browser':np==='default'?'not enabled yet':'not supported'} · Telegram: ${($('tg-badge')&&$('tg-badge').textContent.trim())||'—'}`; } const pc=$('pos-alert-on'); if(pc) pc.checked=settings.posAlerts!==false; }catch(e){}
  $('alerts-list').innerHTML=alerts.map(a=>`<div class="mini" style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px"><div><strong>${safe(alertText(a))}</strong><div class="small ${a.triggered?'yellow':a.enabled?'muted':'red'}">${a.triggered?'Triggered ✓':!a.enabled?'Paused':a.repeat?'Repeat (১৫ মিনিট)':'Waiting'}</div></div><div class="button-row"><button data-toggle-alert="${safe(a.id)}">${a.triggered?'Re-arm':a.enabled?'Pause':'Resume'}</button><button data-delete-alert="${safe(a.id)}">Delete</button></div></div>`).join('')||'<div class="empty">কোনো alert নেই।</div>';
  $('alert-log').innerHTML=alertLog.slice(0,10).map(x=>`<div class="small muted">${new Date(x.t).toLocaleString()} · ${safe(x.m)}</div>`).join('')||'<div class="small muted">এখনও কিছু ট্রিগার হয়নি।</div>';
}
function updateAlertForm(){
  const t=$('alert-type').value, c=$('alert-condition');
  c.innerHTML=t==='ema'?'<option value="bull">Bullish cross (EMA 9 উপরে)</option><option value="bear">Bearish cross (EMA 9 নিচে)</option>':t==='smc'?'<option value="bull">Bullish BOS/CHoCH</option><option value="bear">Bearish BOS/CHoCH</option><option value="any">যেকোনো</option>':t==='fib'?'<option value="bull">Long জোন (Bullish leg)</option><option value="bear">Short জোন (Bearish leg)</option><option value="any">যেকোনো দিক</option>':t==='signal'?'<option value="ready">READY (any)</option><option value="long">LONG only</option><option value="short">SHORT only</option>':'<option value="above">Above or Equal</option><option value="below">Below or Equal</option>';
  $('alert-val-wrap').style.display=['ema','smc','fib','signal'].includes(t)?'none':''; $('alert-tf-wrap').style.display=(t==='price'||t==='change'||t==='signal')?'none':'';
  $('alert-val-label').textContent=t==='price'?'Target Price':t==='change'?'24h Change (%)':'RSI মান (০–১০০)';
}
let deferredInstall=null;
function setupPWA(){
  const btn=$('install-btn'), standalone=window.matchMedia('(display-mode: standalone)').matches||navigator.standalone;
  const ios=/iphone|ipad|ipod/i.test(navigator.userAgent)&&!window.MSStream;
  window.addEventListener('beforeinstallprompt',e=>{ e.preventDefault(); deferredInstall=e; if(!standalone) btn.style.display=''; });
  window.addEventListener('appinstalled',()=>{ deferredInstall=null; btn.style.display='none'; toast('অ্যাপ ইনস্টল হয়েছে।'); });
  if(ios&&!standalone) btn.style.display='';
  btn.addEventListener('click',async()=>{
    if(deferredInstall){ deferredInstall.prompt(); try{ await deferredInstall.userChoice; }catch(e){} deferredInstall=null; btn.style.display='none'; }
    else toast('iPhone/iPad: Safari-র Share বাটন চেপে "Add to Home Screen" বেছে নিন।');
  });
  if('serviceWorker' in navigator&&location.protocol!=='file:'){
    navigator.serviceWorker.register('sw.js').then(reg=>{
      reg.addEventListener('updatefound',()=>{ const nw=reg.installing; if(nw) nw.addEventListener('statechange',()=>{ if(nw.state==='installed'&&navigator.serviceWorker.controller) toast('নতুন সংস্করণ এসেছে, পেজ রিলোড করুন।'); }); });
    }).catch(()=>{});
  }
}
function applyExchangeLabels(){
  document.querySelectorAll('.ex-name').forEach(e=>{ e.textContent=EXCH[EX].name; });
  const n=$('tr-exnote');
  if(n){ if(EX==='bybit'){ n.style.display=''; n.textContent='Bybit: আগে Demo বা Testnet-এ যাচাই করুন। LIVE-এর জন্য লাগবে: Isolated Margin Mode, One-way পজিশন মোড, আর API Key-তে শুধু Contract Trade অনুমতি (Withdraw বন্ধ)। IP না বাঁধা Key-র মেয়াদ প্রায় ৩ মাস।'; } else n.style.display='none'; }
  const s=$('ex-select'); if(s) s.value=EX;
  fillTrEnv(); lastRisk=null; lastLiveEnabled=null; trStatus(); syncBalanceUI(); renderRiskWarnings(); renderCalcWarnings();
}
function switchExchange(v){
  if(!EXCH[v]||v===EX) return;
  EX=v; settings.exchange=v; persist();
  tickers.clear(); marketRows=[]; lastSMC=null; lastMTF=null; lastFund=null; tvKey='';
  overlayPositions=[]; syncOverlay(); if(window.CTBPos) CTBPos.setSymbol(selectedSymbol,selectedInterval); applyExchangeLabels(); ['tr-bal','tr-avail','tr-count'].forEach(i=>{ const e=$(i); if(e) e.textContent='—'; }); $('tr-table').innerHTML='<tr><td colspan="6" class="empty">Refresh চাপুন।</td></tr>'; if(user&&$('trade-panel').style.display!=='none') refreshTrade(); setStatus('binance-status','সংযোগ হচ্ছে…'); setStatus('market-status','সংযোগ হচ্ছে…');
  $('market-table').innerHTML='<tr><td colspan="5" class="empty">ডেটা আসছে…</td></tr>';
  wsSet=new Set(); connectSocket(); fetchMarket(); selectSymbol(selectedSymbol);
  toast('Exchange: '+EXCH[EX].name);
}
function setupExchange(){ $('ex-select').addEventListener('change',e=>switchExchange(e.target.value)); applyExchangeLabels(); }
/* ---------- Workspaces: show one group of panels at a time ---------- */
const WS=[{id:'dashboard',ic:'▦',bn:'ড্যাশবোর্ড'},{id:'trade',ic:'⚡',bn:'ট্রেড'},{id:'market',ic:'📊',bn:'মার্কেট'},{id:'analysis',ic:'🔬',bn:'বিশ্লেষণ'},{id:'signals',ic:'🎯',bn:'সিগন্যাল'},{id:'alerts',ic:'🔔',bn:'অ্যালার্ট'},{id:'lab',ic:'🧪',bn:'ল্যাব'},{id:'journal',ic:'📒',bn:'জার্নাল'},{id:'settings',ic:'⚙️',bn:'সেটিংস'}];
const WS_ALIAS={review:'lab'};          // old saved workspace ids keep working
const WS_BAR_PRIMARY=['dashboard','trade','market','signals'];   // phone bottom bar: 4 primary sections + More (opens the full list)
let curWs='dashboard';
function renderWsChips(){
  const box=$('ws-chips'); if(!box) return;
  const items=[]; document.querySelectorAll('.nav').forEach(b=>{ if(b.dataset&&(b.dataset.ws||'').split(' ').includes(curWs)&&b.style.display!=='none') items.push([b.dataset.target,(b.title||b.textContent||'').trim()]); });
  box.innerHTML=items.length>1?items.map(x=>`<button type="button" data-goto="${safe(x[0])}">${safe(x[1])}</button>`).join(''):'';
}
function applyWorkspace(ws,toTop){
  ws=WS_ALIAS[ws]||ws; if(!WS.some(w=>w.id===ws)) ws='dashboard';
  curWs=ws; try{ localStorage.setItem('ctb-ws',ws); }catch(e){}
  document.querySelectorAll('[data-ws]').forEach(el=>el.classList.toggle('ws-off',!el.dataset.ws.split(' ').includes(ws)));   // data-ws may list several workspaces (the chart lives in 'analysis' and 'trade')
  const mainEl=document.querySelector('.main'); if(mainEl) mainEl.classList.toggle('ws-trade',ws==='trade');
  document.querySelectorAll('[data-wsbtn]').forEach(b=>b.classList.toggle('active',b.dataset.wsbtn===ws));
  let first=true; document.querySelectorAll('.nav').forEach(b=>{ const vis=b.dataset&&(b.dataset.ws||'').split(' ').includes(ws)&&b.style.display!=='none'; b.classList.toggle('active',vis&&first); if(vis) first=false; });
  renderWsChips(); if(ws==='dashboard') renderDashSummary();
  if(toTop&&window.scrollTo) window.scrollTo({top:0,behavior:'smooth'});
}
function goPanel(id){   // jump to a panel, switching workspace (and opening a folded card) when needed
  const el=$(id); if(!el) return;
  if(id==='live-market') setMarketTab('all'); else if(id==='market-scanner') setMarketTab('gainers'); else if(id==='watchlist') setMarketTab('watchlist');
  const wl=((el.dataset&&el.dataset.ws)||'').split(' ').filter(Boolean); if(wl.length&&!wl.includes(curWs)) applyWorkspace(wl[0],false);
  if(el.classList&&el.classList.contains('collapsed')&&el.firstElementChild) el.firstElementChild.click();
  el.scrollIntoView({behavior:'smooth'});
}
function setupCollapsible(){
  let st={}; try{ st=JSON.parse(localStorage.getItem('ctb-collapsed')||'{}')||{}; }catch(e){}
  const DEF={'fib-tools':true,'funding-oi':true,'backtest':true};   // advanced cards start folded
  document.querySelectorAll('section.panel[data-ws]').forEach(sec=>{
    const head=sec.firstElementChild; if(!head) return;
    const folded=(sec.id in st)?!!st[sec.id]:!!DEF[sec.id];
    sec.classList.toggle('collapsed',folded); head.classList.add('collapsible-head');
    const h=head.querySelector('h2'); if(h){ const c=document.createElement('span'); c.className='chev'; c.textContent=folded?'▸ ':'▾ '; h.prepend(c); }
    head.addEventListener('click',e=>{
      if(e.target&&e.target.closest&&e.target.closest('button,select,input,a,label')) return;
      const now=!sec.classList.contains('collapsed'); sec.classList.toggle('collapsed',now);
      const ch=head.querySelector('.chev'); if(ch) ch.textContent=now?'▸ ':'▾ ';
      st[sec.id]=now; try{ localStorage.setItem('ctb-collapsed',JSON.stringify(st)); }catch(err){}
    });
  });
}

// ---- Market Explorer tabs (Phase 4): one interface over the existing Live Market / Scanner / Watchlist panels (ids + handlers untouched) ----
const MX_SCANNER_TABS=['gainers','losers','volume'];
function setMarketTab(tab){
  if(!['all','watchlist',...MX_SCANNER_TABS].includes(tab)) tab='all';
  const lm=$('live-market'), sc=$('market-scanner'), wl=$('watchlist'), showAll=tab==='all', showWl=tab==='watchlist', showSc=MX_SCANNER_TABS.includes(tab);
  document.querySelectorAll('#mx-tabs [data-mx]').forEach(b=>b.classList.toggle('active',b.dataset.mx===tab));
  if(lm) lm.classList.toggle('mx-hide',!showAll); if(sc) sc.classList.toggle('mx-hide',!showSc); if(wl) wl.classList.toggle('mx-hide',!showWl);
  const m=document.querySelector('.main'); if(m) m.classList.add('mx-active');
  if(showSc){ const b=document.querySelector(`[data-scanner-tab="${tab}"]`); if(b&&!b.classList.contains('active')) b.click(); }
  try{ localStorage.setItem('ctb-mx',tab); }catch(e){}
}
function setupMarketTabs(){
  const box=$('mx-tabs'); if(!box) return;
  box.addEventListener('click',e=>{ const b=e.target.closest&&e.target.closest('[data-mx]'); if(b) setMarketTab(b.dataset.mx); });
  let t='all'; try{ t=localStorage.getItem('ctb-mx')||'all'; }catch(e){} setMarketTab(t);
}
// ---- Dashboard summary (Phase 4): only REAL data already in the app; "—" when nothing is known ----
let dashAcctAt=0;
function renderDashSummary(){
  const set=(id,t,cls)=>{ const e=$(id); if(!e) return; e.textContent=t; if(cls!==undefined) e.className=cls; };
  const money=n=>(n<0?'-':'+')+'$'+Math.abs(n).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
  set('dash-env',(EXCH[EX]?EXCH[EX].name:EX)+' · '+trEnv().toUpperCase());
  if(dashAcctAt){
    const ps=overlayPositions||[], up=ps.reduce((s,p)=>s+(Number.isFinite(p.pnl)?p.pnl:0),0), lg=ps.filter(p=>p.side==='long').length;
    set('dash-pos-count',String(ps.length)); set('dash-pos-detail',ps.length?`${lg} long · ${ps.length-lg} short · refreshed ${new Date(dashAcctAt).toLocaleTimeString()}`:`refreshed ${new Date(dashAcctAt).toLocaleTimeString()}`);
    set('dash-upnl',ps.length?money(up):'$0.00',ps.length?(up>=0?'green':'red'):'');
  }
  const today=new Date().toISOString().slice(0,10), closed=(journal||[]).filter(t=>t&&!t.open&&t.date===today&&Number.isFinite(+t.pnl)), tp=closed.reduce((s,t)=>s+(+t.pnl),0);
  set('dash-today',closed.length?money(tp):'—',closed.length?(tp>=0?'green':'red'):''); set('dash-today-note',closed.length?`${closed.length} closed trade(s), journal, UTC date`:'no closed journal trades today');
  const st=(window.CTB&&CTB.journalStats)?CTB.journalStats(journal,settings.balance):null;
  if(st&&st.n){ set('dash-perf',`${st.winRate.toFixed(1)}% · PF ${Number.isFinite(st.profitFactor)?st.profitFactor.toFixed(2):'∞'}`); set('dash-perf-note',`${st.n} closed journal trades`); set('dash-dd',`${money(-Math.abs(st.maxDD||0))} (${(st.maxDDpct||0).toFixed(1)}%)`); }
  else{ set('dash-perf','—'); set('dash-perf-note','no closed journal trades yet'); set('dash-dd','—'); }
  const box=$('dash-alerts'); if(box) box.innerHTML=(alertLog&&alertLog.length)?alertLog.slice(0,5).map(x=>`<div><span class="muted">${safe(new Date(x.t).toLocaleTimeString())}</span> ${safe(x.m)}</div>`).join(''):'<span class="muted">No alerts yet.</span>';
}

// ======================= Journal discipline (self-rating, real data only) =======================
function readDiscipline(){ const c=id=>!!($(id)&&$(id).checked); return {plan:c('j-d-plan'),sl:c('j-d-sl'),over:c('j-d-over'),emo:c('j-d-emo'),viol:c('j-d-viol')}; }
function resetDiscipline(){ ['j-d-plan','j-d-sl','j-d-over','j-d-emo','j-d-viol'].forEach(id=>{ if($(id)) $(id).checked=false; }); }
function renderDiscipline(){
  const box=$('journal-discipline'); if(!box) return;
  const rated=(journal||[]).filter(t=>t&&!t.open&&t.disc&&typeof t.disc==='object');
  if(!rated.length){ box.innerHTML='<div class="empty">No discipline ratings yet. Tick what applies when you add a trade (auto-journal rows are not rated).</div>'; return; }
  const n=rated.length, cnt=k=>rated.filter(t=>t.disc[k]).length, pct=k=>(cnt(k)/n*100).toFixed(0)+'%';
  const flagged=rated.filter(t=>t.disc.over||t.disc.emo||t.disc.viol), clean=rated.filter(t=>t.disc.plan&&t.disc.sl&&!t.disc.over&&!t.disc.emo&&!t.disc.viol);
  const avg=arr=>arr.length?arr.reduce((s,t)=>s+(+t.pnl||0),0)/arr.length:null, f=v=>v===null?'—':(v<0?'-':'+')+'$'+Math.abs(v).toFixed(2);
  const kpi=(l,v,c)=>`<div class="result"><span>${l}</span><b class="${c||''}">${v}</b></div>`;
  box.innerHTML=kpi('Rated trades',n)+kpi('Followed plan',pct('plan'))+kpi('Followed stop loss',pct('sl'))+kpi('Overtrading',cnt('over'),cnt('over')?'red':'')+kpi('Emotional entries',cnt('emo'),cnt('emo')?'red':'')+kpi('Rule violations',cnt('viol'),cnt('viol')?'red':'')+kpi('Avg PnL · clean trades ('+clean.length+')',f(avg(clean)))+kpi('Avg PnL · flagged trades ('+flagged.length+')',f(avg(flagged)));
}

// ======================= Backup & restore (JSON + CSV) =======================
const BACKUP_MAX=5*1024*1024;
function exportBackup(){
  const data={format:'ctb-backup',version:2,app:'CTB',exportedAt:new Date().toISOString(),settings,watchlist,alerts,journal};   // no API keys exist client-side, so none can be in a backup
  download('ctb-backup-'+new Date().toISOString().slice(0,10)+'.json',JSON.stringify(data,null,2),'application/json');
}
function sanitizeCandidate(c){   // run the app's own sanitizer on a candidate WITHOUT touching live state
  const keep={journal,alerts,watchlist,settings,EX0:EX};
  try{
    journal=Array.isArray(c.journal)?c.journal.map(x=>(x&&typeof x==='object')?{...x}:x):[]; alerts=Array.isArray(c.alerts)?c.alerts.map(x=>(x&&typeof x==='object')?{...x}:x):[]; watchlist=Array.isArray(c.watchlist)?[...c.watchlist]:[];
    settings={...settings,...((c.settings&&typeof c.settings==='object'&&!Array.isArray(c.settings))?c.settings:{})}; sanitizeState();
    return {journal,alerts,watchlist,settings};
  } finally { journal=keep.journal; alerts=keep.alerts; watchlist=keep.watchlist; settings=keep.settings; EX=keep.EX0; }
}
const jSig=t=>[t.date,t.symbol,t.side,(+t.pnl).toFixed(4),t.setup||''].join('|');
function parseCsv(text){
  const rows=[]; let row=[], f='', q=false; text=String(text).replace(/^\ufeff/,'');
  for(let i=0;i<text.length;i++){ const c=text[i];
    if(q){ if(c==='"'){ if(text[i+1]==='"'){ f+='"'; i++; } else q=false; } else f+=c; }
    else if(c==='"') q=true; else if(c===','){ row.push(f); f=''; }
    else if(c==='\n'||c==='\r'){ if(c==='\r'&&text[i+1]==='\n') i++; row.push(f); f=''; if(row.length>1||row[0]!=='') rows.push(row); row=[]; }
    else f+=c; }
  if(f!==''||row.length){ row.push(f); rows.push(row); } return rows;
}
function journalFromCsv(text){
  const rows=parseCsv(text); if(rows.length<2) return {error:'CSV has no data rows.'};
  const head=rows[0].map(x=>String(x).trim().toLowerCase()), ix=n=>head.indexOf(n);
  const need=['date','symbol','side','pnl'], missing=need.filter(n=>ix(n)<0); if(missing.length) return {error:'Missing CSV column(s): '+missing.join(', ')+'. Use a file exported by CTB.'};
  const un=s=>/^'[=+\-@\t\r]/.test(s)?s.slice(1):s, yes=v=>String(v).trim().toLowerCase()==='yes', rated=v=>/^(yes|no)$/i.test(String(v).trim());
  const out=[]; let skipped=0, id0=Date.now();
  rows.slice(1,5001).forEach((r,k)=>{
    const g=n=>ix(n)>=0?un(String(r[ix(n)]==null?'':r[ix(n)]).trim()):'';
    const date=g('date'), symbol=normSymbol(g('symbol')), side=/^short$/i.test(g('side'))?'Short':/^long$/i.test(g('side'))?'Long':'', pnl=parseFloat(g('pnl'));
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!/^[A-Z0-9]{2,20}$/.test(symbol)||!side||!Number.isFinite(pnl)){ skipped++; return; }
    const row={id:id0+k,date,symbol,side,pnl,setup:g('setup').slice(0,60),ex:EX,risk:Math.max(0,parseFloat(g('risk $'))||0),note:g('note').slice(0,200)};
    const s=g('session'); if(['Asia','London','NewYork','Other'].includes(s)) row.session=s; const rm=parseFloat(g('r')); if(Number.isFinite(rm)&&Math.abs(rm)<1000) row.rMultiple=rm;
    const dcols=[['plan','followed plan'],['sl','followed sl'],['over','overtrading'],['emo','emotional entry'],['viol','rule violation']];
    if(dcols.some(([,c])=>rated(g(c)))) row.disc=dcols.reduce((o,[k2,c])=>{ o[k2]=yes(g(c)); return o; },{});
    out.push(row);
  });
  return {journal:out,skipped};
}
function describeRestore(c,mode){
  const have=new Set(journal.map(jSig)), haveId=new Set(journal.map(t=>String(t.id)));
  const jNew=c.journal.filter(t=>!have.has(jSig(t))&&!haveId.has(String(t.id))), jDup=c.journal.length-jNew.length;
  const aIds=new Set(alerts.map(x=>String(x.id))), aNew=c.alerts.filter(x=>!aIds.has(String(x.id)));
  const wNew=c.watchlist.filter(s=>!watchlist.includes(s));
  return {jNew,jDup,aNew,wNew,text:`Journal: ${c.journal.length} trades in file (${jNew.length} new, ${jDup} duplicates)\nAlerts: ${c.alerts.length} in file (${aNew.length} new)\nWatchlist: ${c.watchlist.length} coins (${wNew.length} new)`};
}
async function restoreRun(){
  const msg=(t,bad)=>{ const e=$('restore-msg'); if(e){ e.textContent=t; e.className='small '+(bad?'red':'green'); } };
  const file=$('restore-file')&&$('restore-file').files&&$('restore-file').files[0]; if(!file) return msg('Choose a backup file first (.json) or a journal CSV.',true);
  if(file.size>BACKUP_MAX) return msg('File too large (max 5 MB). Nothing was changed.',true);
  let text; try{ text=await file.text(); }catch(e){ return msg('Could not read the file. Nothing was changed.',true); }
  const isCsv=/\.csv$/i.test(file.name)||!/^\s*[\[{]/.test(text), mode=isCsv?'merge':($('restore-mode').value==='replace'?'replace':'merge');
  let cand;
  if(isCsv){ const r=journalFromCsv(text); if(r.error) return msg(r.error+' Nothing was changed.',true); cand=sanitizeCandidate({journal:r.journal,alerts:[],watchlist:[]}); cand.skipped=r.skipped; }
  else{
    let obj; try{ obj=JSON.parse(text); }catch(e){ return msg('Invalid JSON file. Nothing was changed.',true); }
    if(!obj||typeof obj!=='object'||Array.isArray(obj)) return msg('Not a CTB backup. Nothing was changed.',true);
    if(obj.format&&obj.format!=='ctb-backup') return msg('Not a CTB backup (unknown format). Nothing was changed.',true);
    if(obj.version!==undefined&&!(Number(obj.version)>=1&&Number(obj.version)<=2)) return msg('Backup version '+safe(obj.version)+' is not supported by this app version. Nothing was changed.',true);
    if(!['journal','alerts','watchlist','settings'].some(k=>k in obj)) return msg('No journal, alerts, watchlist or settings found in this file. Nothing was changed.',true);
    for(const k of ['journal','alerts','watchlist']) if(k in obj&&!Array.isArray(obj[k])) return msg('Corrupt backup: "'+k+'" must be a list. Nothing was changed.',true);
    cand=sanitizeCandidate(obj);
  }
  const d=describeRestore(cand,mode);
  if(!d.jNew.length&&!d.aNew.length&&!d.wNew.length&&mode==='merge') return msg('Nothing new to import: every entry already exists.',false);
  const cloud=user?'\n\nYou are logged in: restored data will be uploaded to your cloud copy on the next sync.':'';
  const head=mode==='replace'?'REPLACE all current journal, alerts, watchlist and settings on this device with the file contents?':'MERGE: add only the new entries from this file and keep everything you already have?';
  if(!confirm(head+'\n\n'+d.text+(cand.skipped?`\nSkipped invalid CSV rows: ${cand.skipped}`:'')+cloud)) return msg('Cancelled. Nothing was changed.',false);
  if(mode==='replace'&&user&&!confirm('This overwrites your CLOUD data with the file on the next sync. Continue?')) return msg('Cancelled. Nothing was changed.',false);
  const snap={journal,alerts,watchlist,settings,at:Date.now()}; try{ localStorage.setItem('ctb-prerestore',JSON.stringify(snap)); }catch(e){}
  if(mode==='replace'){ const keepEx=settings.exchange; journal=cand.journal; alerts=cand.alerts; watchlist=cand.watchlist.length?cand.watchlist:watchlist; settings={...settings,...cand.settings,exchange:keepEx}; }
  else{
    const ids=new Set(journal.map(t=>String(t.id))); let bump=Date.now();
    d.jNew.forEach(t=>{ const r={...t}; while(ids.has(String(r.id))) r.id=++bump; ids.add(String(r.id)); journal.push(r); });
    alerts=alerts.concat(d.aNew); watchlist=[...new Set([...watchlist,...d.wNew])].slice(0,50);
  }
  sanitizeState(); persist(); applyState();
  msg(`Restored (${mode}). Journal +${mode==='replace'?cand.journal.length:d.jNew.length}, alerts +${mode==='replace'?cand.alerts.length:d.aNew.length}. You can undo this once.`,false);
}
function restoreUndo(){
  let snap=null; try{ snap=JSON.parse(localStorage.getItem('ctb-prerestore')||'null'); }catch(e){}
  const m=(t,bad)=>{ const e=$('restore-msg'); if(e){ e.textContent=t; e.className='small '+(bad?'red':'green'); } };
  if(!snap) return m('No restore to undo.',true);
  if(!confirm('Undo the last restore and go back to the data you had before it?'+(user?'\n\nThis will also sync to your cloud copy.':''))) return;
  journal=snap.journal||[]; alerts=snap.alerts||[]; watchlist=snap.watchlist||[...defaultPairs]; settings={...settings,...(snap.settings||{})};
  sanitizeState(); persist(); applyState(); try{ localStorage.removeItem('ctb-prerestore'); }catch(e){} m('Undone: previous data restored.',false);
}
function setupBackup(){
  const on=(id,f)=>{ const e=$(id); if(e) e.addEventListener('click',f); };
  on('backup-export',exportBackup); on('journal-export-2',()=>{ const b=$('journal-export'); if(b) b.click(); }); on('restore-run',restoreRun); on('restore-undo',restoreUndo);
}

// ======================= Cloud sync reliability (whole-document backend: merge instead of overwrite) =======================
const hashStr=s=>{ let x=2166136261; for(let i=0;i<s.length;i++){ x^=s.charCodeAt(i); x=Math.imul(x,16777619); } return (x>>>0).toString(36)+'.'+s.length; };
const stateHash=()=>hashStr(JSON.stringify({journal,watchlist,alerts,settings}));
let cloudVer=null, lastPushedHash=null;
const syncKey=k=>'ctb-'+k+'-'+(user?user.id:'');
function loadSyncMeta(){ try{ cloudVer=localStorage.getItem(syncKey('cloudver')); lastPushedHash=localStorage.getItem(syncKey('pushed')); }catch(e){ cloudVer=null; lastPushedHash=null; } }
function saveSyncMeta(){ try{ if(cloudVer) localStorage.setItem(syncKey('cloudver'),cloudVer); if(lastPushedHash) localStorage.setItem(syncKey('pushed'),lastPushedHash); localStorage.removeItem(syncKey('dirty')); }catch(e){} }
function mergeFromCloud(data){   // union by id: nothing local and nothing from the other device is lost (deletions made elsewhere can come back; documented)
  const before=journal.length+alerts.length+watchlist.length;
  journal=byId(data.journal||[],journal); alerts=byId(data.alerts||[],alerts); watchlist=[...new Set([...(data.watchlist||[]),...watchlist])];
  sanitizeState(); return Math.max(0,journal.length+alerts.length+watchlist.length-before);
}

// ---- Position alerts & exposure (Phase 5): derived ONLY from positions the exchange just returned; nothing is simulated ----
let posPrev=null, posPrevCtx=''; const slNear=new Set();
function pushAlertLog(msg){ try{ notify(msg); }catch(e){} alertLog.unshift({t:Date.now(),m:msg}); alertLog=alertLog.slice(0,20); try{ localStorage.setItem('ctb-alertlog',JSON.stringify(alertLog)); }catch(e){} try{ renderAlerts(); renderDashSummary(); }catch(e){} }
function checkPositionAlerts(list,ctx){
  const enabled=settings.posAlerts!==false;
  if(enabled&&posPrev&&posPrevCtx===ctx){
    list.forEach(p=>{ if(!posPrev.has(p.key)) pushAlertLog(`Position opened: ${p.symbol} ${p.side} ${p.qty}`); });
    posPrev.forEach((p,k)=>{ if(!list.some(x=>x.key===k)){ pushAlertLog(`Position closed: ${p.symbol} ${p.side} (last unrealized ${p.pnl>=0?'+':'-'}$${Math.abs(p.pnl).toFixed(2)})`); slNear.delete(k); } });
  }
  if(enabled) list.forEach(p=>{
    if(!(p.sl>0)) return; const dist=Math.abs(p.entry-p.sl), toSl=p.side==='long'?p.mark-p.sl:p.sl-p.mark;
    if(dist>0&&toSl>0&&toSl/dist<=0.2){ if(!slNear.has(p.key)){ slNear.add(p.key); pushAlertLog(`Near stop loss: ${p.symbol} ${p.side}, ${(toSl/p.mark*100).toFixed(2)}% from SL`); } }
    else if(toSl/dist>0.35) slNear.delete(p.key);
  });
  posPrev=new Map(list.map(p=>[p.key,p])); posPrevCtx=ctx;
}
function renderExposure(){
  const el=$('tr-exposure'); if(!el) return; const ps=overlayPositions||[];
  if(!ps.length){ el.textContent='Exposure: no open positions.'; return; }
  const notional=p=>p.qty*(p.mark>0?p.mark:p.entry), L=ps.filter(p=>p.side==='long').reduce((s,p)=>s+notional(p),0), S=ps.filter(p=>p.side==='short').reduce((s,p)=>s+notional(p),0), tot=L+S;
  const bal=effectiveBalance(), mgn=ps.every(p=>p.lev>0)?ps.reduce((s,p)=>s+notional(p)/p.lev,0):null, f=n=>'$'+n.toLocaleString('en-US',{maximumFractionDigits:0});
  el.textContent=`Exposure ${f(tot)}${bal>0?' ('+(tot/bal).toFixed(2)+'× balance)':''} · Long ${f(L)} / Short ${f(S)}${mgn!==null?' · Est. margin '+f(mgn):' · margin unknown (leverage not reported for every position)'}`;
}

// ======================= SMC Sequence Scanner -> Trade Panel (fills the ticket only; the user still presses Place Order) =======================
const ATB_MAX_SCAN_AGE_MS=15*60*1000, ATB_MAX_DRIFT_R=0.5;
let atbLoaded=null;                                   // {symbol,side,sl,tp,exchange,at} while the ticket holds an ATB setup
const atbActive=()=>!!atbLoaded&&atbLoaded.symbol===selectedSymbol&&atbLoaded.exchange===EX&&atbLoaded.side===$('calc-side').value&&atbLoaded.sl===String($('calc-sl').value)&&atbLoaded.tp===String($('calc-tp').value);
function renderAtbBanner(){
  let b=$('tr-atb-banner'); const tp=$('trade-panel'); if(!tp) return;
  if(!atbActive()){ if(b) b.remove(); return; }
  if(!b){ b=document.createElement('div'); b.id='tr-atb-banner'; b.className='notice'; tp.insertBefore(b,tp.children[1]||null); }
  const live=trEnv()==='live';
  b.className=live?'warning':'notice';
  b.textContent=`SMC Sequence setup loaded: ${atbLoaded.exchange.toUpperCase()} ${atbLoaded.symbol} ${atbLoaded.side.toUpperCase()} · SL ${atbLoaded.sl} · TP ${atbLoaded.tp}. Nothing has been sent. Review size and risk, then press Place Order.${live?' LIVE = real money: a confirmation will be required.':''}`;
}
// A fresh single-symbol price straight from the exchange (shared limiter). The cached ticker can be ~30 s old when the WebSocket is down: never size/validate a real order on that.
async function freshPrice(sym){
  try{
    const run=async()=>{ const ctrl=new AbortController(), tm=setTimeout(()=>ctrl.abort(),6000);
      try{ const url=EX==='bybit'?`https://api.bybit.com/v5/market/tickers?category=linear&symbol=${encodeURIComponent(sym)}`:`https://fapi.binance.com/fapi/v1/ticker/price?symbol=${encodeURIComponent(sym)}`;
        const r=await fetch(url,{signal:ctrl.signal}); if(!r.ok){ const e=new Error('HTTP '+r.status); e.status=r.status; throw e; } const j=await r.json();
        const p=EX==='bybit'?+(j&&j.result&&j.result.list&&j.result.list[0]&&j.result.list[0].lastPrice):+(j&&j.price); return p>0?p:0;
      } finally { clearTimeout(tm); } };
    return await (mdClient?mdClient.limited(EX,1,run):run());
  }catch(e){ return 0; }
}
async function atbLoadTicket(s){
  const fail=m=>({ok:false,message:m});
  if(!s||typeof s!=='object') return fail('Invalid setup.');
  const sym=String(s.symbol||'').toUpperCase(); if(!/^[A-Z0-9]{2,20}USDT$/.test(sym)) return fail('Unsupported symbol (USDT perpetuals only).');
  const exKey=s.exchange==='BYBIT'?'bybit':s.exchange==='BINANCE'?'binance':''; if(!exKey) return fail('Unknown exchange.');
  const side=s.side==='LONG'?'long':s.side==='SHORT'?'short':''; if(!side) return fail('Unknown side.');
  const sl=+s.sl, tp=+s.tp, entry=+s.entry; if(!(sl>0&&tp>0&&entry>0)||entry===sl) return fail('The setup has no valid Entry / SL / TP.');
  if(s.state!=='VALID SETUP') return fail('Only a VALID SETUP can be sent to the Trade Panel.');
  const age=Date.now()-Date.parse(s.updatedAt||''); if(!Number.isFinite(age)||age>ATB_MAX_SCAN_AGE_MS) return fail(`This scan is ${Number.isFinite(age)?Math.round(age/60000)+' min':'of unknown age'} old (limit 15 min). Press Scan Now and use a fresh setup.`);
  if(exKey!==EX){
    if(!confirm(`This setup is on ${exKey==='bybit'?'Bybit':'Binance'} but CTB is set to ${EXCH[EX].name}.\nSwitch CTB to ${exKey==='bybit'?'Bybit':'Binance'}? (Market data, positions and the Trade Panel will switch; the environment resets to the safe default.)`)) return fail('Cancelled. Nothing was changed.');
    switchExchange(exKey); const sel=$('ex-select'); if(sel) sel.value=EX;
  }
  selectSymbol(sym);
  const P=await freshPrice(sym);
  if(!(P>0)) return fail('Could not read a fresh live price for '+sym+' from the exchange. Nothing was loaded. Try again.');
  if(side==='long'?!(sl<P&&P<tp):!(tp<P&&P<sl)) return fail(`Price ${fmtPrice(P)} is already beyond the setup's SL or TP. Setup is no longer valid.`);
  const drift=Math.abs(P-entry)/Math.abs(entry-sl); if(drift>ATB_MAX_DRIFT_R) return fail(`Price has moved ${drift.toFixed(2)}R away from the setup entry (limit ${ATB_MAX_DRIFT_R}R). The setup is probably stale. Rescan.`);
  const rrNow=Math.abs(tp-P)/Math.abs(P-sl);
  $('calc-side').value=side; $('calc-entry').value=roundPx(P); $('calc-sl').value=String(sl); $('calc-tp').value=String(tp);   // SL/TP are the setup's own structural levels, not recomputed
  tkLast=null;                                                                                                              // ticket treats this as a structure-based SL (never re-priced)
  atbLoaded={symbol:sym,side,sl:String(sl),tp:String(tp),exchange:EX,at:Date.now()};
  calcRisk(); showTradePreview(); tkRefresh(); renderAtbBanner();
  if(access&&access.canTrade){ goPanel('trade-panel'); return {ok:true,message:`Loaded into the Trade Panel (${EXCH[EX].name} · ${trEnv().toUpperCase()}). R:R from current price ${rrNow.toFixed(2)}. Nothing was sent.`}; }
  goPanel('calculator'); return {ok:true,message:'Loaded into the Calculator. The Trade Panel needs login and admin approval. Nothing was sent.'};
}
function setupWorkspaces(){
  const mk=(cls,list)=>list.map(w=>`<button type="button" class="${cls}" data-wsbtn="${w.id}" title="${safe(w.bn)}"><span class="ni">${w.ic}</span><span class="nt">${safe(w.bn)}</span></button>`).join('');
  $('ws-nav').innerHTML=mk('wsb',WS);
  $('ws-bar').innerHTML=mk('wsbb',WS.filter(w=>WS_BAR_PRIMARY.includes(w.id)))+'<button type="button" class="wsbb-more" id="ws-more" title="More"><span class="ni">☰</span><span class="nt">More</span></button>';
  $('ws-more').addEventListener('click',()=>{ const sb=document.querySelector('.sidebar'); if(sb) sb.classList.toggle('open'); });
  [$('ws-nav'),$('ws-bar')].forEach(box=>box.addEventListener('click',e=>{
    const b=e.target.closest&&e.target.closest('[data-wsbtn]'); if(!b) return;
    applyWorkspace(b.dataset.wsbtn,true); const sb=document.querySelector('.sidebar'); if(sb) sb.classList.remove('open');
  }));
  $('ws-chips').addEventListener('click',e=>{ const b=e.target.closest&&e.target.closest('[data-goto]'); if(b) goPanel(b.dataset.goto); });
  setupCollapsible();
  let saved='dashboard'; try{ saved=localStorage.getItem('ctb-ws')||'dashboard'; }catch(e){}
  applyWorkspace(saved,false);
}

function setupNav(){
  document.querySelectorAll('.nav').forEach(b=>{
    const sp=b.querySelector('span'), t=sp.textContent.trim(), i=t.indexOf(' '), ic=i>0?t.slice(0,i):t.slice(0,1), rest=i>0?t.slice(i+1):'';
    b.title=rest||t; sp.innerHTML='<span class="ni"></span> <span class="nt"></span>'; sp.querySelector('.ni').textContent=ic; sp.querySelector('.nt').textContent=rest;
  });
  const lay=document.querySelector('.layout'), sb=document.querySelector('.sidebar'), mob=()=>window.matchMedia('(max-width:1100px)').matches;
  try{ if(localStorage.getItem('ctb-rail')==='1') lay.classList.add('rail'); }catch(e){}
  $('nav-toggle').addEventListener('click',()=>{ if(mob()) sb.classList.toggle('open'); else { lay.classList.toggle('rail'); try{ localStorage.setItem('ctb-rail',lay.classList.contains('rail')?'1':'0'); }catch(e){} } });
  sb.addEventListener('click',e=>{ if(mob()&&e.target.closest('.nav')) sb.classList.remove('open'); });
}
function setupAlerts(){
  updateAlertForm(); $('alert-type').addEventListener('change',updateAlertForm);
  $('alert-sound').checked=settings.sound!==false; $('alert-sound').addEventListener('change',e=>{ settings.sound=e.target.checked; persist(); });
  $('alert-test').addEventListener('click',()=>notify('🔔 টেস্ট অ্যালার্ট: সব ঠিক আছে'));
  $('alert-notif').addEventListener('click',async()=>{
    if(!('Notification' in window)) return toast('এই ব্রাউজারে নোটিফিকেশন সাপোর্ট নেই।');
    const p=await Notification.requestPermission(); toast(p==='granted'?'নোটিফিকেশন চালু হয়েছে।':'নোটিফিকেশন অনুমতি দেওয়া হয়নি।');
  });
  $('alert-add').addEventListener('click',()=>{
    const type=$('alert-type').value, cond=$('alert-condition').value, raw=$('alert-price').value, v=+raw;
    if(!['ema','smc','fib','signal'].includes(type)){ if(raw===''||!Number.isFinite(v)) return toast('সঠিক মান দিন।'); if(type==='price'&&!(v>0)) return toast('সঠিক প্রাইস দিন।'); if(type==='rsi'&&(v<=0||v>=100)) return toast('RSI মান ০–১০০ এর মধ্যে দিন।'); }
    alerts.push({id:Date.now(),symbol:selectedSymbol,ex:EX,type,condition:cond,value:['ema','smc','fib','signal'].includes(type)?0:v,tf:$('alert-tf').value,repeat:$('alert-repeat').checked,enabled:true,triggered:false});
    persist(); renderAlerts(); $('alert-price').value=''; toast('অ্যালার্ট তৈরি হয়েছে: '+alertText(alerts[alerts.length-1]));
  });
}

/* ---------- MTF / SMC / Funding ---------- */
async function runMTF(){
  const sym=normSymbol($('mtf-symbol').value), tfs=['5m','15m','1h','4h'], g=++mtfGen;
  tfs.forEach(tf=>{$('mtf-'+tf).textContent='যাচাই…'; $('mtf-'+tf).className='';});
  const res=await Promise.all(tfs.map(async tf=>{
    try{
      const closes=(await klines(sym,tf,100)).slice(0,-1).map(c=>+c[4]);   // CLOSED candles only (forming candle dropped)
      const s=CTB.mtfBias(closes); if(!s) throw new Error('few candles');
      if(g!==mtfGen) return 'Stale';
      const el=$('mtf-'+tf); el.textContent=s; el.className=s==='Bullish'?'green':s==='Bearish'?'red':'muted'; return s;
    }catch(e){ $('mtf-'+tf).textContent='Error'; return 'Error'; }
  }));
  if(g!==mtfGen) return lastMTF;
  const bu=res.filter(x=>x==='Bullish').length, be=res.filter(x=>x==='Bearish').length, el=$('mtf-summary');
  if(bu===4){el.textContent='শক্তিশালী কনফ্লুয়েন্স: সব টাইমফ্রেম বুলিশ!'; el.className='notice green';}
  else if(be===4){el.textContent='শক্তিশালী কনফ্লুয়েন্স: সব টাইমফ্রেম বেয়ারিশ!'; el.className='notice red';}
  else {el.textContent=`মিশ্র ট্রেন্ড (${bu} Bullish, ${be} Bearish)। সাবধানে ট্রেড করুন।`; el.className='notice';}
  const badTf=x=>x==='Error'||x==='Stale';
  lastMTF={t:Date.now(),sym,bu,be,partial:res.some(badTf),per:Object.fromEntries(tfs.map((t,i)=>[t,badTf(res[i])?'Neutral':res[i]]))}; return lastMTF;
}
function liqVolHtml(a){
  if(!a.liq||!a.vol) return '<br><span class="muted">Liquidity/Volume: ডেটা কম</span>'; const f=fmtPrice, l=a.liq, v=a.vol;
  const sw=l.sweeps.length?l.sweeps.map(s=>`${s.bias==='bear'?'🔴':'🟢'} ${s.type} sweep $${f(s.level)} (${s.ago===0?'শেষ ক্যান্ডেলে':s.ago+' ক্যান্ডেল আগে'}, উইক ${s.wick.toFixed(2)}%)`).join('<br>'):'নেই';
  const tt=l.turtle?`${l.turtle.dir==='bear'?'🔴 Short':'🟢 Long'} জোন · ব্যর্থ ব্রেক $${f(l.turtle.level)}`:'নেই';
  const as=l.asia?`$${f(l.asia.lo)} – $${f(l.asia.hi)} · স্যুইপ: ${l.asia.sweep==='high'?'🔴 উপরে':l.asia.sweep==='low'?'🟢 নিচে':'এখনও নেই'}`:'প্রযোজ্য নয়';
  const vt=v.ratio===null?'ডেটা নেই':`×${v.ratio.toFixed(1)} গড়ের ${v.spike?'🔥 Spike':'(সাধারণ)'}`;
  return `<br><b>Liquidity:</b> BSL $${f(l.bsl)} | SSL $${f(l.ssl)}<br><b>Sweep:</b> ${sw}<br><b>Turtle Soup:</b> ${tt}<br><b>Asia রেঞ্জ:</b> ${as}<br><b>Volume:</b> ${vt}`;
}
function renderFib(){
  const o=$('fib-output'); if(!o) return; const a=lastSMC;
  if(!a||a.sym!==selectedSymbol){ o.textContent='অপেক্ষমাণ…'; return; }
  if(!a.fib){ o.textContent='পর্যাপ্ত swing ডেটা নেই।'; return; }
  const f=a.fib, t=tickers.get(selectedSymbol), price=t?t.lastPrice:a.last, st=fibStateF?fibStateF(f,price):null;
  const rows=[0.382,0.5,0.618,0.786].map(r=>`<tr><td>${r}</td><td>$${fmtPrice(fibPxF(f,r))}</td></tr>`).join('')+[1.272,1.618].map(r=>`<tr><td>Extension ${r}</td><td>$${fmtPrice(fibExtF(f,r))}</td></tr>`).join('');
  o.innerHTML=`<b>${safe(a.sym)} (${safe(a.tf)})</b> · Leg: <b class="${f.bull?'green':'red'}">${f.bull?'Bullish':'Bearish'}</b><br>Swing High $${fmtPrice(f.hi)} · Low $${fmtPrice(f.lo)}<br>এখন $${fmtPrice(price)}${st?` · রিট্রেসমেন্ট ${(st.r*100).toFixed(1)}% · <b class="${st.fav?'green':'yellow'}">${st.zone}</b>`:''}<div class="table-wrap"><table><thead><tr><th>Level</th><th>Price</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}
async function runFibScan(){
  const out=$('fib-scan-out'), tf=selectedInterval, syms=[...new Set([...watchlist,...defaultPairs])].slice(0,15), rows=[];
  out.innerHTML='<div class="empty">স্ক্যান চলছে…</div>';
  if(!smcF){ out.innerHTML='<div class="empty">analysis.js লোড হয়নি।</div>'; return; }
  for(let i=0;i<syms.length;i+=5){
    await Promise.all(syms.slice(i,i+5).map(async s=>{ try{ const a=smcF(await klines(s,tf,200)); if(!a.fib) return; const t=tickers.get(s), st=fibStateF(a.fib,t?t.lastPrice:a.last); if(st.fav) rows.push({s,bull:a.fib.bull,st}); }catch(e){} }));
  }
  out.innerHTML=rows.map(x=>`<button class="mini" data-symbol="${safe(x.s)}"><strong>${safe(x.s.replace('USDT','/USDT'))}</strong><div class="${x.bull?'green':'red'} small">${x.bull?'Long':'Short'} জোন</div><div class="small muted">${x.st.zone}</div></button>`).join('')||`<div class="empty">${safe(tf)}-এ কোনো OTE জোনে নেই।</div>`;
}
async function runSMC(){
  const sym=normSymbol($('smc-auto-symbol').value), tf=$('smc-auto-tf').value, out=$('smc-auto-output'), g=++smcGen;
  out.textContent='বিশ্লেষণ চলছে…'; out.className='notice';
  if(!smcF){ out.textContent='analysis.js লোড হয়নি।'; return; }
  try{
    const a=smcF(await klines(sym,tf,300)); if(g!==smcGen) return; lastSMC={sym,tf,...a}; renderFib(); const f=fmtPrice;
    out.innerHTML=`<b>${safe(sym)} (${safe(tf)})</b><br><b>Structure:</b> ${a.trend>0?'Bullish':a.trend<0?'Bearish':'Range'}<br><b>Event:</b> ${a.event}<br><b>Swing High:</b> $${f(a.sh)} | <b>Low:</b> $${f(a.sl)}<br><b>Order Block:</b> ${a.ob?`${a.ob.dir==='bull'?'Bullish':'Bearish'} $${f(a.ob.lo)} – $${f(a.ob.hi)}`:'নেই'}<br><b>FVG:</b> ${a.fvgs.length?a.fvgs.map(g=>`${g.dir==='bull'?'🟢':'🔴'} $${f(g.lo)}–$${f(g.hi)}`).join(' | '):'নেই'}`;
    out.innerHTML+=liqVolHtml(a);
    out.className='notice '+(a.event.startsWith('Bullish')?'green':a.event.startsWith('Bearish')?'red':'');
  }catch(e){ out.textContent='ডেটা ফেচ ব্যর্থ।'; lastSMC=null; }
}
async function fundingData(sym,ex){
  const o={rate:NaN,hours:8,next:NaN,mark:NaN,oiCoin:NaN,oiUsd:NaN,oi1h:NaN,oi24h:NaN,ratio:NaN,longPct:NaN,shortPct:NaN}, s=encodeURIComponent(sym);
  const j=async u=>{const r=await fetch(u); if(!r.ok) throw 0; return r.json();};
  if(ex==='bybit'){
    const B='https://api.bybit.com/v5/market/';
    const [tk,hi,ls]=await Promise.allSettled([j(B+'tickers?category=linear&symbol='+s),j(B+'open-interest?category=linear&symbol='+s+'&intervalTime=1h&limit=25'),j(B+'account-ratio?category=linear&symbol='+s+'&period=1h&limit=1')]);
    if(tk.status==='fulfilled'&&tk.value.retCode===0&&tk.value.result.list[0]){ const d=tk.value.result.list[0]; o.rate=+d.fundingRate*100; o.hours=+d.fundingIntervalHour||8; o.next=+d.nextFundingTime; o.mark=+d.markPrice; o.oiCoin=+d.openInterest; o.oiUsd=+d.openInterestValue; }
    if(hi.status==='fulfilled'&&hi.value.retCode===0){ const L=hi.value.result.list, v=x=>+x.openInterest; if(L.length>2){ o.oi1h=(v(L[0])/v(L[1])-1)*100; o.oi24h=(v(L[0])/v(L[L.length-1])-1)*100; } }
    if(ls.status==='fulfilled'&&ls.value.retCode===0&&ls.value.result.list[0]){ const d=ls.value.result.list[0]; o.longPct=+d.buyRatio*100; o.shortPct=+d.sellRatio*100; o.ratio=+d.buyRatio/+d.sellRatio; }
    return o;
  }
  const B='https://fapi.binance.com';
  const [pi,oi,hi,ls]=await Promise.allSettled([j(B+'/fapi/v1/premiumIndex?symbol='+s),j(B+'/fapi/v1/openInterest?symbol='+s),j(B+'/futures/data/openInterestHist?symbol='+s+'&period=1h&limit=25'),j(B+'/futures/data/globalLongShortAccountRatio?symbol='+s+'&period=1h&limit=1')]);
  if(pi.status==='fulfilled'){ const d=pi.value; o.rate=+d.lastFundingRate*100; o.next=+d.nextFundingTime; o.mark=+d.markPrice; }
  if(oi.status==='fulfilled'&&Number.isFinite(o.mark)){ o.oiCoin=+oi.value.openInterest; o.oiUsd=o.oiCoin*o.mark; }
  if(hi.status==='fulfilled'&&hi.value.length>2){ const h=hi.value, v=x=>+x.sumOpenInterestValue, l=v(h[h.length-1]); o.oi1h=(l/v(h[h.length-2])-1)*100; o.oi24h=(l/v(h[0])-1)*100; }
  if(ls.status==='fulfilled'&&ls.value[0]){ const d=ls.value[0]; o.ratio=+d.longShortRatio; o.longPct=+d.longAccount*100; o.shortPct=+d.shortAccount*100; }
  return o;
}
async function runFunding(){
  const sym=selectedSymbol, ex=EX, o={sym,ex,rate:NaN,oi1h:NaN,oi24h:NaN};
  let d=null; try{ d=await fundingData(sym,ex); }catch(e){}
  if(sym!==selectedSymbol||ex!==EX) return;
  d=d||{}; const set=(id,t,c='')=>{const e=$(id); if(e){e.textContent=t; e.className=c;}}, hrs=d.hours||8;
  if(Number.isFinite(d.rate)){
    o.rate=CTB.fundingFromRaw(d.rate,hrs).rate;
    set('fund-rate',d.rate.toFixed(4)+'%',Math.abs(o.rate)>0.05?'yellow':'');
    set('fund-note',(d.rate>0?'লং → শর্টকে ফি':d.rate<0?'শর্ট → লংকে ফি':'')+(hrs!==8?' · প্রতি '+hrs+' ঘণ্টা':''),'small muted');
    const ms=d.next-Date.now(); set('fund-next',Number.isFinite(ms)?`${Math.max(0,Math.floor(ms/3.6e6))}h ${Math.max(0,Math.floor(ms%3.6e6/6e4))}m`:'—');
    set('fund-mark',Number.isFinite(d.mark)?'$'+fmtPrice(d.mark):'—');
  } else ['fund-rate','fund-next','fund-mark'].forEach(i=>set(i,'—'));
  if(Number.isFinite(d.oiUsd)){ set('oi-usd','$'+(d.oiUsd/1e6).toFixed(1)+'M'); set('oi-coin',d.oiCoin.toLocaleString()+' coin','small muted'); } else set('oi-usd','—');
  const cl=v=>Number.isFinite(v)?(v>=0?'green':'red'):''; o.oi1h=d.oi1h; o.oi24h=d.oi24h;
  set('oi-1h',Number.isFinite(o.oi1h)?fmtPct(o.oi1h):'—',cl(o.oi1h)); set('oi-24h',Number.isFinite(o.oi24h)?fmtPct(o.oi24h):'—',cl(o.oi24h));
  if(Number.isFinite(d.ratio)){ set('ls-ratio',d.ratio.toFixed(2)); set('ls-note',`Long ${d.longPct.toFixed(1)}% / Short ${d.shortPct.toFixed(1)}%`,'small muted'); } else set('ls-ratio','—');
  o.t=Date.now(); lastFund=o; return o;
}

/* ---------- Signal HTML ---------- */
const SIG = CTB.SIG || {minReady:70,minWatch:50,minRR:1.5,minSlPct:0.3,maxSlPct:8,nearPct:0.4,conflict:8};
const SIG_MAX = CTB.SIG_MAX || {mtf:20,ema:15,smc:20,liq:15,vol:10,entry:10,rr:10};
function signalHtml(s){
  const f=fmtPrice, col=s.status==='READY'?'green':s.status==='WATCH'?'yellow':'muted', dcol=s.dir==='LONG'?'green':s.dir==='SHORT'?'red':'muted';
  const lbl={mtf:'Multi-TF Trend',ema:'EMA Confluence',smc:'SMC Structure',liq:'Liquidity',vol:'Volume/Momentum',entry:'Entry Quality',rr:'Risk/Reward'};
  const best=s.dir==='SHORT'?s.short:s.long;
  let h=`<div class="scenario" style="margin-top:12px;border-top:3px solid var(--yellow)"><h3 style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap"><span>🎯 Signal Engine v1</span><span class="${col}">${safe(s.status)}${s.dir?' · <b class="'+dcol+'">'+safe(s.dir)+'</b>':''}</span></h3>`;
  h+=`<div class="small muted">LONG ${s.long.score}/100 · SHORT ${s.short.score}/100</div><div style="height:8px;border-radius:5px;background:var(--line);margin:6px 0 10px;overflow:hidden"><div style="height:100%;width:${Math.max(0,Math.min(100,s.score))}%;background:var(--${s.status==='READY'?'green':'yellow'})"></div></div>`;
  h+=`<b>স্কোর ${s.score}/100</b> (${safe(s.dir||'কোনো দিক নেই')}): `+Object.keys(lbl).map(k=>`${lbl[k]} ${best.parts[k]}/${SIG_MAX[k]}`).join(' · ');
  if(s.plan){ const p=s.plan;
    h+=`<p style="margin:10px 0 4px"><b>Entry Zone:</b> $${f(p.zone.lo)} – $${f(p.zone.hi)} <span class="muted">(${safe(p.zone.src)})</span><br><b>Entry:</b> $${f(p.entry)} · <b>SL:</b> $${f(p.sl)} <span class="muted">(${p.slPct.toFixed(2)}%)</span><br><b>TP1:</b> $${f(p.tps[0])} (${p.rr[0].toFixed(1)}R) · <b>TP2:</b> $${f(p.tps[1])} (${p.rr[1].toFixed(1)}R) · <b>TP3:</b> $${f(p.tps[2])} (${p.rr[2].toFixed(1)}R)</p>`;
  } else h+='<p class="muted" style="margin:10px 0 4px">কোনো স্পষ্ট সেটআপ বা দিক নেই।</p>';
  h+='<div class="small" style="margin:6px 0"><b>Risk Gate:</b><br>'+s.gate.checks.map(c=>`${c.ok?'✅':'❌'} ${safe(c.t)}`).join('<br>')+'</div>';
  if(s.notes.length) h+='<div class="small yellow" style="margin:6px 0">'+s.notes.map(safe).join('<br>')+'</div>';
  if(s.invalidation) h+=`<div class="small muted" style="margin:6px 0"><b>বাতিলের শর্ত:</b> ${safe(s.invalidation)}</div>`;
  if(s.plan) h+=`<button class="${s.dir==='LONG'?'button-primary':'button-danger'}" data-send="${s.dir==='LONG'?'long':'short'}" data-sl="${s.plan.sl}" data-entry="${s.plan.entry}" data-tp="${s.plan.tps[1]}" style="font-size:11px;padding:4px 8px;margin-top:4px">Send to Calculator ↗ (TP2)</button> <button class="${s.dir==='LONG'?'button-primary':'button-danger'}" data-sig-trade="${s.dir==='LONG'?'long':'short'}" data-sl="${s.plan.sl}" data-entry="${s.plan.entry}" data-tp="${s.plan.tps[1]}" style="font-size:11px;padding:4px 8px;margin-top:4px">⚡ Trade Panel</button>`;
  h+='<div class="notice">স্কোর নিয়মভিত্তিক, জয়ের সম্ভাবনা নয়।</div></div>';
  return h;
}
async function buildAI(){
  const symbol=normSymbol($('ai-symbol').value||selectedSymbol), tf=$('ai-timeframe').value, notes=$('ai-notes').value.trim();
  $('ai-output').innerHTML='<div class="warning">স্ক্যান চলছে…</div>';
  const stale=o=>!o||o.sym!==symbol||Date.now()-(o.t||0)>30000;   // MTF/Funding re-fetched on every run (same as Autopilot)
  if(stale(lastMTF)) await runMTF();
  if(stale(lastFund)) await runFunding();
  let price=tickers.has(symbol)?tickers.get(symbol).lastPrice:0, sup=+$('ai-support').value, res=+$('ai-resistance').value;
  let rr=50,e9=NaN,e21=NaN,e50=NaN,e200=NaN,candles=null,R=null;
  try{
    const c=await klines(symbol,tf,300), hi=c.map(x=>+x[2]), lo=c.map(x=>+x[3]), cl=c.map(x=>+x[4]);
    if(!(price>0)) $('ai-price').value=cl[cl.length-1];
    candles=c; price=cl[cl.length-1];   // SAME price as Autopilot: current candle's close from the same fetch
    if(!(sup>0)){sup=Math.min(...lo.slice(-50)); $('ai-support').value=sup;}
    if(!(res>0)){res=Math.max(...hi.slice(-50)); $('ai-resistance').value=res;}
    const clc=cl.slice(0,-1);   // closed candles only (same as backtest / worker)
    rr=calcRSI(clc); e9=calcEMA(clc,9); e21=calcEMA(clc,21); e50=calcEMA(clc,50); e200=calcEMA(clc,200);
  }catch(e){}
  if(!(price>0)){ $('ai-output').innerHTML='<div class="warning">প্রাইস পাওয়া যায়নি।</div>'; return; }
  if(symbol!==selectedSymbol||tf!==selectedInterval) return;
  const mt=lastMTF&&lastMTF.sym===symbol?lastMTF:null, fu=lastFund&&lastFund.sym===symbol?lastFund:null;
  const minScore=+($('ap-minscore')&&$('ap-minscore').value)||65;   // SAME Min Score as Autopilot
  if(CTB.runSignal&&candles){
    const ltfTf=(CTB.LTF_MAP||{})[tf]||'', ltfOn=!!settings.ltfConfirm; let ltf=null;
    if(ltfOn&&ltfTf){ try{ ltf=await klines(symbol,ltfTf,200); }catch(e){ ltf=null; } if(symbol!==selectedSymbol||tf!==selectedInterval) return; }
    try{ R=CTB.runSignal({symbol,tf,candles,mtf:mt,fund:fu,ltfConfirm:ltfOn,ltfTf,ltf,minScore}); }catch(e){ R={error:e.message}; }
  }
  const sm=R&&R.smc?{sym:symbol,tf,...R.smc}:null;   // same SMC as the signal card
  const trend=price>e9&&e9>e21?'Bullish':price<e9&&e9<e21?'Bearish':'Mixed';
  const rsiTxt=rr>70?'Overbought ⚠️':rr<30?'Oversold 🟢':'Neutral';
  let score=0; const why=[]; const add=(v,t)=>{score+=v; why.push(`${v>0?'+':''}${v} · ${t}`);};
  if(trend==='Bullish') add(1,'EMA বুলিশ'); else if(trend==='Bearish') add(-1,'EMA বেয়ারিশ');
  if(rr>70) add(-0.5,'RSI OB'); else if(rr<30) add(0.5,'RSI OS');
  if(mt&&mt.bu!==mt.be) add((mt.bu-mt.be)/2,`MTF: ${mt.bu} Bullish / ${mt.be} Bearish`);
  if(sm){ if(sm.event.startsWith('Bullish')) add(1.5,'SMC '+sm.event); else if(sm.event.startsWith('Bearish')) add(-1.5,'SMC '+sm.event); if(sm.trend) add(sm.trend*0.5,'Structure'); }
  if(sm&&sm.fib&&fibStateF){ const st=fibStateF(sm.fib,price); if(st.fav) add(sm.fib.bull?1:-1,`Fib ${st.zone}`); }
  if(fu&&Number.isFinite(fu.rate)){ if(fu.rate>0.05) add(-0.5,'Funding উচ্চ'); else if(fu.rate<-0.05) add(0.5,'Funding নেগেটিভ'); }
  const bias=score>=2?'Bullish':score<=-2?'Bearish':'Neutral';
  const hasS=sup>0&&sup<price, hasR=res>price, ob=sm&&sm.ob;
  const bSL=ob&&ob.dir==='bull'&&ob.lo<price?ob.lo*0.998:hasS?sup*0.99:price*0.985, bTP=hasR?res:price*1.02;
  const sSL=ob&&ob.dir==='bear'&&ob.hi>price?ob.hi*1.002:hasR?res*1.01:price*1.015, sTP=hasS?sup:price*0.98;
  $('ai-output').innerHTML=`
<p><strong>${safe(symbol)} (${safe(tf)}) Master Scan</strong> · Price: $${fmtPrice(price)}</p>
<div class="cards" style="margin-bottom:12px">
<div class="result"><span>Overall Bias (${score>0?'+':''}${score})</span><b class="${bias==='Bullish'?'green':bias==='Bearish'?'red':''}">${bias}</b></div>
<div class="result"><span>RSI (14)</span><b>${rr.toFixed(1)} (${rsiTxt})</b></div>
<div class="result"><span>Support / Resistance</span><b>${fmtPrice(sup)} / ${fmtPrice(res)}</b></div>
<div class="result"><span>SMC</span><b>${sm?safe(sm.event):'—'}</b></div>
</div>
<div class="notice" style="margin:0 0 10px">${why.join('<br>')||'কোনো স্পষ্ট সংকেত নেই'}</div>
<div class="scenario-grid">
<div class="scenario bull"><h3 class="green">Bullish Setup</h3><p><b>SL:</b> $${fmtPrice(bSL)} | <b>TP:</b> $${fmtPrice(bTP)}</p><button class="button-primary" data-send="long" data-sl="${bSL}" data-entry="${price}" data-tp="${bTP}" style="font-size:11px;padding:4px 8px">Send to Calculator ↗</button></div>
<div class="scenario bear"><h3 class="red">Bearish Setup</h3><p><b>SL:</b> $${fmtPrice(sSL)} | <b>TP:</b> $${fmtPrice(sTP)}</p><button class="button-danger" data-send="short" data-sl="${sSL}" data-entry="${price}" data-tp="${sTP}" style="font-size:11px;padding:4px 8px">Send to Calculator ↗</button></div>
</div>
<div class="notice"><b>EMA 9:</b> $${fmtPrice(e9)} | <b>EMA 21:</b> $${fmtPrice(e21)} | <b>EMA 50:</b> $${fmtPrice(e50)}${notes?'<br>Notes: '+safe(notes):''}${sm&&sm.fib?`<br><b>OTE:</b> $${fmtPrice(fibPxF(sm.fib,0.618))} – $${fmtPrice(fibPxF(sm.fib,0.786))}`:''}</div>`;
  if(R&&R.sig){ try{ $('ai-output').innerHTML+=signalHtml({...R.sig,status:R.sig.finalStatus}); } catch(e){ $('ai-output').innerHTML+='<div class="warning">Signal Engine: '+safe(e.message)+'</div>'; } }
  else if(R&&R.error) $('ai-output').innerHTML+='<div class="warning">Signal Engine: '+safe(R.error)+'</div>';
}

/* ---------- Calculator ---------- */
let lastCalc=null;
const rawNum=n=>String(+Number(n).toFixed(8));
function copyText(t){
  const ok=()=>toast('কপি হয়েছে: '+(t.length>60?t.slice(0,57)+'…':t.replace(/\n/g,' | ')));
  const legacy=()=>{ try{ const ta=document.createElement('textarea'); ta.value=t; ta.setAttribute('readonly',''); ta.style.cssText='position:fixed;top:0;left:0;opacity:0'; document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0,t.length); const r=document.execCommand('copy'); ta.remove(); r?ok():toast('কপি হয়নি'); }catch(e){ toast('কপি হয়নি'); } };
  if(navigator.clipboard&&navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(ok,legacy); else legacy();
}
function calcValue(k){ const c=lastCalc; if(!c) return null; return {entry:rawNum(c.entry),sl:rawNum(c.sl),tp:c.tp?rawNum(c.tp):'',size:c.size.toFixed(4),risk:c.risk.toFixed(2),value:c.value.toFixed(2),margin:c.margin.toFixed(2)}[k]; }
function calcSummary(){ const c=lastCalc; if(!c) return ''; return `${c.symbol} · ${c.side==='long'?'Long':'Short'}\nEntry: ${rawNum(c.entry)}\nSL: ${rawNum(c.sl)}\nTP: ${c.tp?rawNum(c.tp):'—'}\nSize: ${c.size.toFixed(4)}\nValue: $${c.value.toFixed(2)} | Margin: $${c.margin.toFixed(2)} (${c.lev}x)\nRisk: $${c.risk.toFixed(2)} | R:R ${c.rr===null?'—':'1:'+c.rr.toFixed(2)} | Fees ≈ $${c.fees.toFixed(2)}`; }
function updateCalcChips(){ const box=$('calc-chips'); if(!box) return; if(!lastCalc){ box.innerHTML=''; return; } const items=[['size','Size'],['entry','Entry'],['sl','SL'],['tp','TP']].filter(([k])=>calcValue(k)); box.innerHTML=items.map(([k,l])=>`<button data-copy="${k}">📋 ${l} ${safe(calcValue(k))}</button>`).join(''); }
function setupCalcCopy(){
  document.addEventListener('click',e=>{ const el=e.target.closest('[data-copy]'); if(!el) return; if(!lastCalc) return toast('আগে Calculate চাপুন।'); const v=calcValue(el.dataset.copy); if(v) copyText(v); });
  $('calc-copy').addEventListener('click',()=>{ if(!lastCalc) return toast('আগে Calculate চাপুন।'); copyText(calcSummary()); });
}
// ---- cost-aware trade plan: costs in R, net R:R, break-even win rate, liquidation distance ----
const MMR=0.005;   // approximate maintenance-margin rate (really depends on the symbol and position tier)
function planMetrics(p){
  const dist=Math.abs(p.entry-p.sl), risk=p.bal*p.rp/100, size=risk/dist, value=size*p.entry, mmr=p.mmr!==undefined?p.mmr:MMR;
  const costUsd=value*(p.fee+p.slip)/100*2, costR=costUsd/risk, costPct=(p.fee+p.slip)*2;
  const rr=p.tp>0?Math.abs(p.tp-p.entry)/dist:null;
  const netRR=rr===null?null:(rr-costR)/(1+costR), beWin=rr===null?null:(1+costR)/(rr+1)*100, beNoCost=rr===null?null:100/(rr+1);
  const liqFrac=1/Math.max(1,p.lev)-mmr, slFrac=dist/p.entry;
  const liqPrice=liqFrac>0?(p.side==='long'?p.entry*(1-liqFrac):p.entry*(1+liqFrac)):null;
  const ratio=liqFrac>0?slFrac/liqFrac:Infinity;
  return {risk,size,value,costUsd,costR,costPct,rr,netRR,beWin,beNoCost,liqPrice,liqDistPct:liqFrac*100,slPct:slFrac*100,ratio,liqLevel:ratio>=1?'danger':ratio>=0.8?'warn':'ok'};
}
function renderCalcPlan(pm){
  const el=$('calc-plan'); if(!el) return;
  if(!pm){ el.className='notice'; el.textContent=''; return; }
  const L=[`খরচ: ফি+স্লিপেজ (আসা-যাওয়া) ≈ ${fmtMoney(pm.costUsd)} = ঝুঁকির ${(pm.costR*100).toFixed(0)}% (${pm.costR.toFixed(2)}R)`];
  if(pm.rr!==null) L.push(`R:R 1:${pm.rr.toFixed(2)} → খরচের পর নেট 1:${pm.netRR.toFixed(2)}। লাভে থাকতে Win rate ≥ ${pm.beWin.toFixed(0)}% লাগবে (খরচ ছাড়া ${pm.beNoCost.toFixed(0)}%)`);
  L.push(pm.liqPrice===null?'লিকুইডেশন হিসাব করা যায়নি (লিভারেজ খুব বেশি)':`আনুমানিক লিকুইডেশন ${fmtPrice(pm.liqPrice)} (${pm.liqDistPct.toFixed(2)}% দূরে); SL ${pm.slPct.toFixed(2)}% দূরে (এক্সচেঞ্জের আসল মান আলাদা হতে পারে)`);
  const bad=[];
  if(pm.liqLevel==='danger') bad.push('🔴 SL লিকুইডেশনের পরে বা সমান দূরত্বে: SL ধরার আগেই লিকুইডেশন হতে পারে। লিভারেজ কমান।');
  else if(pm.liqLevel==='warn') bad.push('⚠️ SL লিকুইডেশনের খুব কাছে (দূরত্বের ৮০%-এর বেশি)। লিভারেজ কমান।');
  if(pm.costR>0.15) bad.push(`⚠️ খরচ ${pm.costR.toFixed(2)}R: আমাদের ব্যাকটেস্টে এই মাত্রার খরচ ছোট-স্টপ ট্রেডের লাভ খেয়ে ফেলেছে। স্টপ বড় করুন বা লিমিট অর্ডার ভাবুন।`);
  el.className=bad.length?'warning':'notice'; el.innerHTML=L.concat(bad).map(safe).join('<br>');
}
function calcRisk(){
  renderCalcWarnings(); renderCalcPlan(null);
  const bal=+$('calc-balance').value, rp=+$('calc-risk').value, entry=+$('calc-entry').value, sl=+$('calc-sl').value, tp=+$('calc-tp').value, lev=+$('calc-leverage').value||1, fee=+$('calc-fee').value||0, side=$('calc-side').value, msg=$('calc-message');
  const err=t=>{msg.textContent=t; msg.className='notice red'; if(typeof tkRefresh==='function') tkRefresh();};
  if(!(bal>0&&rp>0&&entry>0&&sl>0&&entry!==sl)) return err('সঠিক তথ্য দিন।');
  if((side==='long'&&sl>=entry)||(side==='short'&&sl<=entry)) return err('SL এর দিক ভুল (Long এ নিচে, Short এ উপরে)।');
  const risk=bal*rp/100, dist=Math.abs(entry-sl), size=risk/dist, value=size*entry, fees=value*fee/100*2, margin=value/Math.max(1,lev);
  const rr=tp>0?Math.abs(tp-entry)/dist:null;
  $('res-risk').textContent=fmtMoney(risk); $('res-size').textContent=size.toFixed(4); $('res-val').textContent=fmtMoney(value);
  $('res-margin').textContent=fmtMoney(margin); $('res-fees').textContent=fmtMoney(fees); $('res-rr').textContent=rr===null?'TP দিন':'1 : '+rr.toFixed(2);
  const slip=Math.max(0,+$('calc-slip').value||0), pm=planMetrics({side,entry,sl,tp,lev,bal,rp,fee,slip});
  $('res-costr').textContent=`${pm.costR.toFixed(2)}R (${pm.costPct.toFixed(2)}%)`; $('res-netrr').textContent=pm.netRR===null?'TP দিন':'1 : '+pm.netRR.toFixed(2); $('res-be').textContent=pm.beWin===null?'TP দিন':pm.beWin.toFixed(0)+'%'; renderCalcPlan(pm);
  lastCalc={symbol:selectedSymbol,side,entry,sl,tp:tp>0?tp:0,lev,risk,size,value,margin,fees,rr}; updateCalcChips();
  msg.textContent=margin>bal?'⚠️ মার্জিন > ব্যালেন্স!':'হিসাব সফল।'; msg.className='notice'+(margin>bal?' red':'');
  if(typeof showTradePreview==='function') showTradePreview();
  if(typeof tkRefresh==='function') tkRefresh();
}
function updateKillZones(){
  const n=new Date(), g=(n.getUTCHours()+4)%24, m=g*60+n.getUTCMinutes(), hm=x=>`${Math.floor(x/60)}h ${x%60}m`;
  const S=[['sess-asia',180,720,'Active','Closed'],['sess-london',660,900,'Kill Zone 🔥','Inactive'],['sess-ny',960,1200,'Kill Zone 🔥','Inactive']];
  const active=[];
  S.forEach(([id,a,b,on,off])=>{ const act=m>=a&&m<b, el=$(id); if(!el) return; el.textContent=act?`${on} · শেষ ${hm(b-m)}`:`${off} · শুরু ${hm((a-m+1440)%1440)}`; el.className=act?'green':'muted'; if(act) active.push(id.replace('sess-','')); });
  const now=$('sess-now'); if(now) now.textContent=`ওমান (GST): ${String(g).padStart(2,'0')}:${String(n.getUTCMinutes()).padStart(2,'0')} · সক্রিয়: ${active.length?active.join(' + ').toUpperCase():'কোনো সেশন নয়'}`;
}
function applyTheme(){ document.documentElement.dataset.theme=settings.theme; const m=document.querySelector('meta[name=theme-color]'); if(m) m.content=settings.theme==='light'?'#f4f5f7':'#0b0e11'; if(window.CTBPos) CTBPos.setTheme(settings.theme); }

/* ---------- AUTOPILOT ---------- */
let apWorker=null, apTimer=null, apRunning=false, apRoundActive=false;
let apResults=new Map(), apPending=new Set(), apStats={scanned:0,ready:0,errors:0};
let apInFlight=0, apQueue=[], apRoundStarted=0, apRoundId='';
const apNotified = new Set();

function apSymbolPool(){
  const mode=$('ap-pool').value;
  if(mode==='watchlist') return [...new Set([...watchlist])];
  if(mode==='default') return [...defaultPairs];
  const topN=mode==='top20'?20:50;
  const rows=[...tickers.values()].filter(t=>t.symbol.endsWith('USDT')&&Number.isFinite(t.quoteVolume)).sort((a,b)=>b.quoteVolume-a.quoteVolume).slice(0,topN).map(t=>t.symbol);
  return rows.length?rows:[...defaultPairs];
}
const AP_WORKER_URLS=['./analysis.worker.js'];   // file is analysis.worker.js (renamed from 'analysis worker.js'); if it cannot load we fall back to the main thread
let apWorkerIdx=0;
function ensureApWorker(){
  if(apWorker) return apWorker;
  while(apWorkerIdx<AP_WORKER_URLS.length){
    try{
      const w=new Worker(AP_WORKER_URLS[apWorkerIdx]);
      w.onmessage=onApResult; w.onerror=ev=>onApWorkerError(w,ev);
      apWorker=w; return w;
    }catch(e){ console.error('worker init',AP_WORKER_URLS[apWorkerIdx],e); apWorkerIdx++; }
  }
  return null;
}
// A missing/blocked worker file does NOT throw in the constructor — it only fires 'error' later.
// Without this handler the round just hung until the 5-minute guard.
function onApWorkerError(w,ev){
  if(w!==apWorker) return;
  console.error('Autopilot worker failed:',AP_WORKER_URLS[apWorkerIdx],ev&&ev.message);
  try{ w.terminate(); }catch(e){}
  apWorker=null; apWorkerIdx++;
  if(apRoundActive){ apRoundActive=false; apQueue=[]; apPending.clear(); apInFlight=0; apRunOnce(); }  // retry: next file name, else main thread
}
function onApResult(ev){
  const r=ev.data||{};
  // ignore results from previous rounds (timeout / restart / stop) BEFORE touching any counter
  if(apRoundId && r.roundId && r.roundId !== apRoundId) return;
  if(!apRoundActive) return; // round cancelled/stopped — discard
  apPending.delete(r.id); apInFlight=Math.max(0,apInFlight-1);
  apStats.scanned++;
  if(!r.ok){ apStats.errors++; }
  else if(r.dir&&(r.status==='READY'||r.status==='WATCH')){
    apResults.set(r.symbol,r);
    if(r.status==='READY'){ apStats.ready++; pushSignalAlert(r); }
  }
  else apResults.delete(r.symbol);
  renderApResults(); updateApProgress();
  dispatchAp();
  if(apRoundActive && apInFlight===0 && apQueue.length===0 && apPending.size===0){
    apRoundActive=false; apRoundDone();
  }
}
function dispatchAp(){
  const CONC=4;
  while(apInFlight<CONC&&apQueue.length){
    const job=apQueue.shift(); apInFlight++; apPending.add(job.id);
    apWorker.postMessage(job);
  }
}
function updateApProgress(){
  const el=$('ap-progress'); if(el) el.textContent=`Scanned ${apStats.scanned} · READY ${apStats.ready} · Errors ${apStats.errors} · In-flight ${apInFlight} · Queued ${apQueue.length}`;
}
async function apRunOnce(){
  if(!window.CTB||!window.CTB.computeSignal){ toast('analysis.js লোড হয়নি'); return; }
  if(apRoundActive){ toast('আগের round এখনো চলছে'); return; }
  const w=ensureApWorker();
  if(!w){ toast('Worker নেই, মেইন থ্রেডে চলবে'); return apRunOnceMain(); }
  const tf=$('ap-tf').value, pool=apSymbolPool(), minScore=+$('ap-minscore').value||65;
  apRoundId = 'r'+Date.now()+'-'+Math.random().toString(36).slice(2,8);
  apStats={scanned:0,ready:0,errors:0}; apResults.clear(); apPending.clear(); apInFlight=0; apRoundStarted=Date.now(); apRoundActive=true;
  $('ap-table').innerHTML='<tr><td colspan="9" class="empty">স্ক্যান চলছে…</td></tr>';
  apQueue=pool.map((s,i)=>({id:s+'|'+tf+'|'+apRoundId+'-'+i,symbol:s,tf,ex:EX,roundId:apRoundId,minScore:minScore,ltfConfirm:!!settings.ltfConfirm}));
  $('ap-status').textContent='Running…';
  dispatchAp(); updateApProgress();
  const guard=setInterval(()=>{
    if(!apRoundActive){ clearInterval(guard); return; }
    if(Date.now()-apRoundStarted>300000){ clearInterval(guard); apQueue=[]; apInFlight=0; apPending.clear(); apRoundActive=false; apRoundDone(); }
  }, 5000);
}
async function apMtfMain(sym){
  const tfs=['5m','15m','1h','4h'], res=await Promise.allSettled(tfs.map(tf=>klines(sym,tf,100))), per={}; let partial=false;
  tfs.forEach((tf,i)=>{
    const r=res[i]; if(r.status!=='fulfilled'){ per[tf]='Neutral'; partial=true; return; }
    const cl=r.value.slice(0,-1).map(c=>+c[4]), b=CTB.mtfBias(cl);   // CLOSED candles only
    if(!b){ per[tf]='Neutral'; partial=true; return; }
    per[tf]=b;
  });
  return {per,sym,partial};
}
async function apRunOnceMain(){
  if(apRoundActive) return;
  apRoundActive=true;
  const tf=$('ap-tf').value, pool=apSymbolPool(), minScore=+$('ap-minscore').value||65;
  apRoundId = 'r'+Date.now()+'-m';
  apStats={scanned:0,ready:0,errors:0}; apResults.clear();
  for(const s of pool){
    try{
      const raw=await klines(s,tf,300), mtf=await apMtfMain(s), ltfTf=(CTB.LTF_MAP||{})[tf]||'', ltfOn=!!settings.ltfConfirm;
      let ltf=null; if(ltfOn&&ltfTf){ try{ ltf=await klines(s,ltfTf,200); }catch(e){ ltf=null; } }
      let fund=null; try{ const d=await fundingData(s,EX); if(Number.isFinite(d.rate)){ fund=CTB.fundingFromRaw(d.rate,d.hours||8); } }catch(e){}
      const R=CTB.runSignal({symbol:s,tf,candles:raw,mtf,fund,ltfConfirm:ltfOn,ltfTf,ltf,minScore});   // identical to the worker and Master AI
      const sig=R.sig, status=sig.finalStatus, smc=R.smc, price=R.price;
      apStats.scanned++; if(status==='READY'){ apStats.ready++; pushSignalAlert({symbol:s,tf,price,score:sig.score,dir:sig.dir,plan:sig.plan}); }
      if(sig.dir&&(status==='READY'||status==='WATCH')){ apResults.set(s,{symbol:s,tf,price,score:sig.score,dir:sig.dir,status,plan:sig.plan,event:smc.event}); }
    }catch(e){ apStats.errors++; }
    renderApResults(); updateApProgress();
    await new Promise(r=>setTimeout(r,300));
  }
  apRoundActive=false; apRoundDone();
}
function apRoundDone(){
  renderApResults();
  $('ap-status').textContent='Round done · '+new Date().toLocaleTimeString();
  const ready=[...apResults.values()].filter(r=>r.status==='READY');
  if(ready.length) notify('🎯 READY: '+ready.slice(0,3).map(r=>`${r.symbol} ${r.dir} ${r.score}`).join(' · '));
  if(apRunning) scheduleNextAp();
}
function scheduleNextAp(){
  clearTimeout(apTimer);
  if(!apRunning) return;
  apTimer=setTimeout(()=>{ if(document.hidden){ scheduleNextAp(); } else apRunOnce(); }, apDelayMs());
}
// "ক্যান্ডেল বন্ধের পরে": next scan 4 seconds after the next candle of the chosen timeframe closes (a new READY can only appear after a candle closes)
function apDelayMs(){
  const v=$('ap-interval').value;
  if(v!=='close') return (+v||5)*60000;
  const ms={'5m':300000,'15m':900000,'1h':3600000,'4h':14400000}[$('ap-tf').value]||900000, now=Date.now();
  return ms-(now%ms)+4000;
}
// FIX: Autopilot READY → Smart Alerts auto-push (30min dedupe)
function pushSignalAlert(r){
  const key = r.symbol+'|'+r.tf+'|'+r.dir+'|READY';
  if(apNotified.has(key)) return;
  alerts.forEach(normAlert);
  const dir=(r.dir||'').toLowerCase(), detail=`${r.dir} score ${r.score} @ $${fmtPrice(r.price||0)}`;
  // 1) alerts the user created with type "Autopilot" (these were never evaluated anywhere before)
  const mine=alerts.filter(a=>a.type==='signal'&&a.enabled&&!a.triggered&&a.symbol===r.symbol&&(a.ex||'binance')===EX&&(a.condition==='ready'||a.condition===dir));
  // 2) otherwise the optional auto-notify. Not stored in `alerts` any more: every READY hit used to add a
  //    permanent 'repeat' alert (unbounded growth in localStorage + cloud sync + the alerts list).
  if(!mine.length && settings.apAutoAlert === false) return;
  apNotified.add(key);
  setTimeout(()=>apNotified.delete(key), 30*60000);
  if(mine.length) mine.forEach(a=>fireAlert(a,detail));
  else fireAlert({symbol:r.symbol,ex:EX,type:'signal',condition:dir,tf:r.tf,repeat:true}, detail);
}
function renderApResults(){
  const rows=[...apResults.values()].sort((a,b)=>b.score-a.score);
  if(!rows.length){ $('ap-table').innerHTML='<tr><td colspan="9" class="empty">কোনো সিগন্যাল নেই।</td></tr>'; $('ap-ready').innerHTML=''; return; }
  $('ap-table').innerHTML=rows.map(r=>{
    const plan=r.plan||{}, f=fmtPrice, dcol=r.dir==='LONG'?'green':r.dir==='SHORT'?'red':'muted', scol=r.status==='READY'?'green':'yellow';
    const zone=plan.zone?`$${f(plan.zone.lo)} – $${f(plan.zone.hi)}`:'—';
    return `<tr><td><button data-symbol="${safe(r.symbol)}" style="padding:0;border:0;background:none;font-weight:700">${safe(r.symbol.replace('USDT','/USDT'))}</button></td><td class="${dcol}">${safe(r.dir||'—')}</td><td>${r.score}</td><td class="${scol}">${safe(r.status)}</td><td>${zone}</td><td>$${f(plan.sl)}</td><td>$${f(plan.tps&&plan.tps[1])}</td><td>1:${plan.rr?plan.rr[1].toFixed(2):'—'}</td><td><button data-send="${r.dir==='LONG'?'long':'short'}" data-sl="${plan.sl}" data-entry="${plan.entry}" data-tp="${plan.tps&&plan.tps[1]}" style="font-size:11px;padding:3px 7px">Calc ↗</button> <button data-ap-trade="${safe(r.symbol)}" style="font-size:11px;padding:3px 7px">⚡</button></td></tr>`;
  }).join('');
  $('ap-ready').innerHTML=rows.filter(r=>r.status==='READY').slice(0,8).map(r=>`<div class="mini"><button data-symbol="${safe(r.symbol)}" style="padding:0;border:0;background:none;text-align:left;width:100%"><strong>${safe(r.symbol.replace('USDT','/USDT'))}</strong><div class="${r.dir==='LONG'?'green':'red'} small">${safe(r.dir)} · ${r.score}</div><div class="small muted">${safe(r.event||'')}</div></button><button data-ap-trade="${safe(r.symbol)}" class="${r.dir==='LONG'?'button-primary':'button-danger'}" style="font-size:11px;padding:4px 8px;margin-top:6px">⚡ Trade</button></div>`).join('');
}
let apWake=null;
async function apKeepAwake(on){   // keeps the phone screen on so the browser is not suspended while Autopilot runs
  try{
    if(on){ if('wakeLock' in navigator&&!apWake){ apWake=await navigator.wakeLock.request('screen'); apWake.addEventListener('release',()=>{ apWake=null; }); } }
    else if(apWake){ const w=apWake; apWake=null; await w.release(); }
  }catch(e){ apWake=null; }
}
function setupAutopilot(){
  if(!$('ap-start')) return;
  $('ap-start').addEventListener('click',()=>{ apRunning=true; $('ap-start').disabled=true; $('ap-stop').disabled=false; if($('ap-wake').checked) apKeepAwake(true); apRunOnce(); });
  $('ap-stop').addEventListener('click',()=>{ apRunning=false; apRoundActive=false; clearTimeout(apTimer); apKeepAwake(false); $('ap-start').disabled=false; $('ap-stop').disabled=true; $('ap-status').textContent='Stopped'; });
  $('ap-once').addEventListener('click',()=>{ apRunning=false; apKeepAwake(false); apRunOnce(); });
  if($('ap-wake')) $('ap-wake').addEventListener('change',e=>{ if(apRunning) apKeepAwake(e.target.checked); });
  document.addEventListener('visibilitychange',()=>{ if(!document.hidden&&apRunning){ if($('ap-wake').checked) apKeepAwake(true); clearTimeout(apTimer); apRunOnce(); } });
  const tg = $('ap-auto-alert');
  if(tg){ tg.checked = settings.apAutoAlert !== false; tg.addEventListener('change', e => { settings.apAutoAlert = e.target.checked; persist(); }); }
}

/* ---------- BACKTEST ---------- */
let btLast=null;
function setupBacktest(){
  if(!$('bt-run')) return;
  if($('bt-batch')) $('bt-batch').addEventListener('click',runBtBatch);
  if($('bt-lab')) $('bt-lab').addEventListener('click',runStrategyLab);
  if($('bt-csv')) $('bt-csv').addEventListener('click',exportBtSamples);
  $('bt-run').addEventListener('click',async()=>{
    const sym=normSymbol($('bt-symbol').value), tf=$('bt-tf').value, mode=$('bt-entry').value;
    const num=(id,d)=>{ const v=parseFloat($(id).value); return Number.isFinite(v)?v:d; };
    const lim=Math.min(10000,Math.max(250,num('bt-limit',1000)));
    const risk=num('bt-risk',1), fee=num('bt-fee',0.05), bal=num('bt-balance',1000), minscore=num('bt-minscore',55), lev=Math.max(1,num('bt-lev',10)), exitMode=$('bt-exit').value, wantDiag=$('bt-diag').checked;
    if(!(risk>0)||!(bal>0)||fee<0){ $('bt-status').textContent='ইনপুট ঠিক করুন (ঝুঁকি ও ব্যালেন্স ০-র বেশি হতে হবে)'; return; }
    $('bt-status').textContent='ডেটা লোড হচ্ছে…'; $('bt-kpi').innerHTML=''; $('bt-trades').innerHTML='<tr><td colspan="9" class="empty">চলছে…</td></tr>';
    try{
      const raw=(await klinesPaged(sym,tf,lim,EX,num('bt-shift',0))).slice(0,-1);   // drop the still-forming candle
      if(!window.Backtest||!window.Backtest.runBacktest){ $('bt-status').textContent='backtest.js লোড হয়নি'; return; }
      $('bt-status').textContent='হিসাব চলছে…';
      const ctxNotes=[]; let ctx=null; const useCtx=!$('bt-realctx')||$('bt-realctx').checked;
      if(useCtx){ $('bt-status').textContent='HTF / funding ডেটা লোড হচ্ছে…'; try{ ctx=await btContext(sym,tf,raw,ctxNotes); }catch(e){ ctxNotes.push('context load failed → approximation'); } }
      $('bt-status').textContent='হিসাব চলছে…';
      const res=window.Backtest.runBacktest(raw,{tf,symbol:sym,entryMode:mode,riskPct:risk,feePct:fee,balance:bal,minScore:minscore,exitMode,leverage:lev,diag:wantDiag,slippagePct:num('bt-slip',0.02),ctx,ltfConfirm:!!settings.ltfConfirm});
      res.ctxNotes=ctxNotes;
      if(res.error){ $('bt-status').textContent=res.error; return; }
      btLast=res;
      $('bt-status').textContent=`${res.trades.length} trade · শেষ ব্যালেন্স ${fmtMoney(res.stats.finalBalance)} · Inputs: HTF ${res.context&&res.context.htfReal.length?'real('+res.context.htfReal.join(',')+')':'approx'} · LTF ${res.context&&res.context.ltf?'real':'off'} · Funding ${res.context&&res.context.funding?'real':'neutral'}${res.ctxNotes&&res.ctxNotes.length?' · ⚠ '+res.ctxNotes.join('; '):''}`;
      const kpi=(l,v,c)=>{c=c||'';return `<div class="result"><span>${l}</span><b class="${c}">${v}</b></div>`;};
      $('bt-kpi').innerHTML=
        kpi('Trades',res.stats.n)+
        kpi('Win Rate',res.stats.winRate.toFixed(1)+'%',res.stats.winRate>=50?'green':'red')+
        kpi('Total P&L',fmtMoney(res.stats.totalPnl),res.stats.totalPnl>=0?'green':'red')+
        kpi('Profit Factor',Number.isFinite(res.stats.profitFactor)?res.stats.profitFactor.toFixed(2):'∞',res.stats.profitFactor>=1.5?'green':res.stats.profitFactor>=1?'yellow':'red')+
        kpi('Expectancy',fmtMoney(res.stats.expectancy),res.stats.expectancy>=0?'green':'red')+
        kpi('Max DD',fmtMoney(res.stats.maxDD)+' ('+res.stats.maxDDpct.toFixed(1)+'%)','red')+
        kpi('Loss Streak',res.stats.maxLossStreak)+
        kpi('Avg R',res.stats.avgR.toFixed(2),res.stats.avgR>=0?'green':'red')+
        kpi('Exit',res.stats.exitMode==='single'?'Single TP2':'TP1+BE')+
        kpi('Skipped (margin)',res.stats.skipped.margin);
      drawEquity(res.equity, bal); renderBtDiag(res.diag);
      $('bt-trades').innerHTML=res.trades.slice(-100).map((t,i)=>`<tr><td>${i+1}</td><td class="${t.side==='LONG'?'green':'red'}">${t.side}</td><td>$${fmtPrice(t.entry)}</td><td>$${fmtPrice(t.exit)}</td><td>$${fmtPrice(t.sl)}</td><td>$${fmtPrice(t.tp1)}</td><td>$${fmtPrice(t.tp2)}</td><td>${fmtMoney(t.fees)}</td><td class="${t.pnl>=0?'green':'red'}">${fmtMoney(t.pnl)}</td></tr>`).join('')||'<tr><td colspan="9" class="empty">কোনো trade নেই</td></tr>';
    }catch(e){ $('bt-status').textContent='ব্যর্থ: '+e.message; }
  });
  $('bt-export').addEventListener('click',()=>{
    if(!btLast||!btLast.trades.length) return toast('আগে backtest চালান।');
    const rows=[['EntryTime','ExitTime','Side','Entry','Exit','SL','TP1','TP2','TP3','Qty','Fees','PnL','Score']].concat(btLast.trades.map(t=>[new Date(t.entryTime).toISOString(),new Date(t.exitTime).toISOString(),t.side,t.entry,t.exit,t.sl,t.tp1,t.tp2,t.tp3,t.qty.toFixed(6),t.fees.toFixed(4),t.pnl.toFixed(4),t.score]));
    download('backtest-'+Date.now()+'.csv','\ufeff'+rows.map(r=>r.map(csvCell).join(',')).join('\n'),'text/csv;charset=utf-8');
  });
}
function renderBtDiag(d){
  const box=$('bt-diag-out'); if(!box) return;
  if(!d||!d.n){ box.innerHTML=''; return; }
  const R=x=>!Number.isFinite(x)?'<span class="muted">—</span>':`<span class="${x>=0?'green':'red'}">${x>=0?'+':''}${x.toFixed(2)}R</span>`;
  const g=(n,html)=>n<30?`<span class="muted">${html} (n=${n}, কম)</span>`:html;
  const sc=d.byScore.filter(b=>b.n>0).map(b=>`<tr><td>${safe(b.label)}</td><td>${b.n}</td><td>${b.winRate.toFixed(0)}%</td><td>${g(b.n,R(b.avgR))}</td><td>${g(b.edgeN,R(b.edge))}</td></tr>`).join('');
  const gt=d.byGate.filter(x=>x.passN&&x.failN).map(x=>{ const df=x.passEdge-x.failEdge; return `<tr><td>${safe(x.gate)}</td><td>${g(x.passEdgeN,R(x.passEdge))} <span class="small muted">n=${x.passN} · গড় ${x.passAvgR.toFixed(2)}R</span></td><td>${g(x.failEdgeN,R(x.failEdge))} <span class="small muted">n=${x.failN} · গড় ${x.failAvgR.toFixed(2)}R</span></td><td class="${df>=0?'green':'red'}">${Number.isFinite(df)?(df>=0?'✓ +':'✗ ')+df.toFixed(2)+'R':'—'}</td></tr>`; }).join('');
  const hi=d.byScore.filter(b=>parseInt(b.label)>=60), lo=d.byScore.filter(b=>parseInt(b.label)<60);
  const w=a=>{ const ok=a.filter(b=>b.edgeN>0&&Number.isFinite(b.edge)); const n=ok.reduce((s,b)=>s+b.edgeN,0); return {n,r:n?ok.reduce((s,b)=>s+b.edge*b.edgeN,0)/n:0}; }, H=w(hi), L=w(lo);   // buckets with no usable edge (NaN) must not poison the weighted mean
  const hv=d.byHalf||[], h1=hv[0], h2=hv[1], bothHalves=h1&&h2&&h1.edgeN>=50&&h2.edgeN>=50;
  const v1=d.edgeN>=100?(d.edge>0.05?(bothHalves?((h1.edge>0&&h2.edge>0)?'✅ সিগন্যালের দিক উল্টো দিকের চেয়ে ভালো, আর সময়ের দুই অর্ধেই ধনাত্মক।':'⚠️ edge ধনাত্মক, কিন্তু সময়ের একটা অর্ধে ঋণাত্মক — স্থায়ী প্রমাণ নয়।'):'✅ সিগন্যালের দিক উল্টো দিকের চেয়ে ভালো (সময়-ভাগ করার নমুনা কম)।'):'⚠️ সিগন্যালের দিক উল্টো দিকের চেয়ে বিশেষ ভালো নয় — বাজারের গতিমুখ বাদ দিলে edge দেখা যাচ্ছে না।'):'ℹ️ edge বিচারের জন্য নমুনা কম (১০০+ দরকার)।';
  const fee=Number.isFinite(d.avgFeeR)?`ফি-র গড় খরচ −${d.avgFeeR.toFixed(2)}R (ফি-র আগে গড় ${R(d.avgR+d.avgFeeR)})`:'';
  const hf=bothHalves?`সময়-ভাগ: প্রথমার্ধ edge ${R(h1.edge)} (n=${h1.edgeN}) · দ্বিতীয়ার্ধ ${R(h2.edge)} (n=${h2.edgeN})`:'';
  const v2=(H.n>=30&&L.n>=30)?(H.r>L.r+0.05?'✅ উঁচু স্কোর (≥60) নিচু স্কোরের চেয়ে ভালো edge দিয়েছে।':'⚠️ উঁচু স্কোর (≥60) নিচু স্কোরের চেয়ে ভালো edge দেয়নি — স্কোর আলাদা করতে পারছে না।'):'ℹ️ উঁচু/নিচু স্কোর তুলনার নমুনা কম (প্রতি দলে ৩০+ দরকার)।';
  const hr=(d.byHtf||[]).filter(x=>x.n>0).map(x=>`<tr><td>${safe(x.label)}${x.single?' <span class="small muted">(drift সহ)</span>':''}</td><td>${x.n}</td><td>${g(x.n,R(x.avgR))}</td><td>${g(x.edgeN,R(x.edge))}</td></tr>`).join('');
  const ht=hr?`<div class="table-wrap" style="margin-top:10px"><table><thead><tr><th>HTF অবস্থান (সিগন্যালের দিকের তুলনায়)</th><th>নমুনা</th><th>গড় R</th><th>Edge</th></tr></thead><tbody>${hr}</tbody></table></div>`:'';
  const sr=(d.bySubset||[]).filter(x=>x.n>0).map(x=>`<tr><td>${safe(x.label)}</td><td>${x.n}</td><td>${g(x.n,R(x.avgR))}</td><td>${g(x.edgeN,R(x.edge))}</td><td>${R(x.h1)} / ${R(x.h2)}</td></tr>`).join('');
  const st2=sr?`<div class="table-wrap" style="margin-top:10px"><table><thead><tr><th>পূর্ব-নির্ধারিত উপসেট</th><th>নমুনা</th><th>নেট R</th><th>Edge (সমতুল্য)</th><th>অর্ধ১ / অর্ধ২</th></tr></thead><tbody>${sr}</tbody></table></div><div class="small muted">এই উপসেটগুলো আগে থেকে ঠিক করা (ফল দেখে বাছা নয়)। একই উপসেট ১৫m, ১h ও ৪h-এ ধারাবাহিকভাবে নেট R ধনাত্মক হলে তবেই গুরুত্ব দিন।</div>`:'';
  const dr=d.byDir.map(x=>`${x.dir} ${R(x.avgR)} (দিকভিত্তিক edge ${R(x.edge)}, n=${x.n})`).join(' · ');
  box.innerHTML=`<div class="scenario dg"><h3>🔬 Signal Quality Diagnostics</h3><div class="small muted">${d.n} নমুনা (পাশাপাশি ক্যান্ডেলের নমুনা কিছুটা পরস্পর-নির্ভর) · গড় ${R(d.avgR)} · Win ${d.winRate.toFixed(0)}% · <b>Edge (drift-মুক্ত) ${R(d.edge)}</b> <span class="small">(সরল গড় ${R(d.edgePooled)})</span> · ${dr} · ফি সহ, 1R = SL দূরত্ব<br>${fee}${hf?' · '+hf:''}</div><p>${v1}<br>${v2}</p><div class="table-wrap"><table><thead><tr><th>Score</th><th>Samples</th><th>Win</th><th>Avg R</th><th>Edge</th></tr></thead><tbody>${sc}</tbody></table></div><div class="table-wrap" style="margin-top:10px"><table><thead><tr><th>Gate</th><th>পাস করলে (edge)</th><th>ফেইল করলে (edge)</th><th>পার্থক্য</th></tr></thead><tbody>${gt}</tbody></table></div>${ht}${st2}<div class="notice"><b>Edge (drift-মুক্ত)</b> = লং-সিগন্যালের edge ও শর্ট-সিগন্যালের edge সমান ওজনে গড় করা (edge = সিগন্যালের ট্রেডের R − একই entry-তে উল্টো দিকের আয়না-ট্রেডের R)। এতে বাজার ওপরে/নিচে যাওয়া নিজে থেকেই কেটে যায়, লং-শর্ট সংখ্যা অসম হলেও। শূন্য মানে দিক-বাছাইয়ে কোনো সুবিধা নেই। <b>দিকভিত্তিক edge-এ বাজারের গতিমুখ মিশে থাকে</b>, ওটা সিদ্ধান্তের জন্য নয়। একাধিক কয়েন/টাইমফ্রেমে চালান।</div></div>`;
}
let btBatchSamples=[];
function exportBtSamples(){
  if(!btBatchSamples.length) return toast('আগে Batch Diagnostics চালান।');
  const G=['SL distance','R:R (TP2)','R:R at market price','Premium/Discount','HTF bias (1h+4h)','Trending market (ER)','Zone reaction candle','Structural zone'], P=['mtf','ema','smc','liq','vol','entry','rr'];
  const head=['coin','tf','time','dir','score','R','mirrorR','feeR','pos','htf1h','htf4h'].concat(P.map(k=>'p_'+k),G.map(k=>'g_'+k));
  const rows=btBatchSamples.map(x=>[x.sym,x.tf,x.t?new Date(x.t).toISOString():'',x.dir,x.score,x.R.toFixed(5),(x.Rm==null?'':x.Rm.toFixed(5)),(x.feeR||0).toFixed(5),(x.pos||0).toFixed(4),x.htf?x.htf.h1:'',x.htf?x.htf.h4:''].concat(P.map(k=>x.parts&&x.parts[k]!=null?x.parts[k]:''),G.map(k=>x.gates&&x.gates[k]!==undefined?(x.gates[k]?1:0):'')));
  download('diag-samples-'+Date.now()+'.csv','\ufeff'+[head].concat(rows).map(r=>r.map(csvCell).join(',')).join('\n'),'text/csv;charset=utf-8');
  toast(rows.length+' নমুনা CSV-তে।');
}
async function runBtBatch(){
  const st=$('bt-status'), box=$('bt-diag-out');
  if(!window.Backtest||!window.Backtest.runBacktest||!window.Backtest.summarizeDiag){ st.textContent='backtest.js লোড হয়নি'; return; }
  const btn=$('bt-batch'); if(btn.disabled) return;
  const tf=$('bt-tf').value, mode=$('bt-entry').value, exitMode=$('bt-exit').value, N=Math.max(3,+$('bt-batch-n').value||20);
  const num=(id,d)=>{ const v=parseFloat($(id).value); return Number.isFinite(v)?v:d; };
  const lim=Math.min(10000,Math.max(250,num('bt-limit',1000))), risk=num('bt-risk',1), fee=num('bt-fee',0.05), bal=num('bt-balance',1000), lev=Math.max(1,num('bt-lev',10)), minscore=num('bt-minscore',55);
  const pool=btPool(N);
  if(!pool.length){ st.textContent='মার্কেট ডেটা এখনো আসেনি, একটু পরে চেষ্টা করুন'; return; }
  btn.disabled=true; let pooled=[], per=[], rN=0, rSum=0;
  try{
    for(let k=0;k<pool.length;k++){
      const sym=pool[k]; st.textContent=`ব্যাচ ${k+1}/${pool.length}: ${sym}…`;
      try{
        const raw=(await klinesPaged(sym,tf,lim,EX,num('bt-shift',0))).slice(0,-1);
        let ctx=null; if(!$('bt-realctx')||$('bt-realctx').checked){ try{ ctx=await btContext(sym,tf,raw,[]); }catch(e){ ctx=null; } }
        const r=window.Backtest.runBacktest(raw,{tf,symbol:sym,entryMode:mode,exitMode,riskPct:risk,feePct:fee,balance:bal,minScore:minscore,leverage:lev,diag:true,slippagePct:num('bt-slip',0.02),ctx,ltfConfirm:!!settings.ltfConfirm});
        if(r.error||!r.diag){ per.push({sym,err:true}); }
        else { pooled=pooled.concat(r.diagSamples); per.push({sym,n:r.diag.n,avgR:r.diag.avgR,edge:r.diag.edge,edgeN:r.diag.edgeN,rn:r.stats.n,rR:r.stats.avgR}); rN+=r.stats.n; rSum+=r.stats.avgR*r.stats.n; }
      }catch(e){ per.push({sym,err:true}); }
      await new Promise(res=>setTimeout(res,250));
    }
    btBatchSamples=pooled;
    const D=window.Backtest.summarizeDiag(pooled);
    renderBtDiag(D);
    const R=x=>Number.isFinite(x)?`<span class="${x>=0?'green':'red'}">${x>=0?'+':''}${x.toFixed(2)}R</span>`:'—';
    const okc=per.filter(p=>!p.err&&Number.isFinite(p.edge)&&p.edgeN>=20), es=okc.map(p=>p.edge), mE=es.length?es.reduce((a,b)=>a+b,0)/es.length:0;
    const sdE=es.length>1?Math.sqrt(es.reduce((a,b)=>a+(b-mE)**2,0)/(es.length-1)):0, seE=es.length>1?sdE/Math.sqrt(es.length):0, posE=es.filter(x=>x>0).length;
    const consistent=es.length>=8&&mE>2*seE&&posE/es.length>=0.65;
    const rows=per.map(p=>p.err?`<tr><td>${safe(p.sym)}</td><td colspan="5" class="muted">ডেটা আসেনি</td></tr>`:`<tr><td>${safe(p.sym)}</td><td>${p.n}</td><td>${R(p.avgR)}</td><td>${(p.edgeN>=20&&Number.isFinite(p.edge))?R(p.edge):'<span class="muted">কম</span>'}</td><td>${p.rn}</td><td>${p.rn?R(p.rR):'—'}</td></tr>`).join('');
    box.innerHTML+=`<div class="scenario dg" style="margin-top:10px"><h3>🪙 কয়েনভিত্তিক ফল (${safe(tf)}, ${lim} বার, ${EX==='bybit'?'Bybit':'Binance'}${num('bt-shift',0)>0?', '+num('bt-shift',0)+' বার পিছনের সময়':''})</h3><div class="small muted"><b>কয়েন জুড়ে Edge:</b> গড় ${R(mE)} ± ${seE.toFixed(2)} · ${es.length} কয়েনের মধ্যে ${posE}টিতে ধনাত্মক। ${consistent?'✅ বেশিরভাগ কয়েনে একই দিকে, ত্রুটি-সীমার বেশি।':'⚠️ কয়েনভেদে মেলেনি বা ত্রুটি-সীমার ভেতরে — এখনো প্রমাণ নয়।'} (কয়েনগুলো পরস্পর সম্পর্কিত, তাই আসল অনিশ্চয়তা এর চেয়ে বেশি।) · gate-পাস READY ট্রেড মোট ${rN}টি, গড় ${rN?R(rSum/rN):'—'}।</div><div class="table-wrap"><table><thead><tr><th>Coin</th><th>Diag নমুনা</th><th>গড় R</th><th>Edge</th><th>READY ট্রেড</th><th>READY গড় R</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
    const okN=per.filter(p=>!p.err).length;
    st.textContent=`ব্যাচ শেষ: ${okN}/${pool.length} কয়েন, ${D.n} নমুনা`;
  } finally { btn.disabled=false; }
}
async function runStrategyLab(){
  const st=$('bt-status'), box=$('bt-lab-out'), btn=$('bt-lab');
  if(btn.disabled) return;
  if(!window.Backtest||!window.Backtest.runStrategies||!window.CTBStrat){ st.textContent='strategies.js / backtest.js লোড হয়নি'; return; }
  const tf=$('bt-tf').value, N=Math.max(3,+$('bt-batch-n').value||20);
  const num=(id,d)=>{ const v=parseFloat($(id).value); return Number.isFinite(v)?v:d; };
  const lim=Math.min(10000,Math.max(800,num('bt-limit',1000))), fee=num('bt-fee',0.05);
  const pool=btPool(N);
  if(!pool.length){ st.textContent='মার্কেট ডেটা এখনো আসেনি, একটু পরে চেষ্টা করুন'; return; }
  btn.disabled=true; box.innerHTML=''; const pooled={}, per={}, names={}; let done=0;
  try{
    for(let k=0;k<pool.length;k++){
      const sym=pool[k]; st.textContent=`ল্যাব ${k+1}/${pool.length}: ${sym}…`;
      try{
        const raw=(await klinesPaged(sym,tf,lim,EX,num('bt-shift',0))).slice(0,-1);
        const r=window.Backtest.runStrategies(raw,{feePct:fee,slippagePct:num('bt-slip',0.02)});
        if(r.error) continue; done++;
        for(const id of Object.keys(r)){ names[id]=r[id].name; const S=r[id].samples; (pooled[id]=pooled[id]||[]); for(const x of S) pooled[id].push(x); if(S.length>=15) (per[id]=per[id]||[]).push(S.reduce((a,x)=>a+x.R,0)/S.length); }
      }catch(e){}
      await new Promise(res=>setTimeout(res,250));
    }
    const R=x=>Number.isFinite(x)?`<span class="${x>=0?'green':'red'}">${x>=0?'+':''}${x.toFixed(2)}R</span>`:'—';
    const mean=a=>a.reduce((s,x)=>s+x,0)/a.length;
    const rows=Object.keys(names).map(id=>{
      const D=window.Backtest.summarizeDiag(pooled[id]), pc=per[id]||[];
      const m=pc.length?mean(pc):NaN, sdv=pc.length>1?Math.sqrt(pc.reduce((s,x)=>s+(x-m)**2,0)/(pc.length-1)):NaN, sev=sdv/Math.sqrt(Math.max(1,pc.length));
      const pos=pc.filter(x=>x>0).length, frac=pc.length?pos/pc.length:0, h1=D.byHalf[0].avgR, h2=D.byHalf[1].avgR;
      const opp=pooled[id].filter(x=>x.Rm!==null&&x.Rm!==undefined).map(x=>x.Rm), oppM=opp.length?mean(opp):NaN;
      const cand=D.n>=300&&pc.length>=8&&m>2.5*sev&&frac>=0.65&&h1>0&&h2>0, weak=!cand&&pc.length>=8&&m>0&&frac>=0.55;
      return {id,name:names[id],n:D.n,m,sev,gross:D.avgR+D.avgFeeR,oppM,edge:D.edge,h1,h2,pos,coins:pc.length,verdict:cand?'✅ প্রার্থী':weak?'🔸 দুর্বল ইঙ্গিত':'❌ না',score:cand?2:weak?1:0};
    }).sort((a,b)=>b.score-a.score||b.m-a.m);
    const body=rows.map(r=>`<tr><td>${safe(r.name)}</td><td>${r.n}</td><td>${R(r.m)} <span class="small muted">± ${Number.isFinite(r.sev)?r.sev.toFixed(2):'—'}</span><br><span class="small muted">ফি-র আগে ${R(r.gross)}</span></td><td>${R(r.oppM)}</td><td>${R(r.edge)}</td><td>${R(r.h1)} / ${R(r.h2)}</td><td>${r.pos}/${r.coins}</td><td>${r.verdict}</td></tr>`).join('');
    box.innerHTML=`<div class="scenario dg"><h3>🧪 Strategy Lab (${safe(tf)}, ${lim} বার, ${EX==='bybit'?'Bybit':'Binance'}, ${done} কয়েন, ফি ${fee}% + স্লিপেজ ${num('bt-slip',0.02)}% প্রতি দিক${num('bt-shift',0)>0?', '+num('bt-shift',0)+' বার পিছনের সময়':''})</h3><div class="small muted">প্রতিটি নিয়ম একই সিমুলেটর, একই ফি ও স্লিপেজে চলে (SL/TP = ATR গুণিতক, ১R = SL দূরত্ব, সর্বোচ্চ ৪৮ বার ধরে রাখা, প্রবেশ পরের ক্যান্ডেলের open-এ)। <b>নেট R</b> = ফি-র পরে প্রতি ট্রেডে গড়, ± কয়েন-ভিত্তিক ত্রুটি-সীমা। <b>উল্টোটা</b> = একই জায়গায় উল্টো দিকে ট্রেড করলে গড় R। <b>Edge (সমতুল্য)</b> = দিক-সমতুল্য edge (বাজারের ওপরে/নিচে যাওয়া বাদ), আর শূন্যের কাছে মানে দিক-বাছাইয়ে সুবিধা নেই। <b>অর্ধ১/অর্ধ২</b> = সময়ের দুই অংশের নেট R। <b>প্রার্থী</b> হতে লাগে: নেট R &gt; ২.৫ ত্রুটি-সীমা, ≥৬৫% কয়েনে ধনাত্মক, দুই অর্ধেই ধনাত্মক।</div><div class="table-wrap" style="margin-top:8px"><table><thead><tr><th>নিয়ম</th><th>নমুনা</th><th>নেট R ± SE</th><th>উল্টোটা</th><th>Edge (সমতুল্য)</th><th>অর্ধ১ / অর্ধ২</th><th>কয়েন+</th><th>রায়</th></tr></thead><tbody>${body}</tbody></table></div><div class="notice">⚠️ ৭টি নিয়ম × কয়েকটি টাইমফ্রেম পরীক্ষা করলে দৈবক্রমে কিছু ভালো দেখাবেই। কোনো প্রার্থী পেলে <b>অন্য টাইমফ্রেমে ও ভিন্ন সময়ে আবার চালিয়ে</b> একই দিকে আসে কিনা দেখুন, তবেই ভরসা করুন। কয়েনগুলো পরস্পর সম্পর্কিত, তাই আসল অনিশ্চয়তা দেখানোর চেয়ে বেশি। শিক্ষামূলক, আর্থিক পরামর্শ নয়।</div></div>`;
    st.textContent=`ল্যাব শেষ: ${done}/${pool.length} কয়েন`;
  } finally { btn.disabled=false; }
}
function drawEquity(curve, startBal){
  const cvs=$('bt-equity-canvas'); if(!cvs) return;
  const dpr=window.devicePixelRatio||1;
  const w=cvs.clientWidth||800, h=cvs.clientHeight||180;
  cvs.width=w*dpr; cvs.height=h*dpr;
  const ctx=cvs.getContext('2d'); ctx.scale(dpr,dpr);
  ctx.clearRect(0,0,w,h);
  if(!curve||curve.length<2){ ctx.fillStyle='#848e9c'; ctx.font='12px sans-serif'; ctx.fillText('ডেটা কম',10,20); return; }
  const ys=curve.map(p=>p.eq), yMin=Math.min(...ys,startBal), yMax=Math.max(...ys,startBal);
  const pad=20, x0=pad, x1=w-pad, y0=pad, y1=h-pad;
  const sx=i=>x0+(x1-x0)*i/(curve.length-1), sy=v=>y1-(y1-y0)*(v-yMin)/Math.max(1e-9,yMax-yMin);
  ctx.strokeStyle='#2b3139'; ctx.lineWidth=1;
  for(let i=0;i<=4;i++){ const y=y0+(y1-y0)*i/4; ctx.beginPath(); ctx.moveTo(x0,y); ctx.lineTo(x1,y); ctx.stroke(); }
  ctx.strokeStyle=curve[curve.length-1].eq>=startBal?'#0ecb81':'#f6465d'; ctx.lineWidth=2; ctx.beginPath();
  curve.forEach((p,i)=>{ const x=sx(i),y=sy(p.eq); if(i===0) ctx.moveTo(x,y); else ctx.lineTo(x,y); }); ctx.stroke();
  ctx.fillStyle='#848e9c'; ctx.font='11px sans-serif';
  ctx.fillText('$'+yMax.toFixed(0),4,y0-4); ctx.fillText('$'+yMin.toFixed(0),4,y1+12);
}

/* ---------- Events ---------- */
function setupEvents(){
  document.querySelectorAll('.nav').forEach(b=>b.addEventListener('click',()=>{
    document.querySelectorAll('.nav').forEach(x=>x.classList.remove('active')); b.classList.add('active');
    goPanel(b.dataset.target);
  }));
  document.addEventListener('click',e=>{
    const t=e.target, g=s=>t.closest(s);
    let el;
    if(el=g('[data-ap-trade]')){ const r=apResults.get(el.dataset.apTrade); if(!r||!r.plan) return; selectSymbol(r.symbol); $('calc-entry').value=r.plan.entry; $('calc-sl').value=r.plan.sl; $('calc-tp').value=r.plan.tps[1]; $('calc-side').value=r.dir==='LONG'?'long':'short'; calcRisk(); if(typeof showTradePreview==='function') showTradePreview(); openTradePanel(); return; }
    if(el=g('[data-sig-trade]')){ $('calc-entry').value=el.dataset.entry; $('calc-sl').value=el.dataset.sl; $('calc-tp').value=el.dataset.tp; $('calc-side').value=el.dataset.sigTrade; calcRisk(); if(typeof showTradePreview==='function') showTradePreview(); openTradePanel(); return; }
    if(el=g('[data-send]')){ $('calc-entry').value=el.dataset.entry; $('calc-sl').value=el.dataset.sl; $('calc-tp').value=el.dataset.tp; $('calc-side').value=el.dataset.send; goPanel('calculator'); calcRisk(); return; }
    if(el=g('[data-add-watch]')){ const s=el.dataset.addWatch; if(!watchlist.includes(s)){watchlist.push(s); persist(); renderWatchlist(); connectSocket();} return; }
    if(el=g('[data-remove-watch]')){ watchlist=watchlist.filter(s=>s!==el.dataset.removeWatch); persist(); renderWatchlist(); connectSocket(); return; }
    if(el=g('[data-close-trade]')){ const t=journal.find(x=>String(x.id)===el.dataset.closeTrade); if(t){ const v=prompt(`${t.symbol}: নিট PnL ($) লিখুন (লোকসান হলে মাইনাস)`); const n=v===null?NaN:parseFloat(v); if(Number.isFinite(n)){ closeJournalTrade(t,n); persist(); renderJournal(); } } return; }
    if(el=g('[data-delete-trade]')){ journal=journal.filter(x=>String(x.id)!==el.dataset.deleteTrade); persist(); renderJournal(); return; }
    if(el=g('[data-rearm]')){ const a=alerts.find(x=>String(x.id)===el.dataset.rearm); if(a){a.triggered=false;a.lastFired=0;persist();renderAlerts();} return; }
    if(el=g('[data-toggle-alert]')){ const x=alerts.find(q=>String(q.id)===el.dataset.toggleAlert); if(x){ if(x.triggered){x.triggered=false;x.enabled=true;x.lastFired=0;x.lastBar=0;x.lastEvent=undefined;x.lastIn=undefined;} else x.enabled=!x.enabled; persist(); renderAlerts(); } return; }
    if(el=g('[data-delete-alert]')){ alerts=alerts.filter(x=>String(x.id)!==el.dataset.deleteAlert); persist(); renderAlerts(); return; }
    if(el=g('[data-interval]')){ changeInterval(el.dataset.interval); return; }
    if(el=g('[data-scanner-tab]')){ scannerMode=el.dataset.scannerTab; document.querySelectorAll('[data-scanner-tab]').forEach(b=>b.classList.toggle('active',b===el)); renderScanner(); return; }
    if(el=g('[data-symbol]')){ selectSymbol(el.dataset.symbol); goPanel('chart-section'); }
  });
  $('global-search').addEventListener('keydown',e=>{ if(e.key==='Enter'&&e.target.value.trim()){ selectSymbol(e.target.value); goPanel('chart-section'); e.target.value=''; } });
  $('chart-go').addEventListener('click',goChart); if($('chart-quick')) $('chart-quick').addEventListener('click',()=>{ if(access&&access.canTrade) goPanel('trade-panel'); else { goPanel('calculator'); toast('ট্রেড প্যানেলের জন্য লগইন ও অ্যাডমিনের অনুমোদন লাগবে; Calculator-এ হিসাব করা যাবে।'); } }); $('chart-symbol-input').addEventListener('keydown',e=>{if(e.key==='Enter')goChart();}); $('mtf-run').addEventListener('click',runMTF); $('smc-auto-run').addEventListener('click',runSMC);
  $('calc-button').addEventListener('click',calcRisk); $('ai-generate').addEventListener('click',buildAI);
  $('calc-reset').addEventListener('click',()=>{ lastCalc=null; updateCalcChips();['calc-entry','calc-sl','calc-tp'].forEach(i=>$(i).value=''); ['res-risk','res-size','res-val','res-margin','res-fees','res-rr','res-costr','res-netrr','res-be'].forEach(i=>$(i).textContent='—'); renderCalcPlan(null);});
  $('tv-mode').addEventListener('click',()=>{ tvMode=tvMode==='iframe'?'script':'iframe'; try{ localStorage.setItem('ctb-tvmode',tvMode); }catch(e){} tvKey=''; toast('চার্ট মোড: '+(tvMode==='iframe'?'সুরক্ষিত':'স্ক্রিপ্ট')); loadTradingView(); });
  $('open-full-tv').addEventListener('click',()=>window.open('https://www.tradingview.com/chart/?symbol='+EXCH[EX].tv+':'+selectedSymbol+'.P&interval='+tvInterval(selectedInterval),'_blank','noopener'));
  $('ai-copy').addEventListener('click',()=>{ navigator.clipboard?.writeText($('ai-output').innerText).then(()=>alert('কপি হয়েছে।')).catch(()=>{}); });
  ['market-search','market-sort','market-limit'].forEach(i=>$(i).addEventListener(i==='market-search'?'input':'change',renderMarketTable));
  $('refresh-market').addEventListener('click',fetchMarket);
  $('market-search-clear').addEventListener('click',()=>{$('market-search').value=''; renderMarketTable();});
  { const pc=$('pos-alert-on'); if(pc) pc.addEventListener('change',()=>{ settings.posAlerts=pc.checked; persist(); }); }
  $('journal-add').addEventListener('click',()=>{
    const symbol=normSymbol($('j-symbol').value||''), pnl=parseFloat($('j-pnl').value), date=$('j-date').value||new Date().toISOString().slice(0,10), setup=$('j-setup').value.trim();
    if(!$('j-symbol').value.trim()||isNaN(pnl)){alert('সঠিক তথ্য দিন।'); return;}
    const risk=parseFloat($('j-risk').value), row={id:Date.now(),date,symbol,side:$('j-side').value,pnl,setup,ex:EX,risk:risk>0?risk:0,disc:readDiscipline()}; const rr=rOf(pnl,row.risk); if(rr!==undefined) row.rMultiple=+rr.toFixed(3); journal.push(row); resetDiscipline(); persist(); renderJournal(); $('j-pnl').value=''; $('j-setup').value=''; $('j-risk').value='';
  });
  $('journal-clear').addEventListener('click',()=>{ if(confirm('সব ট্রেড মুছবেন?')){journal=[]; persist(); renderJournal();} });
  $('journal-export').addEventListener('click',()=>{
    const rows=journalCsvRows();
    download('journal.csv','\ufeff'+rows.map(r=>r.map(csvCell).join(',')).join('\n'),'text/csv;charset=utf-8');
  });
  $('export-data').addEventListener('click',exportBackup);
  $('watch-add').addEventListener('click',()=>{ const v=$('watch-add-symbol').value.trim(); if(v){const s=normSymbol(v); if(!watchlist.includes(s)){watchlist.push(s); persist(); renderWatchlist(); connectSocket();}} $('watch-add-symbol').value=''; });
  $('settings-save').addEventListener('click',()=>{
    if(!user||!access||!access.canTrade) settings.balance=+$('setting-balance').value||0; else settings.balance=effectiveBalance();
    settings.ltfConfirm=!!$('setting-ltf').checked; settings.liveConfirm=!!$('setting-live-confirm').checked;
    settings.symbol=$('setting-symbol').value; settings.refresh=+$('setting-refresh').value||30000; settings.language=$('setting-language').value; persist();
    syncBalanceUI();
    applyLanguage(settings.language); selectSymbol(settings.symbol);
    clearInterval(refreshTimer); refreshTimer=setInterval(fetchMarket,settings.refresh); alert('সেভ হয়েছে।');
  });
  $('settings-reset').addEventListener('click',()=>{
    if(!confirm('সব সেটিংস রিসেট করবেন?')) return;
    settings={balance:0,symbol:'BTCUSDT',language:'bn',refresh:30000,theme:'dark',apAutoAlert:true}; persist(); applyTheme();
    $('setting-balance').value=0; selectSymbol('BTCUSDT'); $('setting-language').value='bn'; applyLanguage('bn'); $('setting-refresh').value='30000'; alert('রিসেট সম্পন্ন।');
  });
  $('theme-toggle').addEventListener('click',()=>{ settings.theme=settings.theme==='light'?'dark':'light'; persist(); applyTheme(); loadTradingView(); });
  $('lang-toggle').addEventListener('click',()=>{ applyLanguage(settings.language==='bn'?'en':'bn'); });
  $('setting-language').addEventListener('change',e=>applyLanguage(e.target.value));
}

/* ---------- Supabase Auth + Cloud Sync ---------- */
const SB_URL='https://yswbiogwhklhfrkeatpp.supabase.co';
const SB_KEY='eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inlzd2Jpb2d3aGtsaGZya2VhdHBwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTMzMjAyNTQsImV4cCI6MjEwODg5NjI1NH0.ZH3zfylWWLAIcwPOciIbObbchf38bD-cTmc3v2Dv8Go';
let sb=null, user=null, saveTimer=null, pulling=false, lastPull=0;
try{ if(window.supabase) sb=window.supabase.createClient(SB_URL,SB_KEY,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}}); }catch(e){}
const byId=(a,b)=>{const m=new Map(); [...a,...b].forEach(x=>m.set(String(x.id),x)); return [...m.values()];};
const setSync=(t,c='muted')=>{const e=$('sync-status'); if(e){e.textContent=t; e.className=c;}};
const authMsg=(t,bad)=>{const e=$('auth-msg'); e.textContent=t; e.className='notice '+(bad?'red':'green');};
const openAuth=o=>{$('auth-modal').style.display=o?'flex':'none'; if(o) $('auth-msg').textContent='';};
async function cloudPush(){
  if(!sb||!user) return;
  const h=stateHash(); if(h===lastPushedHash){ setSync('Synced ✓ '+new Date().toLocaleTimeString(),'good-status'); try{ localStorage.removeItem(syncKey('dirty')); }catch(e){} return; }   // nothing changed since the last upload
  try{
    setSync('সেভ হচ্ছে…');
    const {data:cur,error:e0}=await sb.from('user_data').select('*').eq('user_id',user.id).maybeSingle(); if(e0) throw e0;
    let merged=0;
    if(cur&&cur.updated_at&&cur.updated_at!==cloudVer){      // the cloud copy changed since we last synced (another device): merge, never overwrite
      merged=mergeFromCloud(cur);
      try{ localStorage.setItem('ctb-journal',JSON.stringify(journal)); localStorage.setItem('ctb-watchlist',JSON.stringify(watchlist)); localStorage.setItem('ctb-alerts',JSON.stringify(alerts)); }catch(e){}
      if(merged>0){ renderJournal(); renderWatchlist(); renderAlerts(); toast('Merged '+merged+' item(s) from another device'); }
    }
    const stamp=new Date().toISOString();
    const {error}=await sb.from('user_data').upsert({user_id:user.id,journal,watchlist,alerts,settings,updated_at:stamp}); if(error) throw error;
    cloudVer=stamp; lastPushedHash=stateHash(); saveSyncMeta();
    setSync((merged>0?'Synced ✓ (merged '+merged+') ':'Synced ✓ ')+new Date().toLocaleTimeString(),'good-status');
  }catch(e){ setSync('Sync ব্যর্থ — আবার চেষ্টা হবে','bad-status'); clearTimeout(saveTimer); saveTimer=setTimeout(()=>{saveTimer=null; cloudPush();},30000); }
}
function scheduleCloudSave(){ if(!sb||!user) return; try{ localStorage.setItem(syncKey('dirty'),'1'); }catch(e){} setSync('Pending…'); clearTimeout(saveTimer); saveTimer=setTimeout(()=>{saveTimer=null; cloudPush();},1500); }
function applyState(){
  applyTheme(); renderJournal(); renderWatchlist(); renderAlerts();
  $('setting-balance').value=settings.balance; $('setting-ltf').checked=!!settings.ltfConfirm; $('setting-live-confirm').checked=!!settings.liveConfirm; syncBalanceUI();
  $('setting-refresh').value=String(settings.refresh); $('setting-language').value=settings.language; if(window.CTBI18n&&CTBI18n.getLang()!==settings.language&&(settings.language==='bn'||settings.language==='en')){ CTBI18n.setLang(settings.language); loadTradingView(); } connectSocket();
}
async function cloudPull(){
  if(!sb||!user||pulling||saveTimer) return; pulling=true; lastPull=Date.now();
  try{
    setSync('লোড হচ্ছে…');
    const {data,error}=await sb.from('user_data').select('*').eq('user_id',user.id).maybeSingle(); if(error) throw error;
    loadSyncMeta(); let dirty=false; const flag='ctb-synced-'+user.id; let first=true; try{ first=!localStorage.getItem(flag); }catch(e){}
    if(data){
      const keep={symbol:settings.symbol,interval:settings.interval,exchange:settings.exchange};
      try{ dirty=localStorage.getItem(syncKey('dirty'))==='1'; }catch(e){}
      if(first||dirty){ mergeFromCloud(data); }   // first login on this device, or local changes not yet uploaded: merge so nothing is lost
      else { journal=data.journal||[]; alerts=data.alerts||[]; if(data.watchlist&&data.watchlist.length) watchlist=data.watchlist; }
      cloudVer=data.updated_at||cloudVer; try{ if(cloudVer) localStorage.setItem(syncKey('cloudver'),cloudVer); }catch(e){}
      settings={...settings,...(data.settings||{}),...keep}; sanitizeState(); applyState();
    }
    try{ localStorage.setItem(flag,'1'); }catch(e){}
    if(first||!data||dirty) persist(); else { lastPushedHash=stateHash(); saveSyncMeta(); setSync('Synced ✓ '+new Date().toLocaleTimeString(),'good-status'); }
  }catch(e){ setSync('Sync ব্যর্থ','bad-status'); }
  pulling=false;
}
async function onUser(u){
  if((user&&u&&user.id===u.id)||(!user&&!u)) return;
  const was=user;
  // সরাসরি A -> B: user=null থাকা অবস্থায় মুছি, নইলে খালি ডেটা B-র ক্লাউডে ঢুকে যেত এবং A-র ডেটা B-র অ্যাকাউন্টে মিশত
  if(was&&u){ user=null; wipeLocal(); }
  user=u||null;
  $('auth-btn').textContent=user?('👤 '+(user.email||'').split('@')[0]+' · Logout'):'লগইন';
  if(user){ openAuth(false); checkAccess(); tgStatus(); await cloudPull(); }
  else { access=null; renderAccess(); resetBalanceState(); setSync('Guest (লোকাল)'); tgStatus(); if(was) wipeLocal(); }
}
function showTrade(on){ if(on) setTimeout(trAutoTick,200); $('nav-trade').style.display=on?'flex':'none'; $('trade-panel').style.display=on?'':'none'; $('api-setup').style.display=on?'':'none'; const mainEl=document.querySelector('.main'); if(mainEl) mainEl.classList.toggle('has-trade',!!on); }
let access=null; // সার্ভারের whoami: {role,status,confirmed,admin,canTrade}
let balancesByEnv={binance:{testnet:null,demo:null,live:null},bybit:{testnet:null,demo:null,live:null}};
let balanceSyncReady=false;
let lastLimits=null;      // status action থেকে (limits)
let lastRisk=null;        // status action থেকে (dailyPnl/weeklyPnl/tradesToday/balance)
let lastLiveEnabled=null, lastLiveCfgErr='', lastSyncedBalance=null;
function effectiveBalance(){
  if(!user) return 0;
  if(!access||!access.canTrade) return 0;
  const ex=EX, env=trEnv();
  const c=balancesByEnv[ex]&&balancesByEnv[ex][env];
  return (Number.isFinite(c)&&c>=0)?c:0;
}
function syncBalanceUI(){
  const bal=effectiveBalance(), live=!!(user&&access&&access.canTrade), env=trEnv();
  $('balance-card').textContent=fmtMoney(bal);
  $('balance-mode-label').textContent=live?`(${EXCH[EX].name} ${ENV_LBL[env]||env} · লাইভ)`:(user?'(অনুমোদনের অপেক্ষায়)':'(Guest)');
  const cb=$('calc-balance'), edited=!!(cb.dataset&&cb.dataset.userEdited);
  if(!edited) cb.value=bal;
  $('calc-balance-hint').textContent=edited?'(ম্যানুয়াল: শুধু প্রিভিউ, আসল সাইজ সার্ভার হিসাব করে)':live?'(লাইভ, অটো)':'(লগইন + অনুমোদনের পরে অটো)';
  const sb=$('setting-balance'); sb.readOnly=live; if(live) sb.value=bal;
  $('setting-balance-env').textContent=live?`(${EXCH[EX].name} ${ENV_LBL[env]||env} লাইভ, শুধু পড়ার জন্য)`:'';
  if(lastSyncedBalance!==bal){ lastSyncedBalance=bal; renderJournal(); }
}
// ---- সতর্ক সংকেত: সার্ভারের পাঠানো সীমা/PnL থেকে আগাম তথ্য। চূড়ান্ত সিদ্ধান্ত সবসময় সার্ভারের ----
function riskWarnList(){
  const L=lastLimits, R=lastRisk, live=trEnv()==='live';
  if(!user||!access||!access.canTrade||!L) return null;
  const w=[];
  if(live&&lastLiveCfgErr) w.push(['bad','🔴 LIVE সার্ভার কনফিগারেশন অসম্পূর্ণ: '+safe(lastLiveCfgErr)]);
  if(live&&lastLiveEnabled===false) w.push(['bad','🔴 LIVE বন্ধ আছে — অর্ডার পাঠাতে "LIVE চালু করুন" চাপুন']);
  const bal=(R&&Number.isFinite(R.balance))?R.balance:effectiveBalance();
  const lossChk=(name,pnl,pct)=>{
    if(!(pct>0)||!Number.isFinite(pnl)||!(bal>0)) return;
    const lim=bal*pct/100, loss=-pnl; if(!(loss>0)) return; const r=loss/lim, pc=Math.round(r*100);
    if(r>=1) w.push(['bad',`🔴 ${name} লস লক: লস ${fmtMoney(loss)} / সীমা ${fmtMoney(lim)} (${pc}%) — সার্ভার নতুন অর্ডার নেবে না`]);
    else if(r>=0.8) w.push(['warn',`⚠️ ${name} লস ${fmtMoney(loss)} / সীমা ${fmtMoney(lim)} (${pc}%) — সীমার কাছাকাছি`]);
  };
  if(R){
    lossChk('আজকের',R.dailyPnl,L.dailyLossPct);
    if(live) lossChk('এই সপ্তাহের',R.weeklyPnl,L.weeklyLossPct);
    if(live&&L.maxTradesPerDay>0&&Number.isFinite(R.tradesToday)){
      if(R.tradesToday>=L.maxTradesPerDay) w.push(['bad',`🔴 আজকের LIVE ট্রেড ${R.tradesToday} / সীমা ${L.maxTradesPerDay} — সার্ভার নতুন অর্ডার নেবে না`]);
      else if(R.tradesToday>=L.maxTradesPerDay*0.8) w.push(['warn',`⚠️ আজকের LIVE ট্রেড ${R.tradesToday} / সীমা ${L.maxTradesPerDay} — সীমার কাছাকাছি`]);
    }
  }
  return w;
}
function renderRiskWarnings(){
  const el=$('tr-warnings'); if(!el) return;
  const w=riskWarnList();
  if(w===null){ el.style.display='none'; el.innerHTML=''; return; }
  el.style.display='';
  if(!w.length){ el.className='notice green'; el.innerHTML='✅ সব সীমার মধ্যে — অর্ডার পাঠানো যাবে <span class="small muted">(সার্ভার চূড়ান্ত যাচাই করবে)</span>'; return; }
  el.className='warning'; el.innerHTML=w.map(x=>`<div>${x[1]}</div>`).join('');
}
function calcWarnItems(){
  const L=lastLimits; if(!L) return [];
  const rp=+$('calc-risk').value, lev=+$('calc-leverage').value, entry=+$('calc-entry').value, sl=+$('calc-sl').value, bal=effectiveBalance(), w=[];
  if(lev>0&&lev>L.maxLeverage) w.push(['warn',`⚠️ Calculator-এ লিভারেজ ${lev}x, আপনার সীমা ${L.maxLeverage}x — সার্ভার ${L.maxLeverage}x-এ নামিয়ে দেবে`]);
  if(rp>L.maxRiskPct) w.push(['warn',`⚠️ Risk ${rp}%, আপনার সীমা ${L.maxRiskPct}% — সার্ভার অর্ডার রিজেক্ট করবে`]);
  if(entry>0&&sl>0&&entry!==sl){
    const slp=Math.abs(entry-sl)/entry*100;
    if(slp<L.minSlPct) w.push(['warn',`⚠️ SL দূরত্ব ${slp.toFixed(2)}%, ন্যূনতম ${L.minSlPct}% — সার্ভার রিজেক্ট করবে`]);
    if(L.maxNotional>0&&bal>0&&rp>0){ const nv=bal*rp/100/(slp/100); if(nv>L.maxNotional) w.push(['warn',`⚠️ পজিশন মূল্য প্রায় ${fmtMoney(nv)}, আপনার সীমা ${fmtMoney(L.maxNotional)} — সার্ভার রিজেক্ট করবে`]); }
  }
  return w;
}
function renderCalcWarnings(){
  const el=$('calc-warnings'); if(!el) return;
  const L=lastLimits;
  if(!user||!access||!access.canTrade||!L){ el.className='notice'; el.textContent='লগইন + অনুমোদনের পরে আপনার সীমা অনুযায়ী প্রি-চেক এখানে দেখা যাবে।'; return; }
  const items=calcWarnItems().concat((riskWarnList()||[]).filter(x=>x[0]==='bad'));
  const ready=+$('calc-entry').value>0&&+$('calc-sl').value>0&&+$('calc-risk').value>0;
  if(items.length){ el.className='warning'; el.innerHTML=items.map(x=>`<div>${x[1]}</div>`).join(''); }
  else if(ready){ el.className='notice green'; el.innerHTML='✅ সব সীমার মধ্যে — অর্ডার পাঠানো যাবে <span class="small muted">(সার্ভার চূড়ান্ত যাচাই করবে)</span>'; }
  else { el.className='notice'; el.textContent='Entry, SL ও Risk দিলে আপনার সীমার সাথে প্রি-চেক দেখা যাবে।'; }
}
function resetBalanceState(){
  balancesByEnv={binance:{testnet:null,demo:null,live:null},bybit:{testnet:null,demo:null,live:null}};
  balanceSyncReady=false; lastLimits=null; lastRisk=null; lastLiveEnabled=null; lastLiveCfgErr='';
  Object.keys(jSyncFail).forEach(k=>delete jSyncFail[k]);
  const cb=$('calc-balance'); if(cb&&cb.dataset) delete cb.dataset.userEdited;
  syncBalanceUI(); renderRiskWarnings(); renderCalcWarnings();
}
function setupBalanceWarn(){
  $('calc-balance').addEventListener('input',()=>{ $('calc-balance').dataset.userEdited='1'; syncBalanceUI(); renderCalcWarnings(); });
  $('calc-bal-refresh').addEventListener('click',()=>{ delete $('calc-balance').dataset.userEdited; syncBalanceUI(); renderCalcWarnings(); });
  ['calc-risk','calc-leverage','calc-entry','calc-sl','calc-tp'].forEach(i=>$(i).addEventListener('input',renderCalcWarnings));
  $('calc-side').addEventListener('change',renderCalcWarnings);
}
const ACCESS_TXT={none:'ট্রেডিং ব্যবহার করতে অ্যাডমিনের অনুমোদন লাগবে। নিচের বাটনে অনুরোধ পাঠান।',pending:'আপনার অনুরোধ অ্যাডমিনের কাছে আছে। অনুমোদনের অপেক্ষা করুন (পেজ নিজে থেকে আপডেট হবে)।',rejected:'আপনার অনুরোধ বাতিল হয়েছে। অ্যাডমিনের সাথে যোগাযোগ করুন।'};
// অনুমোদন ছাড়া ইউজারের জন্য অটো সিস্টেম ও অ্যাডভান্সড টুল লক
const ATB_LOCKED=['autopilot','atb-scanner','crt-panel','pump-panel','ema-panel-section','mtf-confluence','smc-smart','fib-tools','funding-oi','ai-analysis','backtest','alerts','tg-notify'];
function atbLock(ok){
  if(window.atbAllowed===true&&!ok){ window.atbAllowed=false; location.reload(); return; }   // চলমান স্ক্যানার থামাতে
  window.atbAllowed=ok;
  let st=document.getElementById('atb-lock-style');
  if(!st){ st=document.createElement('style'); st.id='atb-lock-style'; document.head.appendChild(st); }
  st.textContent=ok?'#atb-lock-note{display:none}':ATB_LOCKED.map(id=>'#'+id+',.nav[data-target="'+id+'"]').join(',')+'{display:none!important}';
  const main=document.querySelector('.main');
  if(main&&!document.getElementById('atb-lock-note')){ const n=document.createElement('div'); n.id='atb-lock-note'; n.className='notice';
    n.textContent='🔒 স্ক্যানার, অটো সিস্টেম, অ্যালার্ট ও অ্যাডভান্সড টুল অ্যাডমিনের অনুমোদনের পরে খুলবে। লগইন করে Settings থেকে অনুরোধ পাঠান।'; main.prepend(n); }
}
atbLock(false);

function renderAccess(){
  const a=access, p=$('access-panel');
  atbLock(!!(user&&a&&(a.canTrade||a.admin)));
  if(!user||!a){ p.style.display='none'; $('nav-admin').style.display='none'; $('admin-panel').style.display='none'; showTrade(false); renderWsChips(); return; }
  showTrade(!!a.canTrade);
  $('nav-admin').style.display=a.admin?'flex':'none'; $('admin-panel').style.display=a.admin?'':'none';
  p.style.display=a.canTrade?'none':''; renderWsChips();
  if(a.canTrade) return;
  const st=a.status||'none';
  $('access-badge').textContent=!a.confirmed?'ইমেইল কনফার্ম বাকি':st==='pending'?'⏳ অপেক্ষায়':st==='rejected'?'⛔ বাতিল':'অ্যাক্সেস নেই';
  $('access-msg').textContent=!a.confirmed?'আগে ইমেইল কনফার্ম করুন (ইনবক্সের লিংকে ক্লিক করুন), তারপর অনুরোধ পাঠাতে পারবেন।':(ACCESS_TXT[st]||ACCESS_TXT.none);
  $('access-request').style.display=(a.confirmed&&st==='none')?'':'none';
}
async function checkAccess(){
  if(!user){ access=null; renderAccess(); syncBalanceUI(); renderRiskWarnings(); return; }
  try{ access=await tradeCall({action:'whoami'}); }catch(e){ access=null; }
  renderAccess(); syncBalanceUI(); renderRiskWarnings();
  if(access&&access.canTrade) trStatus();
  if(access&&access.admin) loadAdmin();
}
async function loadAdmin(){
  if(!access||!access.admin) return;
  try{
    const r=await tradeCall({action:'admin_list'}), ST={pending:'⏳ অপেক্ষায়',approved:'✅ অনুমোদিত',rejected:'⛔ বাতিল',none:'—'}, ord={pending:0,none:1,rejected:2,approved:3};
    const rows=(r.users||[]).filter(u=>u.role!=='admin').sort((a,b)=>(ord[a.status]??9)-(ord[b.status]??9));
    $('admin-table').innerHTML=rows.map(u=>`<tr><td>${safe(u.email)}</td><td>${ST[u.status]||safe(u.status)}</td><td>${u.requestedAt?safe(new Date(u.requestedAt).toLocaleString()):'—'}</td><td>${u.status!=='approved'?`<button class="button-primary" data-admin-set="approve" data-uid="${safe(u.id)}">Approve</button>`:''} ${u.status!=='rejected'?`<button class="button-danger" data-admin-set="reject" data-uid="${safe(u.id)}">${u.status==='approved'?'Revoke':'Reject'}</button>`:''}</td></tr>`).join('')||'<tr><td colspan="4" class="empty">কোনো ইউজার নেই।</td></tr>';
    $('admin-msg').textContent='';
  }catch(e){ $('admin-msg').textContent=e.message; }
}
const LIM_IDS={maxRisk:['tr-lim-risk','maxRiskPct'],maxLev:['tr-lim-lev','maxLeverage'],maxNotional:['tr-lim-notional','maxNotional'],maxPos:['tr-lim-pos','maxPositions'],dayLoss:['tr-lim-day','dailyLossPct'],weekLoss:['tr-lim-week','weeklyLossPct'],maxTrades:['tr-lim-trades','maxTradesPerDay']};
function fillLimits(l){ if(!l) return; const ae=document.activeElement; if(ae&&ae.id&&ae.id.startsWith('tr-lim-')) return; for(const k in LIM_IDS) $(LIM_IDS[k][0]).value=l[LIM_IDS[k][1]]; }
function confirmLimitsText(p){
  const L=lastLimits, R=lastRisk; if(!L) return '';
  let t=`\n\nআপনার সীমা: Risk ≤ ${L.maxRiskPct}% · লিভ ≤ ${L.maxLeverage}x · মূল্য ${L.maxNotional>0?'≤ '+fmtMoney(L.maxNotional):'সীমাহীন'} · SL ≥ ${L.minSlPct}%`;
  if(R&&Number.isFinite(R.dailyPnl)&&L.dailyLossPct>0) t+=`\nআজকের PnL ${fmtMoney(R.dailyPnl)} (দৈনিক লস সীমা ${L.dailyLossPct}%)`;
  if(R&&Number.isFinite(R.tradesToday)&&L.maxTradesPerDay>0) t+=`\nআজকের LIVE ট্রেড ${R.tradesToday}/${L.maxTradesPerDay}`;
  const w=calcWarnItems().concat(riskWarnList()||[]);
  if(w.length) t+='\n'+w.map(x=>x[1].replace(/<[^>]*>/g,'')).join('\n');
  return t+'\n(সার্ভার চূড়ান্ত যাচাই করবে)';
}
let jSyncAt=0, jSyncBusy=false; const jSyncFail={};
async function syncJournalPnl(force){   // বন্ধ হওয়া অটো-ট্রেডের নিট PnL (ফি ও ফান্ডিং সহ) এক্সচেঞ্জ থেকে এনে জার্নালে বসায়
  if(jSyncBusy||!user||!access||!access.canTrade) return;
  if(!force&&Date.now()-jSyncAt<15000) return;
  const open=journal.filter(t=>t.open&&t.ts>0&&t.env&&(t.ex==='binance'||t.ex==='bybit'));
  if(!open.length) return;
  jSyncBusy=true; jSyncAt=Date.now();
  try{
    const groups={}; open.forEach(t=>{ const k=t.ex+'|'+t.env; (groups[k]=groups[k]||[]).push(t); });
    let changed=0;
    for(const key of Object.keys(groups)){
      if(Date.now()-(jSyncFail[key]||0)<300000) continue;   // Key নেই/এরর হলে ৫ মিনিট পরে আবার
      const parts=key.split('|');
      try{
        const r=await tradeCall({action:'journal_sync',ex:parts[0],env:parts[1],entries:groups[key].map(t=>({id:String(t.id),symbol:t.symbol,ts:t.ts}))});
        (r.results||[]).forEach(x=>{
          if(!x.closed||!Number.isFinite(x.pnl)) return;
          const t=journal.find(j=>String(j.id)===String(x.id)&&j.open); if(!t) return;
          closeJournalTrade(t,x.pnl); changed++; toast(`${t.symbol} বন্ধ: PnL ${fmtMoney(x.pnl)}${Number.isFinite(t.rMultiple)?' ('+t.rMultiple.toFixed(2)+'R)':''}`);
        });
      }catch(e){ jSyncFail[key]=Date.now(); }
    }
    if(changed){ persist(); renderJournal(); }
  } finally{ jSyncBusy=false; }
}
function setupAccess(){
  $('tr-lim-save').addEventListener('click',async()=>{
    const lim={}; for(const k in LIM_IDS) lim[k]=parseFloat($(LIM_IDS[k][0]).value);
    if(Object.values(lim).some(v=>!Number.isFinite(v))) return trMsg('সবগুলো ঘরে সংখ্যা দিন (সীমা না চাইলে 0)।',true);
    if((lim.maxRisk>5||lim.maxLev>25)&&!confirm(`⚠️ Risk ${lim.maxRisk}% / লিভারেজ ${lim.maxLev}x অনেক উঁচু: কয়েকটা ক্ষতিতেই পুরো ব্যালেন্স শেষ হতে পারে। তবু সংরক্ষণ করবেন?`)) return;
    try{ await tradeCall({action:'limits_save',env:trEnv(),limits:lim}); trMsg('সীমা সংরক্ষিত ✓'); trStatus(); }catch(e){ trMsg(e.message,true); }
  });
  $('access-request').addEventListener('click',async()=>{ try{ await tradeCall({action:'request_access'}); toast('অনুরোধ পাঠানো হয়েছে'); }catch(e){ $('access-msg').textContent=e.message; } checkAccess(); });
  $('access-refresh').addEventListener('click',checkAccess);
  $('admin-refresh').addEventListener('click',loadAdmin);
  $('admin-table').addEventListener('click',async e=>{
    const b=e.target.closest&&e.target.closest('[data-admin-set]'); if(!b) return;
    const dec=b.dataset.adminSet, em=b.closest('tr')&&b.closest('tr').firstChild?b.closest('tr').firstChild.textContent:'';
    if(!confirm(`${dec==='approve'?'অনুমোদন দেবেন':'বাতিল করবেন'}: ${em}?`)) return;
    try{ await tradeCall({action:'admin_set',userId:b.dataset.uid,decision:dec}); }catch(err){ $('admin-msg').textContent=err.message; }
    loadAdmin();
  });
  $('tr-key-save').addEventListener('click',async()=>{
    const env=trEnv(), k=$('tr-key-api').value.trim(), sec=$('tr-key-secret').value.trim();
    if(!k||!sec) return trMsg('API Key ও Secret দুটোই দিন।',true);
    if(env==='live'&&!confirm('🔴 LIVE Key সংরক্ষণ হবে। Key-তে Withdraw/Transfer বন্ধ আছে তো? সংরক্ষণের পর LIVE বন্ধ হয়ে যাবে; আবার Key যাচাই করে চালু করতে হবে।')) return;
    const btn=$('tr-key-save'); btn.disabled=true; trMsg('Key যাচাই ও সংরক্ষণ হচ্ছে…');
    try{ await tradeCall({action:'keys_save',env,apiKey:k,apiSecret:sec}); $('tr-key-api').value=''; $('tr-key-secret').value=''; trMsg('Key সংরক্ষিত ✓'); trStatus(); refreshTrade(); }
    catch(e){ trMsg(e.message,true); }
    finally{ btn.disabled=false; }
  });
  $('tr-key-del').addEventListener('click',async()=>{
    const env=trEnv(); if(!confirm(`${EXCH[EX].name} ${env.toUpperCase()} Key মুছবেন?`)) return;
    try{ await tradeCall({action:'keys_delete',env}); trMsg('Key মোছা হয়েছে।'); }catch(e){ trMsg(e.message,true); }
    trStatus();
  });
  setInterval(()=>{ if(user&&!document.hidden){ checkAccess(); syncJournalPnl(); } },60000);   // অ্যাডমিন অনুমোদন/বাতিল করলে নিজে থেকে বদলায়
  document.addEventListener('visibilitychange',()=>{ if(!document.hidden&&user) checkAccess(); });
}
function wipeLocal(){   // লগআউট বা অন্য ইউজারে বদলের সময়: আগের ইউজারের লোকাল ডেটা মুছে ফেলা
  clearTimeout(saveTimer); saveTimer=null; journal=[]; alerts=[]; alertLog=[]; watchlist=[...defaultPairs]; settings={...settings,balance:0}; persist(); applyState(); resetBalanceState();
}
function setupAuth(){
  const hookAuth=()=>{
  window.ctbSb=sb; window.dispatchEvent(new Event('ctb-sb'));
  sb.auth.onAuthStateChange((ev,session)=>{
    if(ev==='TOKEN_REFRESHED') return;
    if(ev==='PASSWORD_RECOVERY'){ window.ctbRecovery=true; if(window.CTBMfa) window.CTBMfa.recover(); }
    setTimeout(()=>onUser(session&&session.user),0);
  });
  };
  const loadScript=(src,integrity)=>new Promise((res,rej)=>{ const t=document.createElement('script'); t.src=src; if(integrity){ t.integrity=integrity; t.crossOrigin='anonymous'; } t.onload=res; t.onerror=()=>rej(new Error(src)); document.head.appendChild(t); });
  async function ensureSb(){
    if(sb) return sb;
    // local copy first (byte-identical to official 2.45.0). CDN fallbacks are PINNED to 2.45.0 and verified with Subresource Integrity (the unpinned '@2' fallback was removed).
    const SRI='sha384-dGnL7r9uccC9TdSdE05clTJ6esxMU42XBQ1/BWLzKQOBi7qR1aCMRIi0LzUmexIg';
    const srcs=[['supabase.js'],['https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.0/dist/umd/supabase.js',SRI],['https://unpkg.com/@supabase/supabase-js@2.45.0/dist/umd/supabase.js',SRI]];
    for(const [src,sri] of srcs){ if(window.supabase) break; try{ await loadScript(src,sri); }catch(e){} }
    if(window.supabase&&!sb){ try{ sb=window.supabase.createClient(SB_URL,SB_KEY,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}}); hookAuth(); }catch(e){ sb=null; } }
    return sb;
  }
  if(sb) hookAuth(); else ensureSb();
  const cred=()=>({email:$('auth-email').value.trim(),password:$('auth-pass').value});
  const redirect=location.origin+location.pathname;
  $('auth-btn').addEventListener('click',async()=>{
    if(!sb){ toast('লোড হচ্ছে…'); await ensureSb(); }
    if(!sb){ alert('Supabase লোড হয়নি। ইন্টারনেট/VPN/Adblock চেক করুন।'); return; }
    if(user){ if(confirm('লগআউট করবেন?')){ clearTimeout(saveTimer); await cloudPush(); await sb.auth.signOut(); } }
    else openAuth(true);
  });
  $('auth-close').addEventListener('click',()=>openAuth(false));
  $('auth-modal').addEventListener('click',e=>{ if(e.target.id==='auth-modal') openAuth(false); });
  $('auth-pass').addEventListener('keydown',e=>{ if(e.key==='Enter') $('auth-login').click(); });
  $('auth-login').addEventListener('click',async()=>{
    const c=cred(); if(!c.email||!c.password) return authMsg('ইমেইল ও পাসওয়ার্ড দিন।',true);
    authMsg('অপেক্ষা করুন…'); const {error}=await sb.auth.signInWithPassword(c); if(error) authMsg(error.message,true);
  });
  $('auth-signup').addEventListener('click',async()=>{
    const c=cred(); if(!c.email||c.password.length<6) return authMsg('সঠিক ইমেইল ও পাসওয়ার্ড (৬+) দিন।',true);
    authMsg('অপেক্ষা করুন…'); const {data,error}=await sb.auth.signUp({...c,options:{emailRedirectTo:redirect}});
    if(error) authMsg(error.message,true); else if(!data.session) authMsg('ইমেইলে কনফার্মেশন লিংক পাঠানো হয়েছে।');
  });
  $('auth-reset').addEventListener('click',async()=>{
    const email=$('auth-email').value.trim(); if(!email) return authMsg('ইমেইল লিখুন।',true);
    const {error}=await sb.auth.resetPasswordForEmail(email,{redirectTo:redirect}); authMsg(error?error.message:'রিসেট লিংক পাঠানো হয়েছে।',!!error);
  });
  window.addEventListener('focus',()=>{ if(user&&Date.now()-lastPull>30000) cloudPull(); });
}

/* ---------- Telegram alerts (server-side, works with the browser closed) ---------- */
async function alertsCall(body){
  if(!sb||!user) throw new Error('আগে লগইন করুন');
  const {data,error}=await sb.functions.invoke('alerts',{body});
  if(error){ let m=error.message; try{ const j=await error.context.json(); if(j&&j.error) m=j.error; }catch(e){} throw new Error(m); }
  if(data&&data.error) throw new Error(data.error);
  return data;
}
const tgMsg=(t,bad)=>{ const e=$('tg-msg'); if(e){ e.textContent=t; e.className='notice '+(bad?'red':'green'); } };
async function tgStatus(){
  const b=$('tg-badge'); if(!b) return;
  if(!user){ b.textContent='লগইন দরকার'; return; }
  try{
    const s=await alertsCall({action:'status'});
    b.textContent=!s.botConfigured?'বট সেট নেই':s.linked?(s.enabled?'🟢 চালু':'⏸ বন্ধ'):'সংযুক্ত নয়';
    $('tg-hint').textContent=s.chatHint?'('+s.chatHint+')':'';
    $('tg-ex').value=s.ex; $('tg-tf').value=s.tf; $('tg-min').value=String(s.minScore); $('tg-pool').value=s.pool; $('tg-enabled').checked=!!s.enabled;
    if(!s.botConfigured) tgMsg('সার্ভারে TELEGRAM_BOT_TOKEN সেট করা হয়নি।',true);
  }catch(e){ b.textContent='অনুপলব্ধ'; tgMsg('alerts ফাংশন পাওয়া যায়নি বা ত্রুটি: '+e.message,true); }
}
function setupTelegram(){
  if(!$('tg-save')) return;
  const run=async(fn,okMsg)=>{ try{ await fn(); if(okMsg) tgMsg(okMsg); }catch(e){ tgMsg(e.message,true); } tgStatus(); };
  $('tg-link').addEventListener('click',()=>run(async()=>{ await alertsCall({action:'link_start',chatId:$('tg-chat').value.trim()}); },'কোড Telegram-এ পাঠানো হয়েছে, নিচের ঘরে বসিয়ে "যাচাই করুন" চাপুন।'));
  $('tg-verify').addEventListener('click',()=>run(async()=>{ await alertsCall({action:'link_confirm',code:$('tg-code').value.trim()}); $('tg-code').value=''; },'যাচাই সফল ✓ এখন সেটিংস ঠিক করে "অ্যালার্ট চালু" টিক দিয়ে সংরক্ষণ করুন।'));
  $('tg-save').addEventListener('click',()=>run(async()=>{ await alertsCall({action:'save',enabled:$('tg-enabled').checked,ex:$('tg-ex').value,tf:$('tg-tf').value,minScore:+$('tg-min').value,pool:$('tg-pool').value,ltf:!!settings.ltfConfirm}); },'সংরক্ষিত ✓'));
  $('tg-test').addEventListener('click',()=>run(async()=>{ await alertsCall({action:'test'}); },'টেস্ট বার্তা পাঠানো হয়েছে।'));
  $('tg-unlink').addEventListener('click',()=>{ if(confirm('Telegram সংযোগ ও অ্যালার্ট বন্ধ করবেন?')) run(async()=>{ await alertsCall({action:'unlink'}); $('tg-chat').value=''; },'বিচ্ছিন্ন করা হয়েছে।'); });
}

/* ---------- Quick Trade ticket: Long/Short + SL% + target (R) + risk -> fills the Calculator -> ONE button places the order ---------- */
let tkLast=null;
const roundPx=x=>Number(Number(x).toPrecision(7));
function tkPrice(){ const t=tickers.get(selectedSymbol); return t&&t.lastPrice>0?t.lastPrice:(+$('ai-price').value||0); }
function tkApply(){
  const price=tkPrice(), slp=+$('tk-slp').value, tpr=+$('tk-tpr').value, long=$('calc-side').value==='long';
  if(!(price>0)||!(slp>0)){ tkRefresh(); return false; }
  const d=price*slp/100, sl=roundPx(long?price-d:price+d), tp=tpr>0?roundPx(long?price+d*tpr:price-d*tpr):'';
  $('calc-entry').value=roundPx(price); $('calc-sl').value=sl; $('calc-tp').value=tp;
  if(+$('tk-risk').value>0) $('calc-risk').value=$('tk-risk').value;
  if(+$('tk-lev').value>0) $('calc-leverage').value=$('tk-lev').value;
  tkLast={entry:String($('calc-entry').value),sl:String($('calc-sl').value)};
  calcRisk(); return true;
}
function tkRefresh(){
  const box=$('tk-sum'); if(!box) return;
  const ae=(document.activeElement&&document.activeElement.id)||'', long=$('calc-side').value==='long';
  $('tk-long').classList.toggle('active',long); $('tk-short').classList.toggle('active',!long);
  $('tk-sym').textContent=selectedSymbol.replace('USDT','/USDT')+(tkPrice()>0?' · ≈ '+fmtPrice(tkPrice()):'');
  const entry=+$('calc-entry').value, sl=+$('calc-sl').value, tp=+$('calc-tp').value;
  if(entry>0&&sl>0&&entry!==sl){ const d=Math.abs(entry-sl); if(ae!=='tk-slp') $('tk-slp').value=+(d/entry*100).toFixed(2); if(ae!=='tk-tpr') $('tk-tpr').value=tp>0?+(Math.abs(tp-entry)/d).toFixed(2):''; }
  if(ae!=='tk-risk') $('tk-risk').value=$('calc-risk').value;
  if(ae!=='tk-lev') $('tk-lev').value=$('calc-leverage').value;
  $('tk-go').textContent='⚡ '+($('tr-place').textContent||'অর্ডার দিন');
  const c=lastCalc;
  if(!c||c.symbol!==selectedSymbol){ box.className='notice'; box.textContent='Long বা Short চাপুন, SL% দিন, বাকি হিসাব নিজে হবে।'; return; }
  const plan=$('calc-plan'), wr=$('calc-warnings'), wbad=!!(wr&&wr.className==='warning');
  box.className=((plan&&plan.className==='warning')||wbad)?'warning':'notice';
  box.innerHTML=[`${c.side==='long'?'▲ Long':'▼ Short'} ${selectedSymbol.replace('USDT','/USDT')} · SL ${fmtPrice(c.sl)}${c.tp?' · TP '+fmtPrice(c.tp):''}`,`ঝুঁকি ${fmtMoney(c.risk)} · সাইজ ≈ ${c.size.toFixed(4)} · মার্জিন ${fmtMoney(c.margin)} (${c.lev}x)`].map(safe).join('<br>')+'<br>'+(plan?plan.innerHTML:'')+(wbad?'<br>'+wr.innerHTML:'');
}
let tkOk=false;   // set while the ticket itself has already asked the LIVE confirmation (avoids a second dialog)
function tkGo(){
  const own=!!tkLast&&String($('calc-entry').value)===tkLast.entry&&String($('calc-sl').value)===tkLast.sl;   // made by this card (not a structure-based SL sent from a signal)
  if(own){ if(!tkApply()) return toast('প্রাইস বা SL% নেই — Long/Short চাপুন ও SL% দিন।'); }   // re-price right before sending
  else if(!(+$('calc-sl').value>0)) return toast('আগে SL দিন (Long/Short চেপে SL% দিন)।');
  const b=$('tr-place'); if(b.disabled) return;
  const c=lastCalc; if(c&&c.symbol===selectedSymbol&&c.sl>0){   // never send an order whose stop would sit beyond the liquidation price
    const pm=planMetrics({side:c.side,entry:c.entry,sl:c.sl,tp:c.tp,lev:c.lev,bal:+$('calc-balance').value||1,rp:+$('calc-risk').value||1,fee:0,slip:0});
    if(pm.liqLevel==='danger') return toast('🔴 SL লিকুইডেশনের পরে পড়ছে। লিভারেজ কমান বা SL কাছে আনুন।');
  }
  const p=tradeParams(); if(p.env==='live'){   // one explicit confirmation for every LIVE order sent from the ticket
    const rk=lastCalc&&lastCalc.risk?' · ঝুঁকি '+fmtMoney(lastCalc.risk):'';
    if(!confirm('🔴 LIVE · '+EXCH[EX].name+(atbActive()?' · SMC Sequence setup':'')+'\n'+(p.side==='BUY'?'LONG':'SHORT')+' '+p.symbol+'\nSL '+p.sl+' | TP '+(p.tp||'নেই')+'\nLev '+p.leverage+'x | Risk '+p.riskPct+'%'+rk+'\n\nআসল টাকার অর্ডার পাঠাবেন?')) return;
    tkOk=true;
  }
  try{ b.click(); } finally{ tkOk=false; }
  const g=$('tk-go'); g.disabled=true; setTimeout(()=>{ g.disabled=false; },2500);
}
function setupTicket(){
  if(!$('tk-go')) return;
  const side=s=>{ $('calc-side').value=s; if(!tkApply()) toast('SL% দিন (যেমন 1)।'); };
  $('tk-long').addEventListener('click',()=>side('long')); $('tk-short').addEventListener('click',()=>side('short'));
  ['tk-slp','tk-tpr','tk-risk','tk-lev'].forEach(id=>$(id).addEventListener('input',tkApply));
  $('tk').addEventListener('click',e=>{ const b=e.target.closest&&e.target.closest('[data-tk-slp],[data-tk-tpr],[data-tk-risk]'); if(!b) return; if(b.dataset.tkSlp) $('tk-slp').value=b.dataset.tkSlp; if(b.dataset.tkTpr) $('tk-tpr').value=b.dataset.tkTpr; if(b.dataset.tkRisk) $('tk-risk').value=b.dataset.tkRisk; tkApply(); });
  $('tk-go').addEventListener('click',tkGo);
  tkRefresh();
}

/* ---------- ⚡ Scalp প্যানেল: এক পর্দায় দাম, LONG/SHORT ও খোলা পজিশন ---------- */
function setupScalp(){
  const css=document.createElement('style');
  css.textContent=`#sc-fab{position:fixed;right:12px;bottom:calc(78px + env(safe-area-inset-bottom,0px));z-index:61;width:54px;height:54px;border-radius:50%;border:0;background:var(--yellow);color:#111;font-size:24px;cursor:pointer}
#sc{position:fixed;left:0;right:0;bottom:0;height:var(--sc-h);z-index:100001;background:var(--bg);color:var(--text);overflow:auto;display:none;padding-bottom:env(safe-area-inset-bottom,0px)}
#sc .box{max-width:460px;margin:0 auto;padding:4px 10px;border-top:4px solid var(--green)}#sc.live .box{border-top-color:var(--red)}
:root{--sc-h:52dvh}
body.sc-on{overflow:hidden}body.sc-on #sc-fab{display:none}
body.sc-on #chart-section{display:flex!important;flex-direction:column;position:fixed!important;top:0;left:0;right:0;bottom:var(--sc-h);z-index:100000;margin:0!important;padding:env(safe-area-inset-top,0px) 0 0!important;border-radius:0;background:var(--bg)}
body.sc-on #chart-section>:not(.chart-frame){display:none!important}
body.sc-on #chart-section .chart-frame{flex:1;height:auto!important;min-height:0!important;border-radius:0}
body.sc-on #chart-section .pos-chart:not(.on){display:none}
@media(min-width:900px){#sc{left:auto;top:0;width:360px;height:auto;border-left:1px solid var(--line)}body.sc-on #chart-section{right:360px;bottom:0}}
#sc .set{display:none}#sc .set.show{display:block}
#sc .row{display:flex;gap:6px;align-items:center;margin:5px 0}#sc .row>*{flex:1;min-width:0}#sc .row>.fix{flex:0 0 auto}
#sc button,#sc select,#sc input{font-size:16px;padding:7px;border-radius:8px;border:1px solid var(--line);background:var(--panel2);color:var(--text)}
#sc .lbl{flex:0 0 52px;color:var(--muted);font-size:13px}#sc button.on{border-color:var(--yellow);color:var(--yellow)}
#sc .px{font-size:22px;font-weight:700;text-align:right}
#sc .go{font-size:19px;font-weight:700;padding:13px;border:0;color:#fff}#sc .go.l{background:var(--green)}#sc .go.s{background:var(--red)}
#sc button:disabled{opacity:.45}#sc .pos{border:1px solid var(--line);border-radius:8px;padding:8px;margin:8px 0}
#sc .msg{min-height:18px;text-align:center;font-size:14px}`;
  document.head.appendChild(css);
  const fab=document.createElement('button'); fab.id='sc-fab'; fab.type='button'; fab.textContent='⚡'; fab.title='Scalp প্যানেল';
  const el=document.createElement('div'); el.id='sc';
  const chips=(k,list)=>`<div class="row" data-k="${k}"><span class="lbl fix">${{slp:'SL %',tpr:'TP',risk:'Risk %',lev:'Lev'}[k]}</span>${list.map(v=>`<button type="button" data-v="${v}">${k==='tpr'?(v?v+'R':'নেই'):k==='lev'?v+'x':v}</button>`).join('')}</div>`;
  el.innerHTML=`<div class="box">
<div class="row"><b id="sc-title"></b><select id="sc-env"></select><button type="button" class="fix" id="sc-x">✕</button></div>
<div class="row"><input id="sc-sym" list="sc-list" autocapitalize="characters" autocomplete="off" placeholder="BTCUSDT"><datalist id="sc-list"></datalist><div class="px" id="sc-px">—</div></div>
<div class="row"><button type="button" id="sc-cfg"></button></div>
<div class="set" id="sc-set">
${chips('slp',[0.5,1,1.5,2])}${chips('tpr',[0,1,2,3])}${chips('risk',[0.25,0.5,1])}${chips('lev',[3,5,10,20])}
</div>
<div class="msg muted" id="sc-est"></div>
<div class="row"><button type="button" class="go l" data-go="BUY">▲ LONG</button><button type="button" class="go s" data-go="SELL">▼ SHORT</button></div>
<div class="msg" id="sc-msg"></div>
<div id="sc-pos"></div>
<div class="row" id="sc-danger"><button type="button" data-live="panic">🚨 সব বন্ধ (Panic)</button><button type="button" data-live="live_off">LIVE বন্ধ করুন</button></div>
</div>`;
  document.body.appendChild(fab); document.body.appendChild(el);

  const cfg={slp:1,tpr:2,risk:0.5,lev:5};
  try{ Object.assign(cfg,JSON.parse(localStorage.getItem('ctb-scalp')||'{}')); }catch(e){}
  let sym='', price=0, priceAt=0, acc=null, busy=false, timers=[];
  const open=()=>el.style.display==='block';
  const key=()=>EX+'|'+trEnv();
  const fresh=()=>price>0&&Date.now()-priceAt<5000;
  const newId=()=>window.crypto&&crypto.randomUUID?crypto.randomUUID():Date.now()+'-'+Math.random().toString(36).slice(2);
  const say=(t,bad)=>{ const m=$('sc-msg'); m.textContent=t; m.className='msg '+(bad?'red':'green'); };

  function draw(){
    const live=trEnv()==='live';
    el.classList.toggle('live',live);
    $('sc-title').textContent=(live?'🔴 LIVE':trEnv()==='demo'?'DEMO':'TESTNET')+' · '+EXCH[EX].name;
    el.querySelectorAll('[data-k] button').forEach(b=>b.classList.toggle('on',+b.dataset.v===cfg[b.parentNode.dataset.k]));
    $('sc-cfg').textContent=`⚙ SL ${cfg.slp}% · TP ${cfg.tpr?cfg.tpr+'R':'নেই'} · Risk ${cfg.risk}% · ${cfg.lev}x`;
    $('sc-px').textContent=fresh()?'$'+fmtPrice(price):'দাম আসছে…';
    el.querySelectorAll('[data-go]').forEach(b=>b.disabled=busy||!fresh());
    el.querySelectorAll('[data-act],[data-live]').forEach(b=>b.disabled=busy);
    $('sc-danger').style.display=live?'flex':'none';
    if(acc&&acc.balance>0){
      const loss=acc.balance*cfg.risk/100, notional=loss/(cfg.slp/100), fee=notional*(EX==='bybit'?0.00055:0.0005)*2;
      $('sc-est').textContent=`SL লাগলে ক্ষতি ≈ ${fmtMoney(loss)} + ফি ≈ ${fmtMoney(fee)} · মার্জিন ≈ ${fmtMoney(notional/cfg.lev)}`;
    } else $('sc-est').textContent='';
  }
  function drawPos(){
    const box=$('sc-pos');
    if(!acc){ box.innerHTML='<div class="msg muted">পজিশন আনা হচ্ছে…</div>'; return; }
    box.innerHTML=acc.positions.map(p=>`<div class="pos"><div class="row"><b>${safe(p.symbol)}</b><span class="fix ${p.amt>0?'green':'red'}">${p.amt>0?'Long':'Short'} ${Math.abs(p.amt)}</span><span class="fix ${p.pnl>=0?'green':'red'}">${fmtMoney(p.pnl)}</span></div><div class="row"><button type="button" data-act="close" data-s="${safe(p.symbol)}">Close</button><button type="button" data-act="close_half" data-s="${safe(p.symbol)}">50%</button>${EX==='bybit'?`<button type="button" data-act="breakeven" data-s="${safe(p.symbol)}">BE</button>`:''}</div></div>`).join('')||'<div class="msg muted">কোনো খোলা পজিশন নেই</div>';
    draw();
  }
  async function loadPrice(){
    const s=sym, ex=EX;
    try{
      const r=await fetch(ex==='bybit'?`https://api.bybit.com/v5/market/tickers?category=linear&symbol=${encodeURIComponent(s)}`:`https://fapi.binance.com/fapi/v1/ticker/price?symbol=${encodeURIComponent(s)}`,{cache:'no-store'});
      const j=await r.json(), v=+(ex==='bybit'?j.result.list[0].lastPrice:j.price);
      if(s===sym&&ex===EX&&v>0){ price=v; priceAt=Date.now(); }
    }catch(e){}
    draw();
  }
  async function loadAcc(){
    const k=key();
    try{ const a=await tradeCall({action:'account',env:trEnv()}); if(k!==key()) return; acc=a; drawPos(); }
    catch(e){ if(k===key()){ acc=null; $('sc-pos').innerHTML=`<div class="msg red">${safe(e.message)}</div>`; } }
  }
  function setSym(s){
    s=String(s||'').trim().toUpperCase(); if(!s) return;
    if(!s.endsWith('USDT')) s+='USDT';
    sym=s; price=0; priceAt=0; $('sc-sym').value=s; selectSymbol(s); loadPrice();
  }
  function stop(){ timers.forEach(clearInterval); timers=[]; el.style.display='none'; document.body.classList.remove('sc-on'); }
  async function run(label,body,done){
    if(busy) return;
    busy=true; say(label+'…'); draw();
    const t=Date.now();
    try{ const r=await tradeCall(body); say(done(r)+` (${((Date.now()-t)/1000).toFixed(1)} সে.)`,!!(r&&(r.warning||r.ok===false))); }
    catch(e){ say(e.message,true); }
    await loadAcc();
    setTimeout(()=>{ busy=false; draw(); },800);
  }

  fab.addEventListener('click',()=>{
    if(!user||!access||!access.canTrade){ toast('আগে লগইন করুন; ট্রেডিং অনুমতি লাগবে।'); return; }
    el.style.display='block'; document.body.classList.add('sc-on');
    $('sc-env').innerHTML=$('tr-env').innerHTML; $('sc-env').value=$('tr-env').value;
    $('sc-list').innerHTML=[...tickers.keys()].filter(s=>s.endsWith('USDT')).sort().map(s=>`<option value="${safe(s)}"></option>`).join('');
    acc=null; say(''); drawPos(); setSym(selectedSymbol); loadAcc();
    timers.forEach(clearInterval);
    timers=[setInterval(()=>{ if(!document.hidden) loadPrice(); },1500), setInterval(()=>{ if(!document.hidden&&!busy) loadAcc(); },6000)];
  });
  $('sc-x').addEventListener('click',stop);
  $('sc-sym').addEventListener('change',e=>setSym(e.target.value));
  $('sc-env').addEventListener('change',e=>{ $('tr-env').value=e.target.value; $('tr-env').dispatchEvent(new Event('change')); acc=null; say(''); drawPos(); draw(); loadAcc(); });
  el.addEventListener('click',e=>{
    const b=e.target.closest('button'); if(!b||b.disabled) return;
    const env=trEnv(), live=env==='live';
    if(b.id==='sc-cfg'){ $('sc-set').classList.toggle('show'); return; }
    if(b.dataset.v!==undefined){ cfg[b.parentNode.dataset.k]=+b.dataset.v; try{ localStorage.setItem('ctb-scalp',JSON.stringify(cfg)); }catch(x){} draw(); return; }
    if(b.dataset.go){
      if(!fresh()) return say('দাম পুরোনো, একটু অপেক্ষা করুন',true);
      const side=b.dataset.go, d=price*cfg.slp/100*(side==='BUY'?1:-1), symbol=sym;
      const body={action:'order',env,symbol,side,sl:roundPx(price-d),tp:cfg.tpr?roundPx(price+d*cfg.tpr):0,leverage:cfg.lev,riskPct:cfg.risk,refPrice:price,maxSlipPct:0.5,clientId:newId()};
      if(live&&!confirm(`🔴 LIVE ${side==='BUY'?'LONG':'SHORT'} ${symbol}\nSL ${body.sl} | TP ${body.tp||'নেই'} | ${cfg.lev}x | Risk ${cfg.risk}%\nঅর্ডার পাঠাবেন?`)) return;
      return run('অর্ডার পাঠানো হচ্ছে',body,r=>`${r.side==='BUY'?'LONG':'SHORT'} ${r.qty} ${r.symbol} @ ${fmtPrice(r.fill||r.mark)}, SL ${r.sl}${r.warning?' ⚠️ '+r.warning:''}`);
    }
    if(b.dataset.act){
      const act=b.dataset.act, symbol=b.dataset.s, name={close:'পুরো Close',close_half:'৫০% Close',breakeven:'SL break-even-এ'}[act];
      if(live&&!confirm(`🔴 LIVE ${symbol}: ${name}?`)) return;
      return run(name,{action:act,env,symbol,clientId:newId()},r=>r.warning?'⚠️ '+r.warning:act==='close'?`${symbol} বন্ধ হয়েছে`:act==='close_half'?`${symbol}: ${r.closedQty} বন্ধ, বাকি ${r.remaining}`:`${symbol}: SL ${r.sl}${r.already?' (আগে থেকেই)':''}`);
    }
    if(b.dataset.live==='panic'){ if(confirm('🚨 সব LIVE পজিশন বন্ধ, সব অর্ডার বাতিল ও LIVE বন্ধ করবেন?')) run('সব বন্ধ করা হচ্ছে',{action:'panic',env:'live'},r=>r.ok?`বন্ধ হয়েছে (${r.closed.length})`:'⚠️ বাকি আছে: '+r.failed.join(' ; ')); return; }
    if(b.dataset.live==='live_off') run('LIVE বন্ধ করা হচ্ছে',{action:'live_off',env:'live'},()=>'LIVE অর্ডার বন্ধ');
  });
}

/* ---------- Trade Panel ---------- */
const VPS_TRADE='https://atbpro-trade.duckdns.org';   // '' করে দিলে সব আবার Supabase-এ যাবে
const VPS_ACTIONS=['account','order','close','close_half','breakeven'];
const VPS_LIVE=false;   // LIVE সরানোর দিন true হবে (server-এ ALLOW_LIVE=true-সহ)। তার আগে LIVE পুরোটা Supabase-এ
// live_off শুধু database বদলায়, তাই সবসময় Supabase-এ। LIVE সরলে বাকি সব LIVE অনুরোধ (key, live_on, panic-সহ) server-এ যায়
const viaVps=p=>((p.env==='demo'||p.env==='testnet')&&VPS_ACTIONS.includes(p.action))||(VPS_LIVE&&p.env==='live'&&p.action!=='live_off');
async function supaCall(payload){
  const {data,error}=await sb.functions.invoke('trade',{body:payload});
  if(error){ let m=error.message; try{ const j=await error.context.json(); if(j&&j.error) m=j.error; }catch(e){} throw new Error(m); }
  return data;
}
async function vpsCall(payload){
  if(!VPS_TRADE) return supaCall(payload);
  const {data:{session}}=await sb.auth.getSession();
  if(!session) throw new Error('আগে লগইন করুন');
  const ac=new AbortController(), timer=setTimeout(()=>ac.abort(),payload.action==='close'||payload.action==='panic'?12000:25000);
  let res, data;
  try{
    res=await fetch(VPS_TRADE,{method:'POST',signal:ac.signal,headers:{'Content-Type':'application/json',Authorization:'Bearer '+session.access_token,apikey:SB_KEY},body:JSON.stringify(payload)});
    data=await res.json();
  }catch(e){
    // শুধু পড়ার অনুরোধ Supabase দিয়ে আবার চেষ্টা হয়। order/close নিজে থেকে আবার পাঠানো হয় না, নাহলে দুবার যেতে পারে
    // পড়া, পুরো Close আর Panic দুবার গেলেও নতুন পজিশন খোলে না, তাই এগুলোও Supabase দিয়ে আবার চেষ্টা হয়
    if(['account','close','panic'].includes(payload.action)) return supaCall(payload);
    throw new Error('Server থেকে উত্তর আসেনি; কাজটা হয়েছে কিনা নিশ্চিত নয়। আবার চাপার আগে পজিশন দেখে নিন');
  }finally{ clearTimeout(timer); }
  if(!res.ok&&payload.action==='panic') return supaCall(payload);
  if(!res.ok) throw new Error((data&&data.error)||('Server error '+res.status));
  return data;
}
async function tradeCall(body){
  if(!sb||!user) throw new Error('আগে লগইন করুন');
  const payload=body.action==='whoami'?body:{ex:EX,...body};
  // Demo-র ট্রেডিং অনুরোধ যায় VPS server-এ; LIVE, Testnet, key ও admin অনুরোধ আগের মতো Supabase-এ
  let data;
  if(viaVps(payload)) data=await vpsCall(payload);
  else data=await supaCall(payload);
  if(data&&data.error) throw new Error(data.error);
  // FIX: auto-journal on successful order
  if(body.action==='order' && data && data.ok && data.symbol){
    try{ addAutoJournal(data,body); persist(); renderJournal(); }catch(e){}
  }
  return data;
}
const trMsg=(t,bad)=>{const e=$('tr-msg'); e.textContent=t; e.className='notice '+(bad?'red':'green'); const m=$('api-msg'); m.textContent=t; m.className=e.className; m.style.display='';};
const trEnv=()=>{ const v=$('tr-env').value; return v==='live'?'live':(v==='demo'?'demo':'testnet'); };
function tradeParams(){
  const side=$('calc-side').value==='short'?'SELL':'BUY';
  return {env:trEnv(),symbol:selectedSymbol,side,sl:+$('calc-sl').value,tp:+$('calc-tp').value||0,leverage:+$('calc-leverage').value||1,riskPct:+$('calc-risk').value};
}
const TR_ENVS={binance:[['testnet','Testnet (নকল টাকা)'],['live','🔴 LIVE (আসল টাকা)']],bybit:[['demo','Demo (ভার্চুয়াল)'],['testnet','Testnet'],['live','🔴 LIVE (আসল টাকা)']]};
const ENV_LBL={testnet:'TESTNET',demo:'DEMO',live:'LIVE'};
let trEnvFor='';
function fillTrEnv(){
  const sel=$('tr-env'); if(!sel) return;
  const cur=sel.value, list=TR_ENVS[EX]||TR_ENVS.binance, keep=trEnvFor===EX&&list.some(x=>x[0]===cur);
  sel.innerHTML=''; list.forEach(([v,t])=>{ const o=document.createElement('option'); o.value=v; o.textContent=t; sel.appendChild(o); });
  sel.value=keep?cur:list[0][0]; trEnvFor=EX;
}
function showTradePreview(){
  try{ renderAtbBanner(); }catch(e){}
  const p=tradeParams(); if($('tr-sym')) $('tr-sym').textContent=p.symbol.replace('USDT','/USDT');
  if($('tr-preview')) $('tr-preview').textContent=`${EXCH[EX].name} · ${p.env==='live'?'🔴 ':''}${ENV_LBL[p.env]} · ${p.side==='BUY'?'Long':'Short'} ${p.symbol} · SL ${p.sl||'—'} · TP ${p.tp||'—'} · ${p.leverage}x · Risk ${p.riskPct}% · মার্কেট এন্ট্রি`;
}
async function trStatus(){
  const env=trEnv(), live=env==='live', nm=EXCH[EX].name;
  $('tr-banner').style.display=live?'':'none'; $('tr-live-ctl').style.display=live?'':'none';
  $('tr-banner').textContent=`🔴 ${nm} LIVE মোড: এখানকার অর্ডার আসল টাকায় যাবে।`;
  $('tr-badge').textContent=live?`🔴 ${nm} LIVE`:env==='demo'?`${nm} DEMO`:`${nm} TESTNET`; $('tr-badge').className=live?'badge live':'badge'; { const tp=$('trade-panel'); tp.classList.remove('env-live','env-demo','env-testnet'); tp.classList.add(live?'env-live':env==='demo'?'env-demo':'env-testnet'); const dh=document.querySelector('#tr-pos-dock h3'); if(dh) dh.textContent='Open Positions · '+(live?'LIVE':env==='demo'?'DEMO':'TESTNET'); }
  $('tr-place').textContent=live?`🔴 Place LIVE Order`:env==='demo'?'Place Order (Demo)':'Place Order (Testnet)';
  if(!user||!access||!access.canTrade) return;
  try{
    const s=await tradeCall({action:'status',env}), l=s.limits, h=(s.keys||{})[env];
    $('tr-key-state').innerHTML=`<b>${safe(nm)} ${safe(ENV_LBL[env]||env)} API Key:</b> ${h?`<span class="green">সংরক্ষিত ✓ (••••${safe(h)})</span>`:'<span class="red">সংরক্ষিত নেই, নিচে আপনার নিজের Key দিন</span>'}`;
    fillLimits(l);
    lastLimits=l; lastRisk=s.risk||null; lastLiveEnabled=(typeof s.liveEnabled==='boolean')?s.liveEnabled:null; lastLiveCfgErr=s.liveConfigError||'';
    renderRiskWarnings(); renderCalcWarnings();
    if(!live) return;
    $('tr-live-state').innerHTML=`<b class="${s.liveEnabled?'green':'red'}">${safe(nm)} LIVE: ${s.liveEnabled?'চালু':'বন্ধ'}</b>${s.liveConfigured?'':' · <b class="red">LIVE Key নেই</b>'}<br>আপনার সীমা: ঝুঁকি ≤ ${safe(l.maxRiskPct)}% · লিভ ≤ ${safe(l.maxLeverage)}x · মূল্য ${l.maxNotional>0?'≤ $'+safe(l.maxNotional):'সীমাহীন'} · পজিশন ${l.maxPositions>0?'≤ '+safe(l.maxPositions):'সীমাহীন'} · দিনে ${l.maxTradesPerDay>0?'≤ '+safe(l.maxTradesPerDay):'সীমাহীন'} · দৈনিক লস ${l.dailyLossPct>0?safe(l.dailyLossPct)+'%':'বন্ধ'} · SL ≥ ${safe(l.minSlPct)}%`;
  }catch(e){ if(live) $('tr-live-state').textContent=e.message; else $('tr-key-state').textContent=e.message; }
}

// ---- position overlay (VISUAL ONLY: reads positions already fetched by refreshTrade; never sends/cancels orders) ----
let chartView='tv', overlayPositions=[];
function buildOverlayPositions(rows,env){
  const out=[];
  (Array.isArray(rows)?rows:[]).forEach(p=>{
    const amt=Number(p.amt), entry=Number(p.entry); if(!p||!p.symbol||!Number.isFinite(amt)||amt===0||!(entry>0)) return;
    const side=amt>0?'long':'short';
    // SL/TP/leverage: use the exchange payload if it has them, otherwise the app's own auto-journal row for that real order. Never invented.
    const j=[...journal].reverse().find(t=>t&&t.open&&t.symbol===p.symbol&&t.ex===EX&&(!t.env||t.env===env)&&((t.side==='Long')===(side==='long')));
    const num=v=>{ const n=Number(v); return n>0?n:0; };
    const sl=num(p.sl??p.stopLoss??p.stop_loss)||(j?num(j.sl):0), tp=num(p.tp??p.takeProfit??p.take_profit)||(j?num(j.tp):0), lev=num(p.leverage??p.lev)||(j?num(j.lev):0);
    const live=tickers.get(p.symbol), mark=(live&&live.lastPrice>0)?live.lastPrice:(Number(p.mark)||entry);
    const idx=p.positionIdx??p.positionSide??p.posSide??'';
    out.push({key:p.symbol+'|'+side+'|'+idx,symbol:p.symbol,side,qty:Math.abs(amt),entry,mark,pnl:Number.isFinite(Number(p.pnl))?Number(p.pnl):(mark-entry)*amt,lev,sl,tp});
  });
  return out;
}
function syncOverlay(){
  const n=overlayPositions.filter(p=>p.symbol===selectedSymbol).length, c=$('pos-view-count'); if(c) c.textContent=overlayPositions.length?'('+n+'/'+overlayPositions.length+')':'';
  if(window.CTBPos) CTBPos.setPositions(overlayPositions);
}
function setChartView(v){
  chartView=v; const tv=$('tradingview_chart'), pc=$('pos-chart'), b=$('pos-view-toggle'); if(!tv||!pc) return;
  tv.style.display=v==='pos'?'none':''; pc.classList.toggle('on',v==='pos'); b.classList.toggle('active',v==='pos');
  if(window.CTBPos){ if(v==='pos'){ CTBPos.setSymbol(selectedSymbol,selectedInterval); CTBPos.show(); } else CTBPos.hide(); }
}
// Layout only: on wide screens the existing positions table (same element, same ids/handlers) is shown under the chart; narrow screens keep it inside the ticket.
function setupPosDock(){
  const dock=$('tr-pos-dock'), tb=$('tr-table'); if(!dock||!tb||!window.matchMedia) return;
  const wrap=tb.closest('.table-wrap'); if(!wrap) return; const home=wrap.parentNode;
  const box=document.createElement('div'); box.id='tr-pos-wrap'; home.insertBefore(box,wrap);
  const ex=document.createElement('div'); ex.id='tr-exposure'; ex.className='small muted'; ex.style.margin='0 0 8px'; box.appendChild(ex); box.appendChild(wrap);
  const marker=document.createComment('tr-pos-home'); home.insertBefore(marker,box);
  const mq=window.matchMedia('(min-width:1180px)');
  const place=()=>{ if(mq.matches){ dock.appendChild(box); box.style.marginTop='0'; } else { home.insertBefore(box,marker.nextSibling); box.style.marginTop='12px'; } };
  (mq.addEventListener?mq.addEventListener('change',place):mq.addListener(place)); place();
}
function initOverlay(){
  const b=$('pos-view-toggle'); if(!b||!window.CTBPos) return;
  CTBPos.init({container:$('pos-chart'),getKlines:(sym,tf)=>klines(sym,tf,500),theme:settings.theme,t:(k)=>(window.CTBI18n?CTBI18n.t(k):k),onPick:sym=>selectSymbol(sym)});
  CTBPos.setSymbol(selectedSymbol,selectedInterval);
  b.addEventListener('click',()=>setChartView(chartView==='pos'?'tv':'pos'));
}
let trBusy=false, trAgain=false, trFails=0, trPauseUntil=0;
const TR_AUTO_MS=5000;
const trAutoOn=()=>{ try{ return localStorage.getItem('ctb-trauto')!=='0'; }catch(e){ return true; } };
async function refreshTrade(silent){
  if(trBusy){ trAgain=true; return; } trBusy=true;
  if(!silent) showTradePreview();
  const envNow=trEnv(), exNow=EX;
  try{
    const a=await tradeCall({action:'account',env:envNow});
    if(envNow!==trEnv()||exNow!==EX) return;
    balancesByEnv[exNow][envNow]=a.balance; balanceSyncReady=true; syncBalanceUI(); renderRiskWarnings(); syncJournalPnl();
    $('tr-bal').textContent=fmtMoney(a.balance); $('tr-avail').textContent=fmtMoney(a.available); $('tr-count').textContent=a.positions.length; overlayPositions=buildOverlayPositions(a.positions,envNow); dashAcctAt=Date.now(); syncOverlay(); renderDashSummary(); checkPositionAlerts(overlayPositions,EX+'|'+envNow); renderExposure();
    $('tr-table').innerHTML=a.positions.map(p=>`<tr><td>${safe(p.symbol)}</td><td class="${p.amt>0?'green':'red'}">${p.amt>0?'Long':'Short'} ${Math.abs(p.amt)}</td><td>$${fmtPrice(p.entry)}</td><td>$${fmtPrice(p.mark)}</td><td class="${p.pnl>=0?'green':'red'}">${fmtMoney(p.pnl)}</td><td><button data-close-pos="${safe(p.symbol)}">Close</button> <button data-half-pos="${safe(p.symbol)}">50%</button>${EX==='bybit'?` <button data-be-pos="${safe(p.symbol)}">BE</button>`:''}</td></tr>`).join('')||'<tr><td colspan="6" class="empty">কোনো খোলা পজিশন নেই।</td></tr>';
    const hadErr=trFails>0; trFails=0; $('tr-updated').textContent='শেষ আপডেট: '+new Date().toLocaleTimeString();
    if(!silent||hadErr) trMsg(hadErr?'আবার সংযুক্ত।':'আপডেট হয়েছে।');
  }catch(e){
    trFails++;
    if(!silent||trFails===1) trMsg(e.message,true);
    if(silent&&(trFails>=3||/অনেক বেশি/.test(e.message))){ trPauseUntil=Date.now()+60000; trMsg('অটো-রিফ্রেশ ১ মিনিট থেমেছে: '+e.message,true); }
  }finally{ trBusy=false; if(trAgain){ trAgain=false; setTimeout(()=>refreshTrade(true),50); } }
}
function trAutoTick(){
  if(!trAutoOn()||document.hidden||!user) return;
  if(trPauseUntil){ if(Date.now()<trPauseUntil) return; trPauseUntil=0; trFails=0; }
  const tp=$('trade-panel'); if(!tp||tp.style.display==='none') return;
  refreshTrade(true);
}
function setupTrade(){
  $('tr-auto').checked=trAutoOn();
  $('tr-auto').addEventListener('change',e=>{ try{ localStorage.setItem('ctb-trauto',e.target.checked?'1':'0'); }catch(x){} if(e.target.checked){ trPauseUntil=0; trFails=0; trAutoTick(); } });
  document.addEventListener('visibilitychange',()=>{ if(!document.hidden) trAutoTick(); });
  setInterval(trAutoTick,TR_AUTO_MS);
  $('tr-refresh').addEventListener('click',refreshTrade);
  ['calc-side','calc-sl','calc-tp','calc-leverage','calc-risk'].forEach(i=>$(i).addEventListener('input',showTradePreview));
  $('api-env').innerHTML=$('tr-env').innerHTML; $('api-env').value=$('tr-env').value;
  $('api-env').addEventListener('change',e=>{ $('tr-env').value=e.target.value; $('tr-env').dispatchEvent(new Event('change')); });
  $('tr-env').addEventListener('change',()=>{ $('api-env').value=$('tr-env').value; $('api-msg').style.display='none'; });
  $('tr-env').addEventListener('change',()=>{ overlayPositions=[]; syncOverlay(); lastRisk=null; lastLiveEnabled=null; trStatus(); syncBalanceUI(); renderRiskWarnings(); refreshTrade(); });
  $('tr-place').addEventListener('click',async()=>{
    const p=tradeParams(), live=p.env==='live'; showTradePreview();
    const seen=tickers.get(p.symbol), refPrice=seen&&seen.lastPrice>0?seen.lastPrice:0;   // ট্যাপের মুহূর্তের দাম, slippage guard-এর জন্য
    if(!(p.sl>0)) return trMsg('Calculator-এ Stop Loss দিন।',true);
    if(live&&(settings.liveConfirm||atbActive())&&!tkOk&&!confirm(`🔴 LIVE · ${EXCH[EX].name}${atbActive()?' · SMC Sequence setup':''} · ${p.side==='BUY'?'Long':'Short'} ${p.symbol}\nSL ${p.sl} | TP ${p.tp||'নেই'}\nLev ${p.leverage}x | Risk ${p.riskPct}%${confirmLimitsText(p)}\n\nঅর্ডার পাঠাবেন?`)) return;   // শুধু এক ট্যাপ (OK/Cancel), কিছু টাইপ করতে হয় না
    trMsg('অর্ডার পাঠানো হচ্ছে…'); const btn=$('tr-place'); btn.disabled=true;
    try{ const r=await tradeCall({action:'order',...p,refPrice,maxSlipPct:0.5,clientId:(window.crypto&&crypto.randomUUID?crypto.randomUUID():Date.now()+'-'+Math.random().toString(36).slice(2))}); atbLoaded=null; renderAtbBanner(); trMsg(`সফল${live?' (LIVE)':''}: ${r.side} ${r.qty} ${r.symbol} @~${fmtPrice(r.fill||r.mark)}${r.warning?' ⚠️ '+r.warning:''}`,!!r.warning); refreshTrade(); }
    catch(e){ trMsg(e.message,true); }
    finally{ setTimeout(()=>{ btn.disabled=false; },2500); }
  });
  $('tr-keycheck').addEventListener('click',async()=>{
    try{ const k=await tradeCall({action:'keycheck',env:'live'}); trMsg((k.ok?'✅ Key ঠিক ':'❌ '+k.problems.join(' | ')+' ')+(k.warnings&&k.warnings.length?'⚠️ '+k.warnings.join(' | '):''),!k.ok); }catch(e){ trMsg(e.message,true); }
  });
  $('tr-live-on').addEventListener('click',async()=>{
    const t=prompt('LIVE চালু করতে লিখুন: ENABLE LIVE'); if(t!=='ENABLE LIVE') return trMsg('মেলেনি।',true);
    try{ await tradeCall({action:'live_on',env:'live',confirm:t}); trMsg('LIVE চালু।'); }catch(e){ trMsg(e.message,true); } trStatus();
  });
  $('tr-live-off').addEventListener('click',async()=>{ try{ await tradeCall({action:'live_off',env:'live'}); trMsg('LIVE বন্ধ।'); }catch(e){ trMsg(e.message,true); } trStatus(); });
  $('tr-panic').addEventListener('click',async()=>{
    if(!confirm('🛑 সব LIVE পজিশন বন্ধ?')) return;
    try{ const r=await tradeCall({action:'panic',env:'live'}); trMsg(r.ok?`জরুরি বন্ধ সম্পন্ন (${r.closed.length})।`:'⚠️ কিছু বন্ধ হয়নি: '+r.failed.join(' ; '),!r.ok); if(r.warnings&&r.warnings.length) toast('⚠️ '+r.warnings.join(' ; ')); }catch(e){ trMsg('🚨 '+e.message,true); }
    refreshTrade(); trStatus();
  });
  $('tr-table').addEventListener('click',async e=>{
    const x=e.target.closest('[data-half-pos],[data-be-pos]');
    if(x){
      const half=!!x.dataset.halfPos, sym=half?x.dataset.halfPos:x.dataset.bePos, env=trEnv();
      if(!confirm(`${env==='live'?'🔴 LIVE · ':''}${sym}: ${half?'অর্ধেক (৫০%) বন্ধ করবেন?':'SL break-even-এ (entry + ফি) সরাবেন?'}`)) return;
      x.disabled=true;
      try{ const r=await tradeCall({action:half?'close_half':'breakeven',env,symbol:sym,clientId:(window.crypto&&crypto.randomUUID?crypto.randomUUID():Date.now()+'-'+Math.random().toString(36).slice(2))}); trMsg(half?`${sym}: ${r.closedQty} বন্ধ হয়েছে, বাকি ${r.remaining}`:r.already?`${sym}: SL আগে থেকেই break-even বা তার ভালো জায়গায় (${r.sl})`:`${sym}: SL এখন ${r.sl}`); refreshTrade(); }
      catch(err){ trMsg(err.message,true); }
      finally{ x.disabled=false; }
      return;
    }
    const b=e.target.closest('[data-close-pos]'); if(!b||!confirm(b.dataset.closePos+' বন্ধ করবেন?')) return;
    try{ const rc=await tradeCall({action:'close',env:trEnv(),symbol:b.dataset.closePos}); trMsg(rc&&rc.warning?'⚠️ '+rc.warning:'বন্ধ হয়েছে।',!!(rc&&rc.warning)); if(!(rc&&rc.warning)){ overlayPositions=overlayPositions.filter(p=>p.symbol!==b.dataset.closePos); syncOverlay(); } refreshTrade(); }catch(err){ trMsg(err.message,true); }
  });
  trStatus();
}

/* ---------- Sanitize + Init ---------- */
const TFS=['5m','15m','1h','4h','1d'];
function sanitizeState(){
  watchlist=[...new Set((Array.isArray(watchlist)?watchlist:[]).map(x=>normSymbol(x)).filter(x=>/^[A-Z0-9]{2,20}USDT$/.test(x)))].slice(0,50); if(!watchlist.length) watchlist=[...defaultPairs];
  journal=(Array.isArray(journal)?journal:[]).filter(t=>t&&typeof t==='object').slice(0,5000).map(t=>({id:Number(t.id)||Date.now(),date:String(t.date||'').slice(0,10),symbol:String(t.symbol||'').slice(0,30),side:t.side==='Short'?'Short':'Long',setup:String(t.setup||'').slice(0,60),pnl:Number(t.pnl)||0,open:t.open===true,ts:Number(t.ts)||0,env:['testnet','demo','live'].includes(t.env)?t.env:'',ex:t.ex==='bybit'?'bybit':'binance',risk:(Number(t.risk)>0&&Number(t.risk)<1e9)?Number(t.risk):0,session:['Asia','London','NewYork','Other'].includes(t.session)?t.session:'',note:String(t.note||'').slice(0,200),...(t.disc&&typeof t.disc==='object'?{disc:['plan','sl','over','emo','viol'].reduce((o,k)=>{ o[k]=t.disc[k]===true; return o; },{})}:{}),...['sl','tp','lev','qty'].reduce((o,k)=>{ const v=Number(t[k]); if(v>0&&v<1e12) o[k]=v; return o; },{}),...(Number.isFinite(Number(t.rMultiple))&&t.rMultiple!==null&&t.rMultiple!==''&&Math.abs(Number(t.rMultiple))<1000?{rMultiple:Number(t.rMultiple)}:{})}));
  alerts=(Array.isArray(alerts)?alerts:[]).filter(a=>a&&typeof a==='object').slice(0,200).map(a=>{ a.id=Number(a.id)||Date.now(); a.symbol=normSymbol(a.symbol||''); if(!EXCH[a.ex]) a.ex='binance'; if(a.tf&&!TFS.includes(a.tf)) a.tf='15m'; return a; });
  settings.refresh=Math.min(300000,Math.max(5000,Number(settings.refresh)||30000)); settings.balance=Math.max(0,Number(settings.balance)||0);
  settings.ltfConfirm=settings.ltfConfirm===true; settings.liveConfirm=settings.liveConfirm===true;
  if(!TFS.includes(settings.interval)) settings.interval='15m'; settings.symbol=normSymbol(settings.symbol||'BTCUSDT'); if(!['dark','light'].includes(settings.theme)) settings.theme='dark'; if(!EXCH[settings.exchange]) settings.exchange='binance'; EX=settings.exchange;
}
function init(){
  sanitizeState(); EX=EXCH[settings.exchange]?settings.exchange:'binance';
  const lg=document.querySelector('.brand-logo'); if(lg){ const hide=()=>{ lg.style.display='none'; }; lg.addEventListener('error',hide); if(lg.complete&&lg.naturalWidth===0) hide(); }
  applyTheme(); if(window.CTBI18n){ const sv=CTBI18n.getLang(); if(sv!==settings.language && (settings.language==='bn'||settings.language==='en')) CTBI18n.setLang(settings.language,true); }
  $('j-date').value=new Date().toISOString().slice(0,10);
  $('setting-balance').value=settings.balance;
  $('setting-refresh').value=String(settings.refresh); $('setting-language').value=settings.language;
  $('setting-ltf').checked=!!settings.ltfConfirm; $('setting-live-confirm').checked=!!settings.liveConfirm;   // reflect saved toggles at startup (previously only after a cloud load, so Save could silently switch them off)
  // Bridge for the SMC Sequence Scanner (atb/ctb-ui.js): shared rate-limit budget + Alert Center. It cannot place orders.
  window.CTBBridge={ openChart:(sym,exKey)=>{ if(!/^[A-Z0-9]{2,20}USDT$/.test(sym)||!EXCH[exKey]) return false; if(exKey!==EX){ if(!confirm(`Switch CTB to ${EXCH[exKey].name}? (Market data, positions and the Trade Panel will switch; the environment resets to the safe default.)`)) return false; switchExchange(exKey); const sel=$('ex-select'); if(sel) sel.value=EX; } selectSymbol(sym); goPanel('chart-section'); return true; }, limited:(ex,cost,run)=>mdClient?mdClient.limited(ex,cost,run):run(), alert:msg=>pushAlertLog(String(msg).slice(0,300)), toast:m=>toast(String(m).slice(0,300)), loadTicket:atbLoadTicket, telegram:(msg,v)=>alertsCall({action:'atb_notify',setup:{exchange:v.exchange,symbol:v.symbol,side:v.side,entry:v.entry,sl:v.sl,tp:v.tp,rr:v.rr}}) };
  initOverlay(); setupPosDock(); setupMarketTabs(); setupBackup(); setupEvents(); setupAuth(); setupTrade(); setupScalp(); setupAccess(); setupBalanceWarn(); setupAlerts(); setupNav(); setupWorkspaces(); setupExchange(); setupCalcCopy(); setupPWA(); setupAutopilot(); setupBacktest(); setupTelegram(); setupTicket();
  if($('fib-scan')) $('fib-scan').addEventListener('click',runFibScan);
  renderWatchlist(); renderMiniCards(); renderJournal(); renderAlerts(); updateKillZones();
  selectedSymbol=normSymbol(settings.symbol||'BTCUSDT'); selectedInterval=settings.interval||'15m';
  document.querySelectorAll('#timeframes button').forEach(b=>b.classList.toggle('active',b.dataset.interval===selectedInterval));
  fetchGlobal(); fetchMarket(); connectSocket();
  selectSymbol(selectedSymbol);
  refreshTimer=setInterval(fetchMarket,settings.refresh);
  setInterval(updateKillZones,10000);
  setInterval(()=>{ if(!document.hidden) runFunding(); },60000);
  setInterval(checkIndicatorAlerts,60000);
  setInterval(fetchGlobal,300000);
  syncBalanceUI(); renderRiskWarnings(); renderCalcWarnings();
}
init();
})();
