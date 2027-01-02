# ATB PRO | Pro Crypto Trading Terminal

![ATB PRO](my-logo2.png)
বাংলা ভাষার ক্রিপ্টো ফিউচার্স ট্রেডিং টার্মিনাল। মার্কেট বিশ্লেষণ, SMC সংকেত, ব্যাকটেস্ট, জার্নাল ও Telegram অ্যালার্ট এক জায়গায়। ইনস্টল করা যায় (PWA)।

**লাইভ সাইট:** https://atbhuiyan1991.github.io/cyrpto-trading-bangla/

> ⚠️ **সতর্কতা:** এই প্রজেক্ট শুধু শিক্ষামূলক। এটি আর্থিক পরামর্শ নয়। ফিউচার্স ট্রেডিংয়ে পুরো মূলধন হারানোর ঝুঁকি আছে। ব্যবহারের দায়িত্ব আপনার।

## ফিচার

| বিভাগ | কী আছে |
|---|---|
| ড্যাশবোর্ড | গ্লোবাল মার্কেট ওভারভিউ, Binance Futures লাইভ টিকার, অ্যাকাউন্ট ও পারফরম্যান্স সারাংশ |
| বিশ্লেষণ | EMA ট্রেন্ড প্যানেল, মাল্টি-টাইমফ্রেম কনফ্লুয়েন্স, SMC স্মার্ট ডিটেকশন, Fibonacci, Funding Rate ও Open Interest, Kill Zone সেশন (ওমান GST, UTC+4) |
| চার্ট ও ট্রেড | TradingView চার্ট, কুইক ট্রেড, ওপেন পজিশন, পজিশনের Entry/SL/TP ওভারলে চার্ট (📍 Positions) |
| মার্কেট | লাইভ মার্কেট, গেইনার/লুজার/ভলিউম স্ক্যানার, ওয়াচলিস্ট, পজিশন ক্যালকুলেটর |
| Autopilot ও Master Analysis | স্বয়ংক্রিয় স্ক্যানার, একটি সিম্বলের পূর্ণ বিশ্লেষণ |
| **ATB SMC Sequence Scanner** | অল্টকয়েনে Sweep → MSS → OB Retest → কনফার্মেশন সংকেত (নিচে বিস্তারিত) |
| **CRT Signal** | ৪ ঘণ্টার Candle Range Theory সেটআপ ও ১৫ মিনিটের কনফার্মেশন (নিচে বিস্তারিত) |
| **Pump Scanner** | ১৫ মিনিটের ভলিউম স্পাইক ও ব্রেকআউট (নিচে বিস্তারিত) |
| ব্যাকটেস্ট | অ্যাপের ভেতরের Backtest Engine |
| জার্নাল ও ডিসিপ্লিন | ট্রেডিং জার্নাল, Trading Discipline, Backup ও Restore |
| Smart Alerts | মূল্য ও সংকেত ট্রিগার, ট্রিগার ইতিহাস |
| Dynamic Exit | খোলা পজিশনের এক্সিট স্ট্যাটাস (Current R, Break-even, আংশিক মুনাফা, Trailing, Reversal, জার্নাল) ও অটো-এক্সিট সুইচ |
| ভাষা | বাংলা ও ইংরেজি (`i18n.js`) |
| অ্যাকাউন্ট | লগইন/রেজিস্টার (Supabase), দুই-ধাপ যাচাই (2FA), ট্রেডিং অ্যাক্সেস অনুমোদন, অ্যাডমিন প্যানেল |

## যেভাবে কাজ করে

1. লগইন করে Settings → API Setup-এ নিজের exchange API key দিন। Withdraw ও Transfer অনুমতি বন্ধ রাখুন।
2. আগে testnet বা demo-তে অনুশীলন করুন।
3. Coin, দিক, risk ও Stop Loss ঠিক করে নিজে order দিন। Scalp প্যানেল থেকেও দেওয়া যায়।
4. Close, 50% Close ও Break-even (Bybit ও Binance) হাতে চালানো যায়। Binance Break-even এখনো শুধু testnet-এ (server দিয়ে) চলে, LIVE-এ নয়।
5. Dynamic Exit চালু থাকলে break-even, আংশিক ক্লোজ ও trailing নিজে চলে।

## সিস্টেমের গঠন

