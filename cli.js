// node cli.js --exchange BINANCE --days 14 --symbols 20 [--entry next-open|signal] [--custom SOLUSDT,DOGEUSDT]
const fs=require('fs'),path=require('path');
const dir=process.env.ATB_DIR||path.join(__dirname,'atb');
const E=require('./engine-load')(dir), B=require('./core.js');
const a=Object.fromEntries(process.argv.slice(2).reduce((r,x,i,s)=>x.startsWith('--')?r.concat([[x.slice(2),s[i+1]]]):r,[]));
(async()=>{
  const ex=(a.exchange||'BINANCE').toUpperCase(), days=+(a.days||14), n=+(a.symbols||20);
  const end=Date.now(), start=end-(days+2)*86400000, opts={entryMode:a.entry||'next-open'};
  const syms=a.custom?a.custom.split(','):await B.fetchUniverse(ex,n,E.CONFIG);
  console.log('symbols:',syms.join(' ')); const btc=await B.fetch1m(ex,'BTCUSDT',start,end); let all=[];
  for(const s of syms){ try{ const c1=await B.fetch1m(ex,s,start,end); const r=B.backtestSymbol({symbol:s,c1,btc1:btc,SMC:E.SMCAnalysis,CFG:E.CONFIG,opts}); all=all.concat(r.trades); console.log(s,r.trades.length);}catch(e){console.log(s,'skip',e.message)} }
  const sum=B.summarize(all); fs.writeFileSync('atb-backtest-trades.csv',B.toCSV(all)); fs.writeFileSync('atb-backtest-result.json',JSON.stringify({sum,verdict:B.verdict(sum)},null,1));
  console.log(JSON.stringify(sum.overall,null,1),'\n',B.verdict(sum).text);
})();
