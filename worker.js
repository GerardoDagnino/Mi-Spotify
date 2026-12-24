const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Allow-Methods': 'GET, PUT, POST, DELETE, OPTIONS',
  'Access-Control-Expose-Headers': 'X-Proxy-Encoded',
  'Access-Control-Max-Age': '86400'
};

addEventListener('fetch', event => {
  event.respondWith(handle(event.request));
});

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json', ...extra }
  });
}

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

function relay(response) {
  const out = new Headers(CORS);
  const contentType = response.headers.get('Content-Type');
  if (contentType) out.set('Content-Type', contentType);
  return new Response(response.body, { status: response.status, headers: out });
}

function decodeToken(value) {
  try {
    return atob(String(value)).split('').reverse().join('');
  } catch (error) {
    return String(value || '');
  }
}

async function handle(request) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS });
  }

  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '');
  if (request.method === 'POST' && (path === '/echo' || path.endsWith('/echo'))) {
    return handleEcho(request);
  }
  if (request.method === 'POST' && (path === '/proxy' || path.endsWith('/proxy'))) {
    return handleSimplePost(request);
  }
  if (request.method === 'GET' && (path === '/artist-top' || path.endsWith('/artist-top'))) {
    return handleArtistTop(url);
  }
  if (request.method === 'GET' && (path === '/artist-related' || path.endsWith('/artist-related'))) {
    return handleArtistRelated(url);
  }
  if (request.method === 'GET' && (path === '/youtube-search' || path.endsWith('/youtube-search'))) {
    return handleYouTubeSearch(url);
  }
  if (request.method === 'GET' && (path === '/youtube-stream' || path.endsWith('/youtube-stream'))) {
    return handleYouTubeStream(url);
  }
  if (request.method === 'GET' && (path === '/youtube-video' || path.endsWith('/youtube-video'))) {
    return handleYouTubeVideo(request, url);
  }
  if (request.method === 'POST' && (path === '/ai-chat' || path.endsWith('/ai-chat'))) {
    return handleAIChat(request);
  }

  const target = url.searchParams.get('url');
  if (!target || !target.startsWith('https://api.spotify.com/')) {
    return new Response('Invalid target', { status: 400, headers: CORS });
  }

  const headers = new Headers();
  const auth = request.headers.get('Authorization');
  const contentType = request.headers.get('Content-Type');
  if (auth) headers.set('Authorization', auth);
  if (contentType) headers.set('Content-Type', contentType);

  let response;
  try {
    response = await fetch(target, {
      method: request.method,
      headers,
      body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body
    });
  } catch (error) {
    return json({ error: { message: 'Worker no pudo conectar con Spotify: ' + error.message } }, 502);
  }

  return relay(response);
}

async function handleArtistTop(url) {
  const id = String(url.searchParams.get('id') || '').trim();
  if (!/^[A-Za-z0-9]+$/.test(id)) {
    return json({ error: { message: 'ID de artista inválido.' } }, 400);
  }

  let response;
  try {
    response = await fetch('https://open.spotify.com/embed/artist/' + encodeURIComponent(id), {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9'
      },
      cf: { cacheTtl: 300, cacheEverything: true }
    });
  } catch (error) {
    return json({ error: { message: 'No se pudo abrir el embed de Spotify: ' + error.message } }, 502);
  }

  if (!response.ok) {
    return json({ error: { message: 'Embed de Spotify respondió HTTP ' + response.status } }, response.status);
  }

  const html = await response.text();
  const match = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!match) {
    return json({ error: { message: 'El embed no trajo datos de canciones.' } }, 502);
  }

  let data;
  try {
    data = JSON.parse(match[1]);
  } catch (error) {
    return json({ error: { message: 'No se pudo leer el embed de Spotify.' } }, 502);
  }

  const entity = data && data.props && data.props.pageProps
    && data.props.pageProps.state && data.props.pageProps.state.data
    && data.props.pageProps.state.data.entity;
  const tracks = entity && Array.isArray(entity.trackList)
    ? entity.trackList.filter(item => item && /^spotify:track:/.test(item.uri || '')).map(item => ({
      uri: item.uri,
      name: item.title || 'Sin título',
      artist: item.subtitle || entity.name || '',
      duration_ms: Number(item.duration) || 0
    }))
    : [];

  return json({ artist: entity && entity.name || '', tracks: tracks });
}

