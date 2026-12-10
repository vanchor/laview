/*
 * TimeSync — сервер для плагина Lampa «Синхронизация тайм-кодов» (timesync.js).
 * Cloudflare Worker + KV (бесплатный тариф).
 *
 * Хранит отметки просмотра по ключу `tl:<профиль>`: { <hash>: {percent, time, duration, updated} }.
 * Слияние: для каждой серии побеждает запись с бо́льшим `updated` (время изменения, мс).
 *
 * Нужно в настройках Worker'а:
 *   - KV binding  TIMESYNC_KV
 *   - Secret      TOKEN       (длинный случайный пароль, тот же вписывается в плагин)
 *
 * API (все запросы с заголовком  Authorization: Bearer <TOKEN>):
 *   GET  /v1/ping                         -> {ok:true}
 *   GET  /v1/timeline?profile=<p>         -> {ok:true, items:{...}}
 *   POST /v1/timeline?profile=<p>  body {items:{<hash>:{percent,time,duration,updated}}}
 *                                         -> {ok:true, changed:<n>, items:{...всё после слияния}}
 */

const MAX_BODY = 2 * 1024 * 1024; // 2 МБ
const MAX_ITEMS = 50000;
const FUTURE_SLACK = 24 * 60 * 60 * 1000; // штамп из будущего больше чем на сутки — подрезаем

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Max-Age': '86400'
};

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: Object.assign({'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'}, CORS)
  });
}

// сравнение без утечки времени
function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < b.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function profileKey(url) {
  const raw = (url.searchParams.get('profile') || 'default').toLowerCase();
  const clean = raw.replace(/[^a-z0-9_]/g, '').slice(0, 64) || 'default';
  return 'tl:' + clean;
}

function num(v, min, max) {
  v = Number(v);
  if (!isFinite(v)) return null;
  return Math.min(max, Math.max(min, v));
}

// приводит запись к виду {percent, time, duration, updated} или null
function cleanItem(v, now) {
  if (!v || typeof v !== 'object') return null;
  const percent = num(v.percent, 0, 100);
  const updated = num(v.updated, 0, now + FUTURE_SLACK);
  if (percent === null || updated === null) return null;
  return {
    percent: Math.round(percent),
    time: Math.round(num(v.time, 0, 1e7) || 0),
    duration: Math.round(num(v.duration, 0, 1e7) || 0),
    updated: Math.round(updated)
  };
}

async function readItems(env, key) {
  const data = await env.TIMESYNC_KV.get(key, {type: 'json'});
  return data && typeof data === 'object' && data.items && typeof data.items === 'object' ? data.items : {};
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, {status: 204, headers: CORS});

    if (!env.TOKEN || !env.TIMESYNC_KV) return json({ok: false, error: 'server not configured'}, 500);

    const auth = request.headers.get('Authorization') || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (!sameSecret(token, env.TOKEN)) return json({ok: false, error: 'unauthorized'}, 401);

    const url = new URL(request.url);

    if (url.pathname === '/v1/ping') return json({ok: true});

    if (url.pathname !== '/v1/timeline') return json({ok: false, error: 'not found'}, 404);

    const key = profileKey(url);

    if (request.method === 'GET') {
      return json({ok: true, items: await readItems(env, key)});
    }

    if (request.method !== 'POST') return json({ok: false, error: 'method not allowed'}, 405);

    const text = await request.text();
    if (text.length > MAX_BODY) return json({ok: false, error: 'too large'}, 413);

    let body;
    try { body = JSON.parse(text); } catch (e) { return json({ok: false, error: 'bad json'}, 400); }

    const incoming = body && typeof body.items === 'object' && body.items ? body.items : {};
    const now = Date.now();
    const items = await readItems(env, key);
    let changed = 0;

    for (const hash of Object.keys(incoming)) {
      if (!/^-?\d{1,12}$/.test(hash)) continue;
      const rec = cleanItem(incoming[hash], now);
      if (!rec) continue;
      const old = items[hash];
      if (old && (old.updated || 0) >= rec.updated) continue;
      items[hash] = rec;
      changed++;
    }

    if (Object.keys(items).length > MAX_ITEMS) return json({ok: false, error: 'too many items'}, 413);

    // пишем только если что-то поменялось: на бесплатном тарифе 1000 записей в KV в сутки
    if (changed) await env.TIMESYNC_KV.put(key, JSON.stringify({items: items, saved: now}));

    return json({ok: true, changed: changed, items: items});
  }
};