| অংশ | কোথায় চলে | কাজ |
|---|---|---|
| Web app (PWA) | GitHub Pages | ইন্টারফেস |
| Auth, Database, Admin | Supabase | লগইন, তথ্য, অনুমোদন |
| Trade server | VPS (Docker) | demo ও testnet order |
| Exit worker | VPS (Docker) | demo ও testnet-এর exit |
| LIVE order ও exit | Supabase Edge Functions | VPS-এ সরানো বাকি |

LIVE সরানোর আগে বাকি: server-এর IP exchange key-তে whitelist করা এবং পুরো যাচাই।

## ATB কৌশল (SMC Sequence)

শুধু অল্টকয়েন স্ক্যান হয় (BTC, ETH, স্টেবল ও র‍্যাপড কয়েন বাদ)। প্রতিটি ধাপ পূরণ হলে তবেই **VALID SETUP**:

1. **Liquidity Sweep (15m):** আগের দিনের উচ্চ (PDH) বা নিম্ন (PDL) ভেঙে ক্যান্ডেল ফিরে আসে।
2. **MSS (5m):** স্পষ্ট ডিসপ্লেসমেন্টসহ Market Structure Shift, আর তার আগের Order Block।
3. **OB Retest:** দাম OB জোনে ফিরে ছোঁয়।
4. **কনফার্মেশন (1m):** ছোঁয়ার পর দিকের পক্ষে কনফার্মেশন ক্যান্ডেল।

ফিল্টার: ২৪ ঘণ্টার ভলিউম কমপক্ষে ১৫M USDT, স্প্রেড ≤ ০.১৫%, ATR সীমা, BTC উল্টো দিকে ০.৬% সরলে বাতিল, ন্যূনতম R:R ১.৮, TP সর্বোচ্চ ৪R, SL দূরত্ব ≤ ৩.৫%। সব সংখ্যা `config.js`-এ। শুধু বন্ধ (closed) ক্যান্ডেল ব্যবহার হয়, তাই সংকেত রিপেইন্ট হয় না।

## CRT কৌশল (Candle Range Theory)

ভলিউমে সেরা ৩০টি USDT perpetual স্ক্যান হয় (Binance, Bybit বা দুটোই)। শুধু বন্ধ ক্যান্ডেল দিয়ে সেটআপ ও কনফার্মেশন ঠিক হয়।

1. **রেঞ্জ (4h):** আগের ক্যান্ডেলের High ও Low রেঞ্জ ঠিক করে। খুব ছোট রেঞ্জ বাদ।
2. **Sweep (4h):** পরের ক্যান্ডেল একপাশ ভেঙে রেঞ্জের ভেতরে বন্ধ হয়। নিচে ভাঙলে LONG, উপরে ভাঙলে SHORT।
3. **কনফার্মেশন (15m MSS):** Sweep-এর পরের swing high/low ভেঙে ক্যান্ডেল বন্ধ হতে হবে। পরের ৪ ঘণ্টায় না হলে, বা আগেই SL/TP ছুঁলে বাতিল।

**লেভেল:** Entry কনফার্মেশন ক্যান্ডেলের closing দাম, SL sweep-এর সামান্য বাইরে, TP1 রেঞ্জের মাঝখান, TP2 রেঞ্জের অন্য প্রান্ত। কনফার্ম সংকেতে ন্যূনতম R:R ১.৫।

**প্যানেল (Signals → CRT Signal):** Scan, Auto, স্টেট ফিল্টার, লেভেল চার্ট, মূল চার্ট ও Send to Trade Panel। কনফার্মের আগে Trade Panel-এ পাঠালে সতর্কবার্তা দেখায়। কোনো অর্ডার নিজে থেকে যায় না। সোর্স `crt-panel.js`।

**Telegram:** Supabase Edge Function `crt-alerts` প্রতি ১৫ মিনিটে স্ক্যান করে শুধু কনফার্ম সংকেত পাঠায় (এর সোর্স এখনো এই রিপোতে নেই)।

## Pump Scanner (১৫ মিনিট)

হঠাৎ শুরু হওয়া অস্বাভাবিক মুভ ধরে। শুধু LONG। এটি ভবিষ্যদ্বাণী নয়, এবং এখনো ব্যাকটেস্ট করা হয়নি।

- ২৪ ঘণ্টায় কমপক্ষে $৫M লেনদেন হওয়া USDT perpetual কয়েন।
- শেষ বন্ধ ক্যান্ডেলের ভলিউম আগের ২০টির গড়ের ৩ গুণ বা বেশি।
- ক্যান্ডেলে দাম ২-৫% ওপরে, আর আগের ২০ ক্যান্ডেলের হাই ভেঙে ক্লোজ।
- Entry = ক্লোজ, SL = ক্যান্ডেলের লো থেকে ০.২% নিচে (দূরত্ব ৬%-এর বেশি হলে বাদ)।
- TP1 = ১.৫R, TP2 = ২.৫R।