function normalizeRelatedName(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchDeezerJson(target) {
  let response;
  try {
    response = await fetch(target, {
      headers: { 'Accept': 'application/json', 'User-Agent': 'MiSpotifyWorker/1.0' },
      cf: { cacheTtl: 86400, cacheEverything: true }
    });
  } catch (error) {
    throw new Error('No se pudo conectar con Deezer: ' + error.message);
  }
  if (!response.ok) throw new Error('Deezer respondio HTTP ' + response.status);
  return response.json();
}

async function handleArtistRelated(url) {
  const name = String(url.searchParams.get('name') || '').trim();
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 10, 1), 20);
  if (!name) return json({ error: { message: 'Falta el nombre del artista.' } }, 400);
  try {
    const search = await fetchDeezerJson('https://api.deezer.com/search/artist?q=' + encodeURIComponent(name) + '&limit=5');
    const candidates = search && Array.isArray(search.data)
      ? search.data.filter(item => item && item.id && item.name)
      : [];
    const needle = normalizeRelatedName(name);
    const match = candidates.find(item => normalizeRelatedName(item.name) === needle) || candidates[0];
    if (!match) return json({ artists: [] });
    const related = await fetchDeezerJson('https://api.deezer.com/artist/' + encodeURIComponent(match.id) + '/related?limit=' + limit);
    const artists = (related && Array.isArray(related.data) ? related.data : [])
      .filter(item => item && item.name)
      .map(item => ({
        name: item.name,
        picture: item.picture_medium || item.picture_big || item.picture || '',
        fans: Number(item.nb_fan) || 0
      }));
    return json({ artist: match.name, artists });
  } catch (error) {
    return json({ error: { message: error.message || 'No se pudieron cargar artistas parecidos.' } }, 502);
  }
}

async function handleEcho(request) {
  let payload;
  try {
    payload = JSON.parse(await request.text());
  } catch (error) {
    return json({ error: { message: 'JSON inválido en el eco.' } }, 400);
  }

  const data = payload.t ? decodeToken(payload.t) : String(payload.data || '');
  return json({ ok: true, length: data.length });
}

async function handleSimplePost(request) {
  let payload;
  try {
    payload = JSON.parse(await request.text());
  } catch (error) {
    return json({ error: { message: 'JSON inválido en el proxy.' } }, 400);
  }

  const target = String(payload.url || '');
  if (!target.startsWith('https://api.spotify.com/')) {
    return json({ error: { message: 'Destino inválido.' } }, 400);
  }

  const method = String(payload.method || 'GET').toUpperCase();
  if (!['GET', 'HEAD', 'POST', 'PUT', 'DELETE'].includes(method)) {
    return json({ error: { message: 'Método inválido.' } }, 400);
  }

  const token = payload.t ? decodeToken(payload.t) : String(payload.token || '');
  if (!token) {
    return json({ error: { message: 'Falta el token de Spotify.' } }, 401);
  }

  const headers = new Headers({ Authorization: 'Bearer ' + token });
  const body = payload.body == null
    ? undefined
    : (typeof payload.body === 'string' ? payload.body : JSON.stringify(payload.body));
  if (body !== undefined) headers.set('Content-Type', 'application/json');

  let response;
  try {
    response = await fetch(target, {
      method,
      headers,
      body: ['GET', 'HEAD'].includes(method) ? undefined : body
    });
  } catch (error) {
    return json({ error: { message: 'Worker no pudo conectar con Spotify: ' + error.message } }, 502);
  }

  if (payload.encode) {
    const buffer = await response.arrayBuffer();
    return json(
      {
        status: response.status,
        type: response.headers.get('Content-Type') || 'application/json',
        retryAfter: response.headers.get('Retry-After'),
        body: toBase64(buffer)
      },
      200,
      { 'X-Proxy-Encoded': '1' }
    );
  }

  return relay(response);
}

