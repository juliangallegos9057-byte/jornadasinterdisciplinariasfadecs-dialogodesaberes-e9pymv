/**
 * Cloudflare Worker para JIFADECS 2027
 * - Endpoint /api/rss: proxy seguro con allowlist de medios regionales/Google News,
 *   lectura acotada por tamaño, parseo XML/RSS/Atom a JSON y caché de 20 min en Cloudflare Edge.
 * - Resto de rutas: servidas directamente por Workers Static Assets (SPA).
 */

const RSS_CACHE_TTL_SECONDS = 20 * 60; // 20 minutos (dentro del rango 15-30 min)
const MAX_RSS_BYTES = 1_500_000; // 1.5 MB máximo para evitar abuso de memoria en el Worker
const UPSTREAM_TIMEOUT_MS = 8000;

const ALLOWED_RSS_HOSTS = new Set([
  'news.google.com',
  'www.rionegro.com.ar',
  'rionegro.com.ar',
  'www.anroca.com.ar',
  'anroca.com.ar',
  'www.lmneuquen.com',
  'lmneuquen.com',
  'mase.lmneuquen.com',
  'masp.lmneuquen.com',
  'www.lmcipolletti.com',
  'lmcipolletti.com',
  'www.lmcipolletti.com.ar',
  'lmcipolletti.com.ar',
  'www.cipo360.com.ar',
  'cipo360.com.ar',
  'www.elcordillerano.com.ar',
  'elcordillerano.com.ar',
  'www.anbariloche.com.ar',
  'anbariloche.com.ar',
  'barilochedigital.com',
  'www.barilochedigital.com',
  'www.adnrionegro.com.ar',
  'adnrionegro.com.ar',
  'www.noticiasnet.com.ar',
  'noticiasnet.com.ar',
  'www.loprincipal.com.ar',
  'loprincipal.com.ar',
  'riocoloradoinforma.com.ar',
  'www.riocoloradoinforma.com.ar',
  'www.mejorinformado.com',
  'mejorinformado.com',
  'www.diariamenteneuquen.com.ar',
  'diariamenteneuquen.com.ar',
  'www.diarioandino.com.ar',
  'diarioandino.com.ar',
  'www.laangosturadigital.com.ar',
  'laangosturadigital.com.ar',
  'realidadsm.com',
  'www.realidadsm.com',
  'cutralcoalinstante.com',
  'www.cutralcoalinstante.com',
  'www.neuqueninforma.gob.ar',
  'neuqueninforma.gob.ar',
  'www.eldiarioar.com',
  'eldiarioar.com',
  'agencia.farco.org.ar',
  'www.boletinoficial.gob.ar',
  'boletinoficial.gob.ar'
]);

function isAllowedRssUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string' || rawUrl.length > 2000) {
    return null;
  }
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_RSS_HOSTS.has(host)) return null;
    if (host === 'news.google.com' && !parsed.pathname.startsWith('/rss/')) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function decodeXmlEntities(str) {
  if (!str) return '';
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, num) => {
      const code = Number(num);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&amp;/g, '&')
    .trim();
}

function extractTagValue(block, tagNames) {
  for (const tag of tagNames) {
    const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
    const match = block.match(re);
    if (match && match[1]) {
      return decodeXmlEntities(match[1]);
    }
  }
  return '';
}

function extractAtomLink(block) {
  const hrefMatch = block.match(/<link\b[^>]*\bhref=["']([^"']+)["'][^>]*>/i);
  if (hrefMatch && hrefMatch[1]) {
    return decodeXmlEntities(hrefMatch[1]);
  }
  return extractTagValue(block, ['link', 'guid']);
}

