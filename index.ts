// Supabase Edge Function "atb-alerts" — runs the ATB (SMC Sequence) scanner on the SERVER so Telegram alerts work with the website closed.
// Called by pg_cron every few minutes (same x-cron-secret as the "alerts" function). Deploy with atb_engine.js in the same folder.
// Secrets used: TELEGRAM_BOT_TOKEN, CRON_SECRET (both already set for the "alerts" function).
// Who gets alerts: users in user_notify with enabled=true AND verified=true; only for the exchange they chose (ex).
// De-dupe: notify_log rows with tf='ATB' (same table/format the website's atb_notify action uses), so the browser and the server never double-send.
// @ts-nocheck
import { SignalScanner, CONFIG } from "./atb_engine.js";

const g = (k: string): string => Deno.env.get(k) || "";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const EX_OK = ["binance", "bybit"];
const EXN: Record<string, string> = { BINANCE: "Binance", BYBIT: "Bybit" };
const DEDUPE_MIN = 45;          // same symbol + side is not re-sent for 45 minutes (a setup stays VALID for ~10 minutes at most)
const MAX_PER_USER_RUN = 10;    // safety cap per user per run
const fp = (x: number) => Number.isFinite(x) ? String(+Number(x).toPrecision(6)) : "—";

async function db(path: string, opt: RequestInit = {}) {
  const k = g("SUPABASE_SERVICE_ROLE_KEY");
  return fetch(`${g("SUPABASE_URL")}/rest/v1/${path}`, { ...opt, headers: { apikey: k, Authorization: `Bearer ${k}`, "Content-Type": "application/json", Prefer: "return=minimal", ...((opt.headers as Record<string, string>) || {}) } });
}
async function dbGet(path: string): Promise<any[]> { const r = await db(path, { headers: { Prefer: "" } }); if (!r.ok) throw new Error("db " + r.status); return await r.json(); }

async function tg(chat: string, text: string): Promise<{ ok: boolean; err?: string }> {
  const tok = g("TELEGRAM_BOT_TOKEN"); if (!tok) return { ok: false, err: "TELEGRAM_BOT_TOKEN not set" };
  try {
    const r = await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }) });
    const j = await r.json().catch(() => ({}));
    return (r.ok && j.ok) ? { ok: true } : { ok: false, err: String(j.description || ("HTTP " + r.status)) };
  } catch (e) { return { ok: false, err: (e as Error).message }; }
}

function message(s: any): string {
  const url = g("APP_URL"), rr = Number(s.rr);
  return `🛰 ATB VALID SETUP ${s.symbol} ${s.side}\nEntry ${fp(s.entry)} · SL ${fp(s.sl)} · TP ${fp(s.tp)} · R:R 1:${Number.isFinite(rr) ? rr.toFixed(2) : "—"}\n${EXN[s.exchange] || s.exchange} · SMC Sequence (সার্ভার স্ক্যান) · শিক্ষামূলক সংকেত, আর্থিক পরামর্শ নয়${url ? "\n" + url : ""}`;
}

async function run(dry: boolean) {
  const out: any = { exchanges: [], scanned: 0, valid: 0, sent: 0, failed: 0, skippedDup: 0, warnings: [], errors: [] as string[] };
  const users = (await dbGet("user_notify?enabled=eq.true&verified=eq.true&select=user_id,chat_id,ex&limit=500")).filter((u) => EX_OK.includes(u.ex) && u.chat_id);
  if (!users.length) { out.note = "no enabled+verified users"; return out; }

  // 1) scan each exchange that at least one user wants (one failing exchange never blocks the other)
  const wanted = [...new Set(users.map((u) => String(u.ex).toUpperCase()))];
  const valid: Record<string, any[]> = {};
  await Promise.all(wanted.map(async (ex) => {
    try {
      const r = await SignalScanner.runScan(ex, CONFIG);
      out.exchanges.push(ex); out.scanned += r.watchlistCount;
      out.warnings.push(...r.warnings.slice(0, 3));
      valid[ex] = r.signals.filter((s: any) => s.state === "VALID SETUP");
      out.valid += valid[ex].length;
      if (dry) out.signals = (out.signals || []).concat(r.signals.map((s: any) => ({ ex, symbol: s.symbol, side: s.side, state: s.state, reason: s.reason })).slice(0, 60));
    } catch (e) { out.errors.push(`${ex}: ${(e as Error).message}`.slice(0, 300)); }
  }));
  if (dry) return out;
  if (!out.valid) return out;

  // 2) de-dupe against what was already sent (browser or server)
  const since = new Date(Date.now() - DEDUPE_MIN * 60000).toISOString();
  const seen = new Set((await dbGet(`notify_log?tf=eq.ATB&ts=gte.${encodeURIComponent(since)}&select=user_id,symbol,dir&limit=5000`)).map((r) => `${r.user_id}|${r.symbol}|${r.dir}`));

  // 3) send
  const logs: any[] = [];
  for (const u of users) {
    let n = 0;
    for (const s of (valid[String(u.ex).toUpperCase()] || [])) {
      const key = `${u.user_id}|${s.symbol}|${s.side}`;
      if (seen.has(key)) { out.skippedDup++; continue; }
      if (n >= MAX_PER_USER_RUN) break;
      const r = await tg(u.chat_id, message(s));
      if (r.ok) { seen.add(key); n++; out.sent++; logs.push({ user_id: u.user_id, symbol: s.symbol, tf: "ATB", dir: s.side, score: null }); }
      else { out.failed++; if (out.errors.length < 10) out.errors.push(`telegram: ${r.err}`); }
      await sleep(60);
    }
  }
  if (logs.length) await db("notify_log", { method: "POST", body: JSON.stringify(logs) }).catch(() => {});
  return out;
}

Deno.serve(async (req: Request) => {
  try {
    const s = g("CRON_SECRET");
    if (!s || req.headers.get("x-cron-secret") !== s) return json({ error: "forbidden" }, 403);
    const raw = await req.text(); const b = raw ? JSON.parse(raw) : {};
    return json(await run(!!b.dry));
  } catch (e) { return json({ error: (e as Error).message }, 500); }
});