async function handleYouTubeSearch(url) {
  const query = String(url.searchParams.get('q') || '').trim();
  if (!query) {
    return json({ error: { message: 'Falta el texto a buscar.' } }, 400);
  }
  const key = String(typeof YOUTUBE_API_KEY !== 'undefined' ? YOUTUBE_API_KEY : '').trim();
  if (!key) {
    return json({ error: { message: 'Falta configurar la clave de YouTube en el servidor.' } }, 500);
  }

  const yt = new URL('https://www.googleapis.com/youtube/v3/search');
  yt.searchParams.set('part', 'snippet');
  yt.searchParams.set('type', 'video');
  yt.searchParams.set('maxResults', '12');
  yt.searchParams.set('videoEmbeddable', 'true');
  yt.searchParams.set('videoSyndicated', 'true');
  yt.searchParams.set('safeSearch', 'moderate');
  yt.searchParams.set('q', query);
  yt.searchParams.set('key', key);

  let response;
  try {
    response = await fetch(yt.toString(), { headers: { 'Accept': 'application/json' } });
  } catch (error) {
    return json({ error: { message: 'No se pudo conectar con YouTube: ' + error.message } }, 502);
  }

  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return json({ error: { message: 'Respuesta inválida de YouTube.' } }, 502);
  }

  if (!response.ok) {
    const reason = data && data.error && data.error.message ? data.error.message : ('HTTP ' + response.status);
    return json({ error: { message: reason } }, response.status);
  }

  const items = (data.items || []).filter(item => item && item.id && item.id.videoId).map(item => ({
    id: { videoId: item.id.videoId },
    snippet: {
      title: item.snippet && item.snippet.title || 'Video',
      channelTitle: item.snippet && item.snippet.channelTitle || '',
      thumbnails: item.snippet && item.snippet.thumbnails || {}
    }
  }));
  return json({ items: items });
}

// --- YouTube plan B (proxy de video cuando googlevideo está bloqueado) ---
function isAllowedVideoHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'googlevideo.com' || h.endsWith('.googlevideo.com') || h === 'youtube.com' || h.endsWith('.youtube.com') || h === 'ytimg.com' || h.endsWith('.ytimg.com');
}

async function extractFromInnertube(id) {
  const body = {
    context: { client: { clientName: 'ANDROID', clientVersion: '19.09.37', androidSdkVersion: 30, hl: 'en', gl: 'US' } },
    videoId: id,
    contentCheckOk: true,
    racyCheckOk: true
  };
  const r = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'com.google.android.youtube/19.09.37 (Linux; U; Android 11) gzip' },
    body: JSON.stringify(body)
  });
  if (!r.ok) throw new Error('innertube HTTP ' + r.status);
  const j = await r.json();
  const status = j && j.playabilityStatus && j.playabilityStatus.status;
  if (status && status !== 'OK') throw new Error('playability ' + status);
  const sd = j.streamingData || {};
  const formats = [].concat(Array.isArray(sd.formats)?sd.formats:[]).concat(Array.isArray(sd.adaptiveFormats)?sd.adaptiveFormats:[]);
  const progressive = formats.filter(f => f && f.url && !f.signatureCipher && f.audioQuality && f.qualityLabel);
  progressive.sort((a,b)=>(Number(b.bitrate)||0)-(Number(a.bitrate)||0));
  let pick = progressive[0];
  if (!pick) {
    const any = formats.filter(f => f && f.url && !f.signatureCipher);
    any.sort((a,b)=>(Number(b.bitrate)||0)-(Number(a.bitrate)||0));
    pick = any[0];
  }
  if (!pick || !pick.url) throw new Error('sin url directa');
  return { ok:true, url: pick.url, mimeType: pick.mimeType||'', quality: pick.qualityLabel||pick.quality||'', source:'innertube-android' };
}

async function handleYouTubeStream(url) {
  const id = String(url.searchParams.get('id') || '').trim();
  if (!/^[A-Za-z0-9_-]{6,20}$/.test(id)) {
    return json({ error: { message: 'ID de video invalido.' } }, 400);
  }

  const errors = [];

  // 1) Direct extraction from YouTube watch page (progressive url without signatureCipher)
  try {
    const direct = await extractFromYouTubeWatch(id);
    if (direct && direct.url) return json(direct);
  } catch (e) {
    errors.push('youtube-watch: ' + (e && e.message ? e.message : 'error'));
  }

  // 2) Innertube player endpoint
  try {
    const it = await extractFromInnertube(id);
    if (it && it.url) return json(it);
  } catch (e) {
    errors.push('innertube: ' + (e && e.message ? e.message : 'error'));
  }

  // 3) Piped instances fallback
  const instances = [
    'https://pipedapi.kavin.rocks',
    'https://pipedapi.reallyaweso.me',
    'https://api.piped.private.coffee',
    'https://pipedapi.darkness.services',
    'https://pipedapi.orangenet.cc',
    'https://pipedapi.adminforge.de',
    'https://pipedapi.in.projectsegfau.lt'
  ];

  for (const base of instances) {
    try {
      const r = await fetch(base + '/streams/' + encodeURIComponent(id), {
        headers: { 'Accept': 'application/json', 'User-Agent': 'Mozilla/5.0' }
      });
      if (!r.ok) { errors.push(base + ' HTTP ' + r.status); continue; }
      const data = await r.json();
      const all = []
        .concat(Array.isArray(data.videoStreams) ? data.videoStreams : [])
        .concat(Array.isArray(data.audioStreams) ? data.audioStreams : []);
      const progressive = all.filter(s => s && s.url && !s.videoOnly && /mp4|webm/i.test(String(s.mimeType || s.format || '')));
      progressive.sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
      const pick = progressive[0] || null;
      if (pick && pick.url) {
        return json({ ok: true, url: pick.url, mimeType: pick.mimeType || '', quality: pick.quality || '', source: base });
      }
      errors.push(base + ' sin stream utilizable');
    } catch (e) {
      errors.push(base + ' error');
    }
  }
  return json({ error: { message: 'No se pudo obtener un stream alternativo. ' + errors.slice(0, 5).join(' | ') } }, 502);
}