**প্যানেল (Signals → Pump Scanner):** Scan, Auto (৫ মিনিট পরপর), মূল চার্ট ও Send to Trade Panel (TP2 সহ)। কোনো অর্ডার নিজে থেকে যায় না। সোর্স `pump-panel.js`।

**Telegram:** Supabase Edge Function `pump-alerts` প্রতি ১৫ মিনিটে স্ক্যান করে। একই কয়েনে ৪ ঘণ্টা কুলডাউন (এর সোর্স এই রিপোতে নেই)।

## Telegram অ্যালার্ট

- **সার্ভার স্ক্যান (সাইট বন্ধ থাকলেও):** Supabase Edge Function `atb-alerts` প্রতি ৩ মিনিটে pg_cron দিয়ে একই ATB ইঞ্জিন চালায়। সোর্স রিপোর মূল ফোল্ডারের `index.ts` ও `atb_engine.js`-এ (এগুলো সাইট লোড করে না); pg_cron জবের নাম `atb-server-scan`।
- **ব্রাউজার (সাইট খোলা থাকলে):** ATB স্ক্রিনে "Send to Telegram" টিক দিলে সংকেত `alerts` ফাংশনের `atb_notify` অ্যাকশনে যায়।
- দুটোই `notify_log` দেখে ডুপ্লিকেট বাদ দেয় (একই সিম্বল ও দিক ৪৫ মিনিটে একবার)।
- আগে সেটিংসে Telegram লিংক যাচাই করতে হবে। প্রয়োজনীয় সিক্রেট: `TELEGRAM_BOT_TOKEN`, `CRON_SECRET`।

## Dynamic Exit (অটো-এক্সিট)

ব্রাউজার বন্ধ থাকলেও কাজ করে। Demo ও testnet পজিশন VPS worker কয়েক সেকেন্ড পরপর দেখে; LIVE পজিশন Supabase-এর `exit-manager` প্রতি মিনিটে দেখে। ধাপ: **+1R** এ SL → Entry (Break-even, এক্সচেঞ্জ থেকে যাচাই করে), **+1.5R** এ ৫০% reduce-only ক্লোজ, **+2R** থেকে Hybrid Trailing (structure + ATR)। এগুলো ডিফল্ট মান। মূল Initial SL ও R কখনো বদলায় না। Strong Reversal Exit বর্তমানে বন্ধ।

- **নিজের লেভেল:** প্রতি ইউজার প্যানেল থেকে Break-even (0.2–5R), আংশিক ক্লোজ (0.3–10R), ক্লোজের পরিমাণ (10–90%) ও Trailing শুরু (0.5–20R) বদলাতে পারেন।
- **Trailing (অ্যাডমিন):** অ্যাডমিন সাইট থেকে চালু বা বন্ধ করেন এবং দূরত্ব (0.5–2 × ATR, ৫ মিনিট) ঠিক করেন। এটি সবার জন্য প্রযোজ্য। দূরত্বের মান ব্যাকটেস্টে যাচাই করা হয়নি।

- প্রতি ইউজারের নিজের opt-in সুইচ (সাইটের "Dynamic Exit" প্যানেল), **Demo ও Live** দুটোতেই। Live-এ আসল অর্ডার যায়। Binance ডিফল্টে বন্ধ।
- **এক্সচেঞ্জে খোলা ট্রেড (Bybit ও Binance, One-way):** আলাদা অপশন চালু করলে `exit-adopt` ফাংশন সেগুলো তুলে নেয়। SL লসের দিকে থাকতে হবে এবং লাভ +1R-এর কম হতে হবে।
- **খোলা পজিশনে পরিমাণ বাড়াবেন না।** বাড়ালে অটো-এক্সিট থেমে যায়, শুধু exchange-এর SL থাকে।
- ব্যর্থ হলে বিদ্যমান SL রাখার চেষ্টা করা হয়; প্রতিটি কাজের কারণ সার্ভারের জার্নালে (`position_events`) থাকে ও প্যানেলে দেখা যায়।

## দুই-ধাপ যাচাই (2FA)

