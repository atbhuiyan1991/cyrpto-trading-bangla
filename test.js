const E = require('./engine-load')('/home/claude/proj/cyrpto-trading-bangla-main/atb');
const B = require('./core.js');
const assert = require('assert');
function rng(seed){let a=seed;return()=>{a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296}}
function gauss(r){return Math.sqrt(-2*Math.log(r()+1e-12))*Math.cos(2*Math.PI*r())}
function synth(seed, days, p0=10, sig=0.0009){
  const r=rng(seed), out=[]; let p=p0; const t0=Date.UTC(2026,10,1);
  for(let i=0;i<days*1440;i++){
    const reg = 1+0.8*Math.sin(i/700+seed);              // volatility regime
    const o=p; p=Math.max(0.5,p*(1+gauss(r)*sig*reg)); const c=p;
    const h=Math.max(o,c)*(1+Math.abs(gauss(r))*sig*0.6), l=Math.min(o,c)*(1-Math.abs(gauss(r))*sig*0.6);
    out.push({openTime:t0+i*60000,closeTime:t0+i*60000+59999,open:o,high:h,low:l,close:c,volume:6000+r()*3000});
  }
  return out;
}
let pass=0; const ok=(c,m)=>{assert(c,m);pass++;console.log('PASS',m)};

// 1. aggregation correctness
const a=synth(1,3); const m5=B.aggregate(a,5), d=B.aggregate(a,1440);
ok(m5.length===3*288 && d.length===3,'aggregate counts');
ok(m5[0].high===Math.max(...a.slice(0,5).map(x=>x.high)) && m5[0].low===Math.min(...a.slice(0,5).map(x=>x.low)) && m5[0].open===a[0].open && m5[0].close===a[4].close,'5m OHLC exact');
ok(d[1].close===a[2879].close && d[1].closeTime===a[1440].openTime+1440*60000-1,'daily OHLC/closeTime');
// gap handling
const g=a.slice(); g.splice(100,1); ok(B.aggregate(g,5).length===3*288-1,'incomplete bucket dropped');

// 2. run on synthetic data, no crashes, invariants
const btc=synth(99,25,50000,0.0004);
let all=[]; const t0=Date.now();
for(let s=1;s<=8;s++){
  const c1=synth(s,25);
  const {trades,diag}=B.backtestSymbol({symbol:'S'+s+'USDT',c1,btc1:btc,SMC:E.SMCAnalysis,CFG:E.CONFIG});
  all=all.concat(trades); console.log('S'+s,JSON.stringify(diag),'trades',trades.length);
}
console.log('runtime s',((Date.now()-t0)/1000).toFixed(1));
ok(all.length>0,'engine produced trades on synthetic data ('+all.length+')');
ok(all.every(t=>t.outcome!=='SL'||Math.abs(t.grossR+1)<1e-9),'SL trades = exactly -1R gross');
ok(all.every(t=>t.outcome!=='TP'||t.grossR>0),'TP trades positive');
ok(all.every(t=>t.exitTime>t.entryTime && t.entryTime>t.signalTime),'time ordering signal<entry<exit');
ok(all.every(t=>t.side==='LONG'?(t.sl<t.entry&&t.entry<t.tp):(t.tp<t.entry&&t.entry<t.sl)),'geometry valid');
ok(all.every(t=>t.costR>0),'costs applied');

// 3. NO LOOK-AHEAD: truncating the future must not change signals created before the cut
const full=synth(3,25), cutIdx=15*1440+777, cut=full.slice(0,cutIdx);
const R1=B.backtestSymbol({symbol:'S3USDT',c1:full,btc1:btc,SMC:E.SMCAnalysis,CFG:E.CONFIG,opts:{maxHoldMin:60}}).trades;
const R2=B.backtestSymbol({symbol:'S3USDT',c1:cut,btc1:btc.slice(0,cutIdx),SMC:E.SMCAnalysis,CFG:E.CONFIG,opts:{maxHoldMin:60}}).trades;
const before=R1.filter(t=>t.exitTime<cut[cut.length-1].closeTime);
const sigs=(x)=>x.filter(t=>t.exitTime<cut[cut.length-1].closeTime).map(t=>[t.signalTime,t.entry,t.sl,t.tp,t.outcome].join('|'));
ok(JSON.stringify(sigs(R1))===JSON.stringify(sigs(R2)),'look-ahead test: truncated-future run reproduces identical trades ('+before.length+' compared)');

// 4. entry mode difference & stats
const s=B.summarize(all); console.log(JSON.stringify(s.overall,null,1).slice(0,900));
ok(typeof B.verdict(s).code==='string','verdict computed');
ok(B.toCSV(all).split('\n').length===all.length+1,'csv rows');
console.log('\nALL',pass,'CHECKS PASSED');