async function handleYouTubeVideo(request, url) {
  const target = String(url.searchParams.get('url') || '').trim();
  let parsed;
  try { parsed = new URL(target); } catch (e) { return new Response('Bad url', { status: 400, headers: CORS }); }
  if (parsed.protocol !== 'https:' || !isAllowedVideoHost(parsed.hostname)) {
    return new Response('Host no permitido', { status: 403, headers: CORS });
  }

  const headers = new Headers();
  const range = request.headers.get('Range') || request.headers.get('range');
  if (range) headers.set('Range', range);
  headers.set('User-Agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36');
  headers.set('Accept', '*/*');

  let upstream;
  try {
    upstream = await fetch(parsed.toString(), { method: 'GET', headers, redirect: 'follow' });
  } catch (e) {
    return json({ error: { message: 'No se pudo conectar al servidor de video: ' + e.message } }, 502);
  }

  const out = new Headers(CORS);
  const copy = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag'];
  for (const name of copy) {
    const v = upstream.headers.get(name);
    if (v) out.set(name, v);
  }
  if (!out.get('accept-ranges')) out.set('accept-ranges', 'bytes');
  out.set('Cache-Control', 'no-store');
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

async function extractFromYouTubeWatch(id) {
  // Try to extract a progressive (audio+video) URL from YouTube watch page.
  // Works only for formats that expose a direct url (no signatureCipher).
  const watchUrl = 'https://www.youtube.com/watch?v=' + encodeURIComponent(id) + '&hl=en';
  const r = await fetch(watchUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9'
    }
  });
  if (!r.ok) throw new Error('watch HTTP ' + r.status);
  const html = await r.text();
  let player = null;
  const marker = 'ytInitialPlayerResponse = ';
  const idx = html.indexOf(marker);
  if (idx !== -1) {
    const start = idx + marker.length;
    // Find matching JSON object by brace counting
    let depth = 0; let end = -1; let inStr = false; let esc = false;
    for (let i = start; i < html.length; i++) {
      const ch = html[i];
      if (inStr) {
        if (esc) { esc = false; continue; }
        if (ch === '\\') { esc = true; continue; }
        if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') { inStr = true; continue; }
      if (ch === '{') depth++;
      else if (ch === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
    }
    if (end > start) {
      try { player = JSON.parse(html.slice(start, end)); } catch (e) { player = null; }
    }
  }
  if (!player) {
    // fallback: try to find "streamingData"
    const m = html.match(/"streamingData"\s*:\s*(\{.*?\})\s*,\s*"playbackTracking"/s);
    if (m) {
      try { player = { streamingData: JSON.parse(m[1]) }; } catch (e) {}
    }
  }
  if (!player || !player.streamingData) throw new Error('sin streamingData');
  const sd = player.streamingData;
  const formats = []
    .concat(Array.isArray(sd.formats) ? sd.formats : [])
    .concat(Array.isArray(sd.adaptiveFormats) ? sd.adaptiveFormats : []);
  // prefer progressive (has audio+video) with direct url
  const progressive = formats.filter(f => f && f.url && !f.signatureCipher && f.audioQuality && f.qualityLabel);
  progressive.sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
  let pick = progressive[0];
  if (!pick) {
    // try any with url
    const any = formats.filter(f => f && f.url && !f.signatureCipher);
    any.sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
    pick = any[0];
  }
  if (!pick || !pick.url) throw new Error('sin url directa (posible signatureCipher)');
  return { ok: true, url: pick.url, mimeType: pick.mimeType || '', quality: pick.qualityLabel || pick.quality || '', source: 'youtube-watch' };
}


async function handleAIChat(request) {
  const apiKey = (typeof GROQ_API_KEY !== 'undefined' && GROQ_API_KEY) ? String(GROQ_API_KEY).trim() : '';
  if (!apiKey) {
    return json({ error: { message: 'Falta configurar GROQ_API_KEY en el Worker.' } }, 500);
  }

  let body;
  try { body = await request.json(); } catch (e) { body = {}; }
  const prompt = String(body && (body.prompt || body.message || body.q) || '').trim();
  if (!prompt) return json({ error: { message: 'Escribe una pregunta.' } }, 400);
  if (prompt.length > 4000) return json({ error: { message: 'La pregunta es muy larga (max 4000 caracteres).' } }, 400);

  const incoming = Array.isArray(body && body.messages) ? body.messages : [];
  const messages = [{
    role: 'system',
    content: 'Eres un asistente util dentro de una pagina web personal. Responde en espanol, claro y directo. Si la pregunta necesita datos actuales de internet, usa la herramienta de busqueda web disponible y da una respuesta concreta.'
  }];
  incoming.slice(-10).forEach(m => {
    const text = String(m && (m.text || m.content) || '').trim();
    if (!text) return;
    const role = (m && m.role === 'user') ? 'user' : 'assistant';
    messages.push({ role, content: text });
  });
  if (!messages.length || messages[messages.length - 1].role !== 'user' || messages[messages.length - 1].content !== prompt) {
    messages.push({ role: 'user', content: prompt });
  }

  const models = [
    { id: 'openai/gpt-oss-120b', browserSearch: true },
    { id: 'openai/gpt-oss-20b', browserSearch: true },
    { id: 'llama-3.3-70b-versatile', browserSearch: false }
  ];

  let lastError = 'No se pudo obtener respuesta.';
  let lastStatus = 502;
  for (const model of models) {
    const payload = {
      model: model.id,
      messages,
      temperature: 0.5,
      max_completion_tokens: 1800
    };
    if (model.browserSearch) {
      payload.tools = [{ type: 'browser_search' }];
      payload.reasoning_effort = 'low';
    }

    let r;
    try {
      r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + apiKey
        },
        body: JSON.stringify(payload)
      });
    } catch (e) {
      lastError = 'No se pudo conectar con Groq: ' + (e && e.message ? e.message : e);
      lastStatus = 502;
      continue;
    }

    const text = await r.text();
    let data = null;
    try { data = JSON.parse(text); } catch (e) { data = null; }

    if (!r.ok) {
      const msg = (data && data.error && data.error.message) ? data.error.message : ('Groq HTTP ' + r.status);
      lastError = msg;
      lastStatus = r.status;
      if (r.status === 400 || r.status === 404 || r.status === 429 || r.status === 503) continue;
      return json({ error: { message: friendlyGroqError(msg, r.status) } }, r.status);
    }

    const message = ((((data || {}).choices || [])[0] || {}).message) || {};
    let answer = '';
    if (typeof message.content === 'string') answer = message.content;
    else if (Array.isArray(message.content)) {
      answer = message.content.map(part => (part && typeof part.text === 'string') ? part.text : '').join('');
    }
    answer = answer.trim();
    return json({ ok: true, model: model.id, answer: answer || 'Sin respuesta.' });
  }

  return json({ error: { message: friendlyGroqError(lastError, lastStatus) } }, lastStatus);
}

function friendlyGroqError(msg, status) {
  const m = String(msg || '');
  if (/invalid.*api.*key|incorrect api key|unauthorized/i.test(m) || status === 401) {
    return 'La clave de Groq no es valida o fue revocada. Revisa GROQ_API_KEY en el Worker.';
  }
  if (/quota|rate.?limit|too many requests|tokens per/i.test(m) || status === 429) {
    return 'La API de Groq alcanzo el limite de uso o cuota ahora mismo. Espera un momento e intentalo de nuevo.';
  }
  if (/not found|does not exist|no longer available|decommissioned/i.test(m) || status === 404) {
    return 'El modelo de Groq no esta disponible para esta clave. (' + m + ')';
  }
  if (status === 503) {
    return 'Groq no esta disponible temporalmente. Intentalo de nuevo en un momento.';
  }
  return m || 'Error al consultar Groq.';
}