সাইটের লগইনে ঐচ্ছিক TOTP যাচাই (Google Authenticator বা একই ধরনের অ্যাপ)। লগইন বোতামের পাশের **🔐 2FA চালু করুন** থেকে চালু হয়। এরপর লগইন ও পাসওয়ার্ড রিসেটে ৬ সংখ্যার কোড লাগে। সোর্স `mfa-ui.js`।

## প্রজেক্টের গঠন

```
index.html, app.js, i18n.js, sw.js, manifest.webmanifest   অ্যাপ শেল, লজিক, ভাষা, PWA ক্যাশ
analysis.js, analysis.worker.js, strategies.js              ইন্ডিকেটর ও বিশ্লেষণ (ওয়ার্কারে চলে)
backtest.js, marketdata.js, position-overlay.js             ব্যাকটেস্ট, মার্কেট ডেটা, পজিশন ওভারলে
crt-panel.js                                                CRT Signal প্যানেল
pump-panel.js                                               Pump Scanner প্যানেল
supabase.js                                                 Supabase ক্লায়েন্ট (লগইন ও ফাংশন কল)
atb-analysis.js, scanner.js, ctb-ui.js, atb.css             ATB ইঞ্জিন, স্ক্যানার ও UI
config.js, binance.js, bybit.js, marketAdapter.js, ctb-http.js   ATB কনফিগ ও এক্সচেঞ্জ অ্যাডাপ্টার
index.ts, atb_engine.js                                     সার্ভার-সাইড ATB অ্যালার্ট ফাংশনের সোর্স (সাইট লোড করে না)
exit-ui.js                                                   Dynamic Exit স্ট্যাটাস প্যানেল
mfa-ui.js                                                    দুই-ধাপ যাচাই (2FA)
```

ফ্রন্টএন্ড সম্পূর্ণ স্ট্যাটিক (কোনো বিল্ড স্টেপ নেই)। ডেটা Binance ও Bybit-এর পাবলিক API থেকে আসে। ট্রেড, অ্যাকাউন্ট ও অ্যালার্ট Supabase Edge Functions দিয়ে চলে।

## ঝুঁকি সতর্কতা

- Leverage-এর কারণে খুব দ্রুত পুরো মূলধন হারাতে পারেন।
- Stop Loss থাকলেও slippage বা price gap-এ বেশি ক্ষতি বা liquidation হতে পারে।
- Server, internet, exchange বা সফটওয়্যারের ত্রুটিতে order ও exit দেরি হতে বা ব্যর্থ হতে পারে।
- Signal ও alert বিনিয়োগ পরামর্শ নয়। অতীত ফলাফল ভবিষ্যতের নিশ্চয়তা নয়।

## লোকালি চালানো

```bash
python3 -m http.server 8080
# তারপর http://localhost:8080 খুলুন
```

Service Worker শুধু `localhost` বা HTTPS-এ কাজ করে।

## ডিপ্লয় (GitHub Pages)

1. ফাইল commit করে Pages শাখায় push করুন।
2. `sw.js` বদলাতে হয় না। অনলাইনে থাকলে সবসময় নতুন কোড নামে, ক্যাশ শুধু অফলাইনের জন্য।
3. Edge Function ডিপ্লয় আলাদা: Supabase প্রজেক্টে `index.ts` + `atb_engine.js` ফাংশন `atb-alerts` হিসেবে ডিপ্লয় করুন। নতুন প্রজেক্টে হলে প্রতি ৩ মিনিটের একটি pg_cron জবও (`atb-server-scan`) বসাতে হবে।

## লাইসেন্স ও ক্রেডিট

**Copyright (c) 2026 Md Abu Talab Bhuiyan. All rights reserved.**

এই সফটওয়্যার ও এর source code মালিকানাধীন (proprietary), open source নয়। আগে লিখিত অনুমতি ছাড়া পুরো বা আংশিক copy, পরিবর্তন, বিতরণ, sublicense, বিক্রি বা host করার অনুমতি নেই। পূর্ণ শর্ত: [`LICENSE`](LICENSE)।

Third-party অংশগুলো তাদের নিজ নিজ লাইসেন্সের অধীনে থাকে।

- চার্ট ওভারলের জন্য [Lightweight Charts](https://github.com/tradingview/lightweight-charts) (Apache-2.0) ভেন্ডর করা আছে। লাইসেন্স: [`LIGHTWEIGHT-CHARTS-LICENSE.txt`](LIGHTWEIGHT-CHARTS-LICENSE.txt)।
- Founder: Md Abu Talab Bhuiyan
