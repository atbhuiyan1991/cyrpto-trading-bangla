// About ATB PRO in Bangla / English, following the site language. English text is the original in index.html.
(function () {
  'use strict';
  const root = document.getElementById('about-atb');
  if (!root) return;
  const BN = [
    ['h2', ['ATB PRO সম্পর্কে']],
    ['.about-hero p:not(.about-tag)', ['ATB PRO একটি ক্রিপ্টো ফিউচার্স ট্রেডিং টার্মিনাল। গোছানো মার্কেট বিশ্লেষণ, শৃঙ্খলাবদ্ধ ট্রেডিং, ঝুঁকি ব্যবস্থাপনা ও ভালো সিদ্ধান্ত নিতে সাহায্য করার জন্য এটি তৈরি।']],
    ['.about-card h3', ['প্রতিষ্ঠাতা', 'আমাদের লক্ষ্য', 'প্রধান সুবিধা', 'যেভাবে কাজ করে', 'ঝুঁকি সতর্কতা']],
    ['.about-card:nth-child(2) p', ['মার্কেট বিশ্লেষণ, কৌশল টুল, ঝুঁকি ব্যবস্থাপনা ও ট্রেড জার্নাল মিলিয়ে ট্রেডারদের একটি গোছানো ট্রেডিং পরিবেশ দেওয়া।']],
    ['.about-features li', [
      'মার্কেট ড্যাশবোর্ড, লাইভ ফিউচার্স মার্কেট, স্ক্যানার ও ওয়াচলিস্ট',
      'চার্ট, EMA ট্রেন্ড, মাল্টি-টাইমফ্রেম, SMC, Fibonacci, ফান্ডিং রেট, ওপেন ইন্টারেস্ট ও সেশন টুল',
      'Autopilot Scanner, SMC Sequence Scanner ও নিয়মভিত্তিক Master Analysis',
      'CRT Signal: ৪ ঘণ্টার Candle Range Theory সেটআপ, ১৫ মিনিটের কনফার্মেশন, লেভেল চার্ট ও Trade Panel-এ পাঠানো',
      'Pump Scanner: ১৫ মিনিটের ভলিউম স্পাইক ও ব্রেকআউট সংকেত এবং Trade Panel-এ পাঠানো',
      'ফিউচার্স পজিশন ক্যালকুলেটর ও ট্রেডিং ডিসিপ্লিন টুল',
      'ব্যাকটেস্ট ইঞ্জিন ও ট্রেডিং জার্নাল',
      'স্মার্ট অ্যালার্ট ও Telegram অ্যালার্ট',
      'অ্যাকাউন্ট লগইন, ব্যাকআপ ও রিস্টোর, বাংলা ও ইংরেজি ইন্টারফেস',
      'সাইটের লগইনে ঐচ্ছিক দুই-ধাপ যাচাই (2FA), Authenticator অ্যাপ দিয়ে',
      'Dynamic Exit: নিজের মতো বদলানো যায় এমন Break-even ও আংশিক ক্লোজ লেভেল এবং ঐচ্ছিক Trailing Stop, সাইটের অর্ডারে, আর চাইলে Bybit বা Binance-এ খোলা ট্রেডেও',
      'Scalp প্যানেল: হাতে এক ট্যাপে অর্ডার, সাথে Close, 50% Close ও Break-even (Bybit ও Binance)',
      'অর্ডারে ঝুঁকি-সীমা, যেমন দৈনিক ক্ষতি, খোলা পজিশন, Leverage ও অর্ডারের আকার',
      'Settings-এ API Setup, সাথে Bybit ও Binance-এর IP Whitelist নির্দেশিকা']],
    ['.about-how li', [
      'লগইন করে Settings-এ exchange-এর API Key যোগ করুন। Withdraw ও Transfer অনুমতি বন্ধ রাখুন।',
      'আগে Testnet বা Demo-তে অনুশীলন করুন।',
      'Coin ও দিক বেছে Risk ও Stop Loss ঠিক করুন, তারপর নিজে অর্ডার দিন।',
      'Dynamic Exit চালু থাকলে দাম আপনার স্তরে পৌঁছালে Break-even, আংশিক ক্লোজ ও Trailing Stop চালায়।',
      'পজিশন ও অর্ডার অ্যাপ এবং exchange দুই জায়গায় মিলিয়ে দেখুন।',
      'সামলানো পজিশনে পরিমাণ বাড়াবেন না। স্বয়ংক্রিয় exit বন্ধ হয়ে শুধু exchange-এর Stop Loss থাকতে পারে।']],
    ['.about-risk li', [
      'Leverage-এর কারণে খুব দ্রুত মূলধন শেষ হয়ে যেতে পারে।',
      'Stop Loss থাকলেও slippage বা price gap-এ বেশি ক্ষতি বা liquidation হতে পারে।',
      'Server, internet, exchange বা সফটওয়্যারের ত্রুটিতে অর্ডার ও exit দেরি হতে বা আটকে যেতে পারে।',
      'Signal ও Alert বিনিয়োগ পরামর্শ নয়। অতীত ফলাফল ভবিষ্যতের নিশ্চয়তা নয়।',
      'যে টাকা হারানোর সামর্থ্য আছে শুধু তা দিয়ে ট্রেড করুন, এবং আপনার দেশের আইন ও কর-নিয়ম মানুন।']],
    ['.about-risk p', ['ATB PRO একটি বিশ্লেষণ টুল। এটি আর্থিক উপদেষ্টা নয় এবং লাভের কোনো নিশ্চয়তা দেয় না। ক্রিপ্টো ফিউচার্স ট্রেডিংয়ে বড় ঝুঁকি আছে, পুরো মূলধনও হারাতে পারেন। নিজের ট্রেডিং সিদ্ধান্তের দায় ব্যবহারকারীর।']],
    ['.about-credit', ['ATB PRO, প্রতিষ্ঠাতা Abu Talab Bhuiyan']]
  ];
  const items = [];
  BN.forEach(([sel, texts]) => root.querySelectorAll(sel).forEach((el, i) => {
    const node = Array.from(el.childNodes).reverse().find((n) => n.nodeType === 3 && n.nodeValue.trim());
    if (texts[i] && node) items.push([node, node.nodeValue, texts[i]]);
  }));
  const apply = () => {
    const en = window.CTBI18n && window.CTBI18n.getLang() === 'en';
    items.forEach(([node, english, bangla]) => { node.nodeValue = en ? english : bangla; });
  };
  if (window.CTBI18n) window.CTBI18n.onChange(apply);
  apply();
})();
