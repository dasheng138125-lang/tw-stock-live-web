// LINE webhook receiver for 互動盯股 — Cloudflare Worker (free tier).
// NOT DEPLOYED YET (2026-12-26 design). Deploy steps for the user:
//  1. Free Cloudflare account -> Workers -> create Worker, paste this file.
//  2. Create KV namespace, bind as WATCH_KV.
//  3. Worker secrets (Settings > Variables): LINE_CHANNEL_SECRET,
//     LINE_CHANNEL_ACCESS_TOKEN, WATCH_KEY (any long random string;
//     same value goes to GitHub Actions secret LINE_WATCH_KEY and
//     LINE_WATCH_URL = this worker's https URL).
//  4. LINE Developers Console > Messaging API > Webhook URL =
//     https://<worker>.workers.dev/webhook, Verify, enable Use webhook.
// Secrets are pasted by the user in dashboards only, never via chat.
//
// Behaviour (2026-12-27 expanded): user replies ANY stock code
// (4-6 digits, e.g. 3037) -> store watch in KV (max 5/day) -> free
// Reply confirmation. Not limited to heavy list: 開口多/自選股也可盯.
// Scanner only has signals for feed pool Top200; confirm message says
// so. 「取消3037」 removes. Scanner polls GET /watchlist.

const FEED_URL = 'https://dasheng138125-lang.github.io/tw-stock-live-web/data/live_feed.json';
const WATCH_MAX = 5;

async function verifySignature(rawBody, signature, secret) {
  if (!signature || !secret) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody));
  const expected = btoa(String.fromCharCode(...new Uint8Array(mac)));
  if (expected.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  return diff === 0;
}

function taipeiDate(epochSec) {
  return new Date((epochSec + 8 * 3600) * 1000).toISOString().slice(0, 10);
}

async function lookupName(code) {
  try {
    const feed = await (await fetch(FEED_URL)).json();
    const entry = feed.signalsByCode && feed.signalsByCode[code];
    return entry ? (entry.name || code) : null;
  } catch (e) { return null; }
}

async function reply(env, replyToken, text) {
  // Reply API: free, does not count toward the 200/mo quota.
  await fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.LINE_CHANNEL_ACCESS_TOKEN },
    body: JSON.stringify({ replyToken, messages: [{ type: 'text', text }] }),
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/watchlist' && request.method === 'GET') {
      if (request.headers.get('Authorization') !== 'Bearer ' + env.WATCH_KEY) {
        return new Response('unauthorized', { status: 401 });
      }
      const date = url.searchParams.get('date') || taipeiDate(Date.now() / 1000);
      const raw = await env.WATCH_KV.get('watch:' + date);
      return Response.json({ date, watch: raw ? JSON.parse(raw) : [] });
    }
    if (url.pathname !== '/webhook' || request.method !== 'POST') {
      return new Response('ok');
    }
    const rawBody = await request.text();
    const ok = await verifySignature(rawBody, request.headers.get('x-line-signature'), env.LINE_CHANNEL_SECRET);
    if (!ok) return new Response('bad signature', { status: 401 });
    const body = JSON.parse(rawBody);
    for (const ev of body.events || []) {
      if (ev.type !== 'message' || !ev.message || ev.message.type !== 'text') continue;
      const text = String(ev.message.text || '').trim();
      const nowSec = Math.floor((ev.timestamp || Date.now()) / 1000);
      const date = taipeiDate(nowSec);
      const cancel = text.match(/^取消\s*([0-9]{4,6}[A-Za-z]?)$/);
      const add = text.match(/^([0-9]{4,6}[A-Za-z]?)$/);
      const key = 'watch:' + date;
      const list = JSON.parse((await env.WATCH_KV.get(key)) || '[]');
      if (cancel) {
        const next = list.filter(w => w.code !== cancel[1]);
        await env.WATCH_KV.put(key, JSON.stringify(next), { expirationTtl: 86400 });
        await reply(env, ev.replyToken, '已取消關注 ' + cancel[1]);
      } else if (add) {
        const code = add[1];
        if (!list.some(w => w.code === code) && list.length >= WATCH_MAX) {
          await reply(env, ev.replyToken, '同時緊盯上限 ' + WATCH_MAX + ' 檔，目前：' +
            list.map(w => w.code).join('、') + '\n請先取消一檔（回覆「取消+代碼」）再加入 ' + code + '。');
        } else {
          const name = await lookupName(code);
          if (!list.some(w => w.code === code)) list.push({ code, sinceEpoch: nowSec });
          await env.WATCH_KV.put(key, JSON.stringify(list), { expirationTtl: 86400 });
          await reply(env, ev.replyToken, '✅已緊盯 ' + (name ? name + ' ' : '') + code +
            '\n盤中通知：攻擊量出現會通知；有突破買→縮口賣/移動停利（突破後高-2%）；無突破買→回檔觀察/縮口賣（不通知移動停利）。' +
            (name ? '' : '\n⚠️此代號不在今日掃描池（成交值前150），暫無訊號資料，通知以掃描池為準。') +
            '\n今日收盤自動解除；取消請回覆「取消' + code + '」。\n虛擬盯股・非下單・非投資建議');
        }
      } else {
        await reply(env, ev.replyToken, '要緊盯哪一檔？請直接回覆股號代碼（例如 3037），任一檔都可以，不限加重提醒名單。同時上限 ' + WATCH_MAX + ' 檔。');
      }
    }
    return new Response('ok');
  },
};