function parseRssOrAtomXml(xmlText) {
  const items = [];
  if (!xmlText || typeof xmlText !== 'string') return items;

  // RSS 2.0: <item>...</item>
  const rssMatches = xmlText.match(/<item\b[^>]*>[\s\S]*?<\/item>/gi) || [];
  for (const block of rssMatches) {
    const title = extractTagValue(block, ['title']);
    const link = extractTagValue(block, ['link', 'guid']);
    const description = extractTagValue(block, ['description', 'content:encoded']);
    const pubDate = extractTagValue(block, ['pubDate', 'dc:date', 'published', 'updated']);
    const author = extractTagValue(block, ['source', 'dc:creator', 'author']);

    if (title || link) {
      items.push({ title, link, description, pubDate, author });
    }
    if (items.length >= 60) break;
  }

  if (items.length > 0) return items;

  // Atom: <entry>...</entry>
  const atomMatches = xmlText.match(/<entry\b[^>]*>[\s\S]*?<\/entry>/gi) || [];
  for (const block of atomMatches) {
    const title = extractTagValue(block, ['title']);
    const link = extractAtomLink(block);
    const description = extractTagValue(block, ['summary', 'content']);
    const pubDate = extractTagValue(block, ['published', 'updated']);
    const author = extractTagValue(block, ['name', 'author']);

    if (title || link) {
      items.push({ title, link, description, pubDate, author });
    }
    if (items.length >= 60) break;
  }

  return items;
}

async function readBoundedText(response, maxBytes) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          throw new Error('RSS payload exceeds maximum allowed size');
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(combined);
}

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders
    }
  });
}

async function handleRssProxy(request, ctx) {
  if (request.method !== 'GET') {
    return jsonResponse({ status: 'error', message: 'Method not allowed' }, 405, {
      Allow: 'GET'
    });
  }

  const reqUrl = new URL(request.url);
  const targetParam = reqUrl.searchParams.get('url');
  const forceRefresh = reqUrl.searchParams.get('refresh') === '1';
  const targetUrl = isAllowedRssUrl(targetParam);

  if (!targetUrl) {
    return jsonResponse(
      { status: 'error', message: 'RSS URL not allowed or invalid' },
      403
    );
  }

  const cache = caches.default;
  const cacheUrl = new URL('/api/rss', reqUrl.origin);
  cacheUrl.searchParams.set('url', targetUrl.toString());
  const cacheKey = new Request(cacheUrl.toString(), { method: 'GET' });

  if (!forceRefresh) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      const hitHeaders = new Headers(cached.headers);
      hitHeaders.set('X-Cache', 'HIT');
      return new Response(cached.body, {
        status: cached.status,
        headers: hitHeaders
      });
    }
  }

  try {
    const upstream = await fetch(targetUrl.toString(), {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; JIFADECS-2027-NewsWorker/1.0; +https://jornadasinterdisciplinariasfadecs-dialogodesaberes.jifadecs.workers.dev)',
        Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5'
      }
    });

    if (!upstream.ok) {
      return jsonResponse(
        { status: 'error', message: 'Upstream RSS returned error', upstreamStatus: upstream.status },
        502,
        { 'Cache-Control': 'no-store' }
      );
    }

    const xmlText = await readBoundedText(upstream, MAX_RSS_BYTES);
    const items = parseRssOrAtomXml(xmlText);

    const payload = {
      status: 'ok',
      sourceUrl: targetUrl.toString(),
      cachedAt: new Date().toISOString(),
      items
    };

    const response = jsonResponse(payload, 200, {
      'Cache-Control': `public, max-age=${RSS_CACHE_TTL_SECONDS}, s-maxage=${RSS_CACHE_TTL_SECONDS}`,
      'X-Cache': 'MISS'
    });

    ctx.waitUntil(cache.put(cacheKey, response.clone()));
    return response;
  } catch (err) {
    console.error(JSON.stringify({
      event: 'rss_proxy_error',
      host: targetUrl.hostname,
      error: err instanceof Error ? err.message : String(err)
    }));
    return jsonResponse(
      { status: 'error', message: 'Failed to fetch or parse RSS feed' },
      504,
      { 'Cache-Control': 'no-store' }
    );
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === '/api/rss') {
      return handleRssProxy(request, ctx);
    }

    return env.ASSETS.fetch(request);
  }
};
