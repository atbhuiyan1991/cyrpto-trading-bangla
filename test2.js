const E=require('./engine-load')('/home/claude/proj/cyrpto-trading-bangla-main/atb'),B=require('./core.js');
const src=require('fs').readFileSync('test.js','utf8');
eval(src.slice(src.indexOf('function rng'),src.indexOf('let pass')));
const btc=synth(99,30,50000,0.0004);
// stronger look-ahead: many seeds x several cut points
let compared=0,mismatch=0;
for(let s=1;s<=12;s++){const full=synth(s,30);
 for(const cutDay of [12.3,18.7,25.1]){const ci=Math.floor(cutDay*1440),cut=full.slice(0,ci);
  const o={maxHoldMin:90};const A=B.backtestSymbol({symbol:'X',c1:full,btc1:btc,SMC:E.SMCAnalysis,CFG:E.CONFIG,opts:o}).trades;
  const C=B.backtestSymbol({symbol:'X',c1:cut,btc1:btc.slice(0,ci),SMC:E.SMCAnalysis,CFG:E.CONFIG,opts:o}).trades;
  const end=cut[cut.length-1].closeTime,f=(x)=>x.filter(t=>t.exitTime<end).map(t=>[t.signalTime,t.entry,t.sl,t.tp,t.outcome].join('|'));
  const a=f(A),c=f(C);compared+=a.length;if(JSON.stringify(a)!==JSON.stringify(c))mismatch++;}}
console.log('look-ahead: compared trades',compared,'mismatching runs',mismatch);
// null calibration: pure random walks => gross expectancy should be ~0 (slightly negative from SL-first rule)
let all=[];for(let s=100;s<140;s++){all=all.concat(B.backtestSymbol({symbol:'N'+s,c1:synth(s,30),btc1:btc,SMC:E.SMCAnalysis,CFG:E.CONFIG}).trades)}
const o=B.summarize(all).overall;console.log('NULL (random walk) n',o.n,'avg gross R',o.avgGrossR.toFixed(3),'avg net R',o.avgNetR.toFixed(3),'winRate',(o.winRate*100).toFixed(1)+'%','avgPlanRR',o.avgPlanRR.toFixed(2),'netCI',o.netCI.map(x=>x.toFixed(2)));
