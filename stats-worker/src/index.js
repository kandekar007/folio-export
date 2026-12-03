const PIXEL_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1" aria-hidden="true"/>';

const BOT_RE = /(bot|crawler|spider|slurp|mediapartners|facebookexternalhit|twitterbot|slackbot|discordbot|whatsapp|telegrambot|linkedinbot|embedly|quora|pinterest|lighthouse|pagespeed|gtmetrix|pingdom|uptimerobot|statuscake|datadog|newrelic|curl\/|wget\/|python-requests|python-urllib|go-http-client|axios\/|node-fetch|undici|postmanruntime|insomnia|headlesschrome|phantomjs|playwright|puppeteer)/i;

function utcDayString(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function addDays(dayStr, delta) {
  const d = new Date(`${dayStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

async function sha256Short(input) {
  const buf = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', buf);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < 12; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function isAllowedReferer(referer, allowedHostsCsv) {
  if (!referer) return true;
  try {
    const host = new URL(referer).hostname.toLowerCase();
    const allowed = String(allowedHostsCsv || 'foliokit.top')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    return allowed.includes(host);
  } catch {
    return false;
  }
}

function isBotOrPrefetch(request) {
  const ua = request.headers.get('user-agent') || '';
  if (!ua || BOT_RE.test(ua)) return true;

  const purpose = (request.headers.get('purpose') || request.headers.get('sec-purpose') || '').toLowerCase();
  if (purpose.includes('prefetch') || purpose.includes('preview')) return true;

  return false;
}

async function recordVisit(env, visitorHash, day) {
  const resNew = await env.DB.prepare(
    'INSERT OR IGNORE INTO seen_visitors (hash, first_day) VALUES (?, ?)'
  ).bind(visitorHash, day).run();
  const isNew = (resNew.meta?.changes || 0) > 0 ? 1 : 0;

  const resDaily = await env.DB.prepare(
    'INSERT OR IGNORE INTO daily_seen (day, hash) VALUES (?, ?)'
  ).bind(day, visitorHash).run();
  const isDailyUnique = (resDaily.meta?.changes || 0) > 0 ? 1 : 0;

  await env.DB.prepare(
    `INSERT INTO daily_stats (day, unique_visitors, new_visitors, pageviews)
     VALUES (?, ?, ?, 1)
     ON CONFLICT(day) DO UPDATE SET
       unique_visitors = unique_visitors + excluded.unique_visitors,
       new_visitors = new_visitors + excluded.new_visitors,
       pageviews = pageviews + 1`
  ).bind(day, isDailyUnique, isNew).run();

  if (isDailyUnique === 1) {
    const cutoff = addDays(day, -3);
    await env.DB.prepare('DELETE FROM daily_seen WHERE day < ?').bind(cutoff).run();
  }
}

function buildStatsPayload(rows, todayUtc) {
  const byDay = new Map();
  let firstDay = null;

  for (const r of rows) {
    const day = String(r.day);
    if (!firstDay || day < firstDay) firstDay = day;
    byDay.set(day, {
      uniqueVisitors: Number(r.unique_visitors) || 0,
      newVisitors: Number(r.new_visitors) || 0,
      pageviews: Number(r.pageviews) || 0,
    });
  }

  const series = [];
  let cumulativeUsers = 0;
  let totalPageviews = 0;
  let peakDay = null;

  if (firstDay) {
    const endDay = todayUtc >= firstDay ? todayUtc : firstDay;
    let cursor = firstDay;
    let guard = 0;
    while (cursor <= endDay && guard < 4000) {
      const rec = byDay.get(cursor) || { uniqueVisitors: 0, newVisitors: 0, pageviews: 0 };
      cumulativeUsers += rec.newVisitors;
      totalPageviews += rec.pageviews;
      if (!peakDay || rec.uniqueVisitors > peakDay.uniqueVisitors) {
        peakDay = { day: cursor, uniqueVisitors: rec.uniqueVisitors };
      }
      series.push({
        day: cursor,
        uniqueVisitors: rec.uniqueVisitors,
        newVisitors: rec.newVisitors,
        cumulativeUsers,
        pageviews: rec.pageviews,
      });
      cursor = addDays(cursor, 1);
      guard++;
    }
  }

  const yesterdayUtc = addDays(todayUtc, -1);
  const last7Cutoff = addDays(todayUtc, -6);
  const last30Cutoff = addDays(todayUtc, -29);

  const todayEntry = byDay.get(todayUtc) || { uniqueVisitors: 0, newVisitors: 0, pageviews: 0 };
  const yesterdayEntry = byDay.get(yesterdayUtc) || { uniqueVisitors: 0, newVisitors: 0, pageviews: 0 };

  let last7dUniqueSum = 0;
  let last30dUniqueSum = 0;
  for (const pt of series) {
    if (pt.day >= last7Cutoff && pt.day <= todayUtc) last7dUniqueSum += pt.uniqueVisitors;
    if (pt.day >= last30Cutoff && pt.day <= todayUtc) last30dUniqueSum += pt.uniqueVisitors;
  }

  return {
    site: 'foliokit.top',
    todayUtc,
    updatedAt: new Date().toISOString(),
    totals: {
      totalUniqueUsers: cumulativeUsers,
      todayUniqueVisitors: todayEntry.uniqueVisitors,
      yesterdayUniqueVisitors: yesterdayEntry.uniqueVisitors,
      last7dUniqueSum,
      last30dUniqueSum,
      totalPageviews,
      peakDay: peakDay && peakDay.uniqueVisitors > 0 ? peakDay : null,
      firstDay,
    },
    series,
  };
}

function corsHeaders(extra = {}) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    ...extra,
  };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    if (url.pathname === '/health') {
      return new Response(JSON.stringify({ ok: true, todayUtc: utcDayString() }), {
        headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' }),
      });
    }

    if (url.pathname === '/p.svg' || url.pathname === '/pixel.svg') {
      const headers = {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'X-Content-Type-Options': 'nosniff',
      };

      if (request.method === 'GET' && !isBotOrPrefetch(request)) {
        const referer = request.headers.get('referer') || '';
        if (isAllowedReferer(referer, env.ALLOWED_REFERER_HOSTS)) {
          const ip = request.headers.get('cf-connecting-ip') || '0.0.0.0';
          const ua = (request.headers.get('user-agent') || '').slice(0, 180);
          const salt = env.HASH_SALT || 'folio-stats-v1-default-salt';
          const day = utcDayString();

          ctx.waitUntil(
            sha256Short(`${salt}|${ip}|${ua}`)
              .then((visitorHash) => recordVisit(env, visitorHash, day))
              .catch(() => {})
          );
        }
      }

      return new Response(PIXEL_SVG, { status: 200, headers });
    }

    if (url.pathname === '/api/stats') {
      const bypassCache = url.searchParams.get('fresh') === '1';
      const cache = caches.default;
      const cacheKey = new Request(`${url.origin}/api/stats`, { method: 'GET' });

      if (!bypassCache) {
        const cached = await cache.match(cacheKey);
        if (cached) return cached;
      }

      const { results } = await env.DB.prepare(
        'SELECT day, unique_visitors, new_visitors, pageviews FROM daily_stats ORDER BY day ASC'
      ).all();

      const payload = buildStatsPayload(results || [], utcDayString());
      const response = new Response(JSON.stringify(payload), {
        status: 200,
        headers: corsHeaders({
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': bypassCache ? 'no-store' : 'public, max-age=60',
        }),
      });

      if (!bypassCache) {
        ctx.waitUntil(cache.put(cacheKey, response.clone()));
      }
      return response;
    }

    return new Response(JSON.stringify({ error: 'Not found' }), {
      status: 404,
      headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' }),
    });
  },
};
