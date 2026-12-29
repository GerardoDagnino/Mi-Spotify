const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Allow-Methods': 'GET, PUT, POST, DELETE, OPTIONS',
  'Access-Control-Expose-Headers': 'X-Proxy-Encoded',
  'Access-Control-Max-Age': '86400'
};

const YT_STREAM_CACHE = new Map();
const YT_STREAM_CACHE_MS = 20 * 60 * 1000;
const YT_VISITOR_CACHE = { value: '', until: 0 };
const YT_VISITOR_CACHE_MS = 30 * 60 * 1000;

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
  if (request.method === 'GET' && (path === '/album-tracks' || path.endsWith('/album-tracks'))) {
    return handleAlbumTracks(url);
  }
  if (request.method === 'GET' && (path === '/artist-discography' || path.endsWith('/artist-discography'))) {
    return handleArtistDiscography(url);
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

const SPOTIFY_EMBED_KINDS = ['artist', 'album', 'track'];

function isSpotifyId(value) {
  return /^[A-Za-z0-9]{1,40}$/.test(String(value || ''));
}

function entityImages(entity) {
  const raw = entity && entity.visualIdentity && Array.isArray(entity.visualIdentity.image)
    ? entity.visualIdentity.image
    : [];
  return raw
    .filter(item => item && item.url)
    .map(item => ({
      url: item.url,
      width: Number(item.maxWidth) || Number(item.width) || 0,
      height: Number(item.maxHeight) || Number(item.height) || 0
    }));
}

async function fetchSpotifyEmbedEntity(kind, id) {
  if (!SPOTIFY_EMBED_KINDS.includes(kind) || !isSpotifyId(id)) {
    throw new Error('Identificador de Spotify inválido.');
  }
  let response;
  try {
    response = await fetch('https://open.spotify.com/embed/' + kind + '/' + encodeURIComponent(id), {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9'
      },
      cf: { cacheTtl: 300, cacheEverything: true }
    });
  } catch (error) {
    throw new Error('No se pudo abrir el embed de Spotify: ' + error.message);
  }
  if (!response.ok) {
    throw new Error('Embed de Spotify respondió HTTP ' + response.status);
  }
  const html = await response.text();
  const match = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!match) {
    throw new Error('El embed no trajo datos de Spotify.');
  }
  let data;
  try {
    data = JSON.parse(match[1]);
  } catch (error) {
    throw new Error('No se pudo leer el embed de Spotify.');
  }
  const entity = data && data.props && data.props.pageProps
    && data.props.pageProps.state && data.props.pageProps.state.data
    && data.props.pageProps.state.data.entity;
  if (!entity) throw new Error('El embed no incluyó la ficha solicitada.');
  return entity;
}

async function fetchSpotifyOEmbed(kind, id) {
  if (!SPOTIFY_EMBED_KINDS.includes(kind) || !isSpotifyId(id)) return null;
  try {
    const target = 'https://open.spotify.com/oembed?url=' + encodeURIComponent('https://open.spotify.com/' + kind + '/' + id);
    const response = await fetch(target, {
      headers: { 'Accept': 'application/json' },
      cf: { cacheTtl: 86400, cacheEverything: true }
    });
    if (!response.ok) return null;
    const data = await response.json();
    if (!data) return null;
    return {
      title: typeof data.title === 'string' ? data.title.trim() : '',
      thumbnail: typeof data.thumbnail_url === 'string' ? data.thumbnail_url : ''
    };
  } catch (error) {
    return null;
  }
}

async function handleArtistTop(url) {
  const id = String(url.searchParams.get('id') || '').trim();
  if (!isSpotifyId(id)) {
    return json({ error: { message: 'ID de artista inválido.' } }, 400);
  }

  let entity;
  try {
    entity = await fetchSpotifyEmbedEntity('artist', id);
  } catch (error) {
    return json({ error: { message: error.message } }, 502);
  }

  const items = entity && Array.isArray(entity.trackList)
    ? entity.trackList.filter(item => item && /^spotify:track:/.test(item.uri || ''))
    : [];
  const tracks = await Promise.all(items.map(async item => {
    const trackId = String(item.uri || '').split(':')[2] || '';
    const visual = await fetchSpotifyOEmbed('track', trackId);
    return {
      uri: item.uri,
      name: item.title || (visual && visual.title) || 'Sin título',
      artist: item.subtitle || entity.name || '',
      duration_ms: Number(item.duration) || 0,
      image: visual && visual.thumbnail || ''
    };
  }));

  return json({
    artist: entity.name || '',
    images: entityImages(entity),
    tracks
  });
}

async function handleAlbumTracks(url) {
  const id = String(url.searchParams.get('id') || '').trim();
  if (!isSpotifyId(id)) {
    return json({ error: { message: 'ID de álbum inválido.' } }, 400);
  }
  let entity;
  try {
    entity = await fetchSpotifyEmbedEntity('album', id);
  } catch (error) {
    return json({ error: { message: error.message } }, 502);
  }
  const images = entityImages(entity);
  const name = entity.name || entity.title || 'Álbum';
  const artist = entity.subtitle || '';
  const items = Array.isArray(entity.trackList) ? entity.trackList : [];
  const tracks = items
    .filter(item => item && /^spotify:track:/.test(item.uri || ''))
    .map(item => ({
      uri: item.uri,
      name: item.title || 'Sin título',
      artist: item.subtitle || artist,
      artists: [{ name: item.subtitle || artist }].filter(entry => entry.name),
      duration_ms: Number(item.duration) || 0
    }));

  return json({
    album: {
      id: entity.id || id,
      name: name,
      artist: artist,
      images: images
    },
    tracks: tracks
  });
}

function escapeSparqlLiteral(value) {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/[\r\n]+/g, ' ')
    .trim();
}

async function fetchWikidataAlbumRows(name, language) {
  const safeName = escapeSparqlLiteral(name);
  const query = 'SELECT ?album ?albumLabel ?spotify ?date WHERE { '
    + '?artist rdfs:label "' + safeName + '"@' + language + ' . '
    + '?album wdt:P175 ?artist ; wdt:P2205 ?spotify ; wdt:P31 ?type . '
    + '?type wdt:P279* wd:Q482994 . '
    + 'OPTIONAL { ?album wdt:P577 ?date . } '
    + 'SERVICE wikibase:label { bd:serviceParam wikibase:language "en,es". } '
    + '} LIMIT 40';
  const target = 'https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(query);
  let response;
  try {
    response = await fetch(target, {
      headers: {
        'Accept': 'application/sparql-results+json',
        'User-Agent': 'MiSpotify/1.0 (+https://github.com/GerardoDagnino/Mi-Spotify)'
      },
      cf: { cacheTtl: 86400, cacheEverything: true }
    });
  } catch (error) {
    throw new Error('No se pudo conectar con Wikidata: ' + error.message);
  }
  if (!response.ok) throw new Error('Wikidata respondió HTTP ' + response.status);
  let data;
  try {
    data = await response.json();
  } catch (error) {
    throw new Error('Respuesta inválida de Wikidata.');
  }
  const bindings = data && data.results && Array.isArray(data.results.bindings)
    ? data.results.bindings
    : [];
  return bindings.map(row => ({
    spotify: row.spotify && row.spotify.value || '',
    label: row.albumLabel && row.albumLabel.value || '',
    date: row.date && row.date.value || ''
  }));
}

async function handleArtistDiscography(url) {
  const name = String(url.searchParams.get('name') || '').trim();
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 12, 1), 20);
  if (!name) return json({ error: { message: 'Falta el nombre del artista.' } }, 400);
  if (name.length > 160) return json({ error: { message: 'Nombre de artista demasiado largo.' } }, 400);

  let rows = [];
  try {
    rows = await fetchWikidataAlbumRows(name, 'en');
    if (!rows.length) rows = await fetchWikidataAlbumRows(name, 'es');
  } catch (error) {
    return json({ error: { message: error.message || 'No se pudo consultar el catálogo de respaldo.' } }, 502);
  }

  const seen = new Set();
  const candidates = [];
  rows.forEach(row => {
    const id = String(row.spotify || '').trim();
    if (!/^[A-Za-z0-9]{22}$/.test(id) || seen.has(id)) return;
    seen.add(id);
    const label = /^Q\d+$/.test(String(row.label || '').trim()) ? '' : String(row.label || '').trim();
    candidates.push({
      id: id,
      name: label,
      release_date: String(row.date || '').slice(0, 10)
    });
  });
  candidates.sort((a, b) => String(b.release_date || '').localeCompare(String(a.release_date || '')));
  const desired = Math.min(Math.max(limit, 1), 16);
  const livePattern = /\b(live|en vivo|ao vivo|unplugged|acustico|acústico|en directo|concert)\b/i;
  const liveCandidates = candidates.filter(album => livePattern.test(album.name || ''));
  const regularCandidates = candidates.filter(album => !livePattern.test(album.name || ''));
  const liveBoost = desired >= 4 ? liveCandidates.slice(0, 2) : [];
  const selected = liveBoost.concat(regularCandidates.slice(0, desired + 2)).slice(0, 16);

  const albums = (await Promise.all(selected.map(async album => {
    const visual = await fetchSpotifyOEmbed('album', album.id);
    const title = (visual && visual.title) || album.name;
    if (!title) return null;
    return {
      id: album.id,
      name: title,
      uri: 'spotify:album:' + album.id,
      album_type: 'album',
      release_date: album.release_date,
      total_tracks: 0,
      images: visual && visual.thumbnail
        ? [{ url: visual.thumbnail, width: 300, height: 300 }]
        : [],
      artists: [{ name: name }],
      source: 'wikidata'
    };
  }))).filter(Boolean);

  const liveAlbums = albums.filter(album => livePattern.test(album.name || ''));
  const regularAlbums = albums.filter(album => !livePattern.test(album.name || ''));
  const liveTake = desired >= 4 ? liveAlbums.slice(0, Math.min(2, desired)) : [];
  const finalAlbums = regularAlbums.slice(0, Math.max(0, desired - liveTake.length)).concat(liveTake);
  finalAlbums.sort((a, b) => String(b.release_date || '').localeCompare(String(a.release_date || '')));
  return json({ artist: name, albums: finalAlbums, source: 'wikidata' });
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
  const filter = String(url.searchParams.get('filter') || 'relevance').trim().toLowerCase();
  const pageToken = String(url.searchParams.get('pageToken') || '').trim();
  const isShorts = filter === 'shorts';

  const yt = new URL('https://www.googleapis.com/youtube/v3/search');
  yt.searchParams.set('part', 'snippet');
  yt.searchParams.set('type', 'video');
  yt.searchParams.set('maxResults', isShorts ? '24' : '50');
  yt.searchParams.set('videoEmbeddable', 'true');
  yt.searchParams.set('videoSyndicated', 'true');
  yt.searchParams.set('safeSearch', 'moderate');
  yt.searchParams.set('q', query);
  yt.searchParams.set('key', key);
  if (pageToken) yt.searchParams.set('pageToken', pageToken);
  if (filter === 'date' || filter === 'recent') {
    yt.searchParams.set('order', 'date');
  } else if (filter === 'live') {
    yt.searchParams.set('eventType', 'live');
    yt.searchParams.set('order', 'date');
  } else if (isShorts) {
    yt.searchParams.set('videoDuration', 'short');
    yt.searchParams.set('order', 'relevance');
  } else {
    yt.searchParams.set('order', 'relevance');
  }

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

  const rawItems = (data.items || []).filter(item => item && item.id && item.id.videoId);
  const ids = rawItems.map(item => item.id.videoId);
  const durations = await fetchYouTubeDurations(ids, key);
  let items = rawItems.map(item => {
    const videoId = item.id.videoId;
    return {
      id: { videoId },
      snippet: {
        title: item.snippet && item.snippet.title || 'Video',
        channelTitle: item.snippet && item.snippet.channelTitle || '',
        thumbnails: item.snippet && item.snippet.thumbnails || {},
        duration: durations[videoId] || '',
        publishedAt: item.snippet && item.snippet.publishedAt || '',
        liveBroadcastContent: item.snippet && item.snippet.liveBroadcastContent || 'none'
      }
    };
  });
  if (isShorts) items = items.filter(it => isLikelyShort(it.snippet && it.snippet.duration));
  const channel = pageToken ? null : await fetchYouTubeChannel(query, key);
  return json({ items, channel, nextPageToken: data.nextPageToken || '', quotaUnits: pageToken ? 101 : 102 });
}

function parseIsoDurationSeconds(iso) {
  const m = String(iso || '').match(/^P(?:(\d+)D)?T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!m) return 0;
  return ((Number(m[1]) || 0) * 86400) + ((Number(m[2]) || 0) * 3600) + ((Number(m[3]) || 0) * 60) + (Number(m[4]) || 0);
}

function isLikelyShort(iso) {
  const s = parseIsoDurationSeconds(iso);
  return s > 0 && s <= 70;
}

async function fetchYouTubeDurations(ids, key) {
  const map = {};
  if (!ids.length) return map;
  const url = new URL('https://www.googleapis.com/youtube/v3/videos');
  url.searchParams.set('part', 'contentDetails');
  url.searchParams.set('id', ids.slice(0, 50).join(','));
  url.searchParams.set('key', key);
  try {
    const r = await fetch(url.toString(), { headers: { 'Accept': 'application/json' } });
    if (!r.ok) return map;
    const data = await r.json();
    (data.items || []).forEach(item => {
      if (item && item.id && item.contentDetails && item.contentDetails.duration) {
        map[item.id] = item.contentDetails.duration;
      }
    });
  } catch (e) {}
  return map;
}

async function fetchYouTubeChannel(query, key) {
  const searchUrl = new URL('https://www.googleapis.com/youtube/v3/search');
  searchUrl.searchParams.set('part', 'snippet');
  searchUrl.searchParams.set('type', 'channel');
  searchUrl.searchParams.set('maxResults', '1');
  searchUrl.searchParams.set('q', query);
  searchUrl.searchParams.set('key', key);
  let channelId = '';
  try {
    const r = await fetch(searchUrl.toString(), { headers: { 'Accept': 'application/json' } });
    if (r.ok) {
      const data = await r.json();
      const first = (data.items || [])[0];
      if (first && first.id && first.id.channelId) channelId = first.id.channelId;
    }
  } catch (e) {}
  if (!channelId) return null;
  const url = new URL('https://www.googleapis.com/youtube/v3/channels');
  url.searchParams.set('part', 'snippet,statistics');
  url.searchParams.set('id', channelId);
  url.searchParams.set('key', key);
  try {
    const r = await fetch(url.toString(), { headers: { 'Accept': 'application/json' } });
    if (!r.ok) return null;
    const data = await r.json();
    const c = (data.items || [])[0];
    if (!c) return null;
    const thumbs = (c.snippet && c.snippet.thumbnails) || {};
    const thumb = thumbs.medium || thumbs.default || {};
    const stats = c.statistics || {};
    return {
      id: c.id,
      title: (c.snippet && c.snippet.title) || '',
      thumbnail: thumb.url || '',
      subscribers: stats.subscriberCount || '',
      videoCount: stats.videoCount || ''
    };
  } catch (e) {
    return null;
  }
}

// --- YouTube plan B (proxy de video cuando googlevideo está bloqueado) ---
function isAllowedVideoHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'googlevideo.com' || h.endsWith('.googlevideo.com') || h === 'youtube.com' || h.endsWith('.youtube.com') || h === 'ytimg.com' || h.endsWith('.ytimg.com');
}

function parseYouTubeInitialPlayer(html) {
  let player = null;
  const marker = 'ytInitialPlayerResponse = ';
  const idx = html.indexOf(marker);
  if (idx !== -1) {
    const start = idx + marker.length;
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
    const m = html.match(/"streamingData"\s*:\s*(\{.*?\})\s*,\s*"playbackTracking"/s);
    if (m) {
      try { player = { streamingData: JSON.parse(m[1]) }; } catch (e) {}
    }
  }
  return player;
}

function findYouTubeVisitorData(html) {
  const text = String(html || '');
  const patterns = [
    /"VISITOR_DATA"\s*:\s*"((?:[^"\\]|\\.)*)"/,
    /"visitorData"\s*:\s*"((?:[^"\\]|\\.)*)"/
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (!match || !match[1]) continue;
    try { return JSON.parse('"' + match[1] + '"'); } catch (e) { return match[1]; }
  }
  return '';
}

function pickYouTubeProgressive(formats) {
  const progressive = (Array.isArray(formats) ? formats : [])
    .filter(f => f && f.url && !f.signatureCipher && f.audioQuality && f.qualityLabel);
  progressive.sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
  return progressive[0] || null;
}

function directFromWatchPlayer(player) {
  if (!player || !player.streamingData) return null;
  const sd = player.streamingData;
  const formats = []
    .concat(Array.isArray(sd.formats) ? sd.formats : [])
    .concat(Array.isArray(sd.adaptiveFormats) ? sd.adaptiveFormats : []);
  const pick = pickYouTubeProgressive(formats);
  if (!pick || !pick.url) return null;
  return {
    ok: true,
    mode: 'single',
    url: pick.url,
    mimeType: pick.mimeType || '',
    quality: pick.qualityLabel || pick.quality || '',
    source: 'youtube-watch'
  };
}

function youtubeFormatHeight(format) {
  const height = Number(format && format.height);
  if (height > 0) return height;
  const match = String(format && format.qualityLabel || '').match(/(\d+)\s*p/i);
  return match ? Number(match[1]) : 0;
}

function pickYouTubeVideo(formats) {
  const mp4Avc = formats.filter(f => /^video\/mp4/i.test(String(f.mimeType || '')) && /avc1/i.test(String(f.mimeType || '')));
  const pool = (mp4Avc.length ? mp4Avc : formats).slice();
  pool.sort((a, b) => youtubeFormatHeight(b) - youtubeFormatHeight(a) || (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
  const capped = pool.filter(f => youtubeFormatHeight(f) > 0 && youtubeFormatHeight(f) <= 1080);
  return capped[0] || pool[pool.length - 1] || null;
}

function pickYouTubeAudio(formats) {
  const mp4 = formats.filter(f => /^audio\/mp4/i.test(String(f.mimeType || '')));
  const pool = (mp4.length ? mp4 : formats).slice();
  pool.sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
  return pool[0] || null;
}

function pickYouTubeAudioOptions(formats) {
  const list = formats.filter(f => /^audio\//i.test(String(f.mimeType || '')) && f.url);
  const seen = new Set();
  const out = [];
  for (const f of list) {
    const track = (f.audioTrack && (f.audioTrack.displayName || f.audioTrack.id)) || '';
    const lang = (f.audioTrack && f.audioTrack.id) || f.language || '';
    const key = String(f.itag || '') + '|' + String(f.mimeType || '') + '|' + lang;
    if (seen.has(key)) continue;
    seen.add(key);
    const mime = String(f.mimeType || '');
    const isMp4 = /^audio\/mp4/i.test(mime);
    const kbps = Math.round((Number(f.bitrate) || 0) / 1000);
    const label = (track ? (track + ' / ') : (lang ? (lang + ' / ') : '')) + (isMp4 ? 'm4a' : (mime.split(';')[0].replace('audio/','') || 'audio')) + (kbps ? (' ' + kbps + 'kbps') : '');
    out.push({ url: f.url, mimeType: mime, bitrate: Number(f.bitrate) || 0, itag: f.itag || null, label: label || 'Audio', lang, track });
  }
  out.sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
  return out.slice(0, 8);
}

async function extractFromInnertube(id, visitorData) {
  const clients = [
    {
      name: 'visionos',
      clientName: 'VISIONOS',
      clientVersion: '1.02',
      clientId: '101',
      deviceMake: 'Apple',
      deviceModel: 'RealityDevice17,1',
      osName: 'visionOS',
      osVersion: '26.5.23O471',
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
    },
    {
      name: 'ios_producer',
      clientName: 'IOS_PRODUCER',
      clientVersion: '0.147.945',
      clientId: '92',
      deviceMake: 'Apple',
      deviceModel: 'iPhone16,2',
      osName: 'iPhone',
      osVersion: '18.3.2.22D82',
      userAgent: 'com.google.ios.youtubeproducer/0.147.945 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)'
    },
    {
      name: 'android_vr',
      clientName: 'ANDROID_VR',
      clientVersion: '1.65.10',
      clientId: '28',
      deviceMake: 'Oculus',
      deviceModel: 'Quest 3',
      androidSdkVersion: 32,
      osName: 'Android',
      osVersion: '12L',
      userAgent: 'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip'
    }
  ];

  const errors = [];
  for (const cfg of clients) {
    const client = {
      clientName: cfg.clientName,
      clientVersion: cfg.clientVersion,
      hl: 'en',
      gl: 'US'
    };
    for (const field of ['deviceMake', 'deviceModel', 'androidSdkVersion', 'osName', 'osVersion', 'userAgent']) {
      if (cfg[field] !== undefined) client[field] = cfg[field];
    }
    if (visitorData) client.visitorData = visitorData;

    const headers = {
      'Content-Type': 'application/json',
      'User-Agent': cfg.userAgent,
      'X-YouTube-Client-Name': cfg.clientId,
      'X-YouTube-Client-Version': cfg.clientVersion,
      'Origin': 'https://www.youtube.com',
      'Referer': 'https://www.youtube.com/watch?v=' + encodeURIComponent(id)
    };
    if (visitorData) headers['X-Goog-Visitor-Id'] = visitorData;

    let r;
    let text;
    try {
      r = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          context: { client },
          videoId: id,
          contentCheckOk: true,
          racyCheckOk: true,
          playbackContext: {
            contentPlaybackContext: { html5Preference: 'HTML5_PREF_WANTS' }
          }
        })
      });
      text = await r.text();
    } catch (e) {
      errors.push(cfg.name + ': ' + (e && e.message ? e.message : 'fetch error'));
      continue;
    }

    let data = null;
    try { data = JSON.parse(text); } catch (e) { data = null; }
    if (!r.ok) {
      errors.push(cfg.name + ' HTTP ' + r.status);
      continue;
    }
    const playability = (data && data.playabilityStatus) || {};
    if (playability.status && playability.status !== 'OK') {
      errors.push(cfg.name + ': ' + (playability.reason || playability.status));
      continue;
    }
    const sd = (data && data.streamingData) || {};
    const formats = []
      .concat(Array.isArray(sd.formats) ? sd.formats : [])
      .concat(Array.isArray(sd.adaptiveFormats) ? sd.adaptiveFormats : []);
    const direct = formats.filter(f => f && f.url && !f.signatureCipher);
    const progressive = pickYouTubeProgressive(direct);
    if (progressive) {
      return {
        ok: true,
        mode: 'single',
        url: progressive.url,
        mimeType: progressive.mimeType || '',
        quality: progressive.qualityLabel || progressive.quality || '',
        source: 'innertube-' + cfg.name
      };
    }
    const video = pickYouTubeVideo(direct.filter(f => /^video\//i.test(String(f.mimeType || ''))));
    const audio = pickYouTubeAudio(direct.filter(f => /^audio\//i.test(String(f.mimeType || ''))));
    const audioOptions = pickYouTubeAudioOptions(direct.filter(f => /^audio\//i.test(String(f.mimeType || ''))));
    if (video && audio) {
      return {
        ok: true,
        mode: 'split',
        video: {
          url: video.url,
          mimeType: video.mimeType || '',
          quality: video.qualityLabel || video.quality || '',
          bitrate: Number(video.bitrate) || 0
        },
        audio: {
          url: audio.url,
          mimeType: audio.mimeType || '',
          bitrate: Number(audio.bitrate) || 0
        },
        audioOptions,
        source: 'innertube-' + cfg.name
      };
    }
    errors.push(cfg.name + ': sin video/audio directos');
  }
  throw new Error(errors.slice(0, 5).join(' | '));
}

function cacheYouTubeStream(id, data) {
  while (YT_STREAM_CACHE.size >= 80) {
    YT_STREAM_CACHE.delete(YT_STREAM_CACHE.keys().next().value);
  }
  YT_STREAM_CACHE.set(id, { data, until: Date.now() + YT_STREAM_CACHE_MS });
  return json(data);
}

async function extractFromInvidious(id) {
  const instances = ['https://yt.chocolatemoo53.com', 'https://eu.yt.chocolatemoo53.com'];
  const errors = [];
  for (const base of instances) {
    const host = new URL(base).hostname;
    try {
      const r = await fetch(base + '/api/v1/videos/' + encodeURIComponent(id), {
        headers: {
          'Accept': 'application/json',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
          'Origin': base,
          'Referer': base + '/'
        }
      });
      if (!r.ok) { errors.push(host + ' HTTP ' + r.status); continue; }
      const text = await r.text();
      let data = null;
      try { data = JSON.parse(text); } catch (e) { data = null; }
      if (!data || data.error) {
        errors.push(host + ' respuesta invalida');
        continue;
      }

      const adaptive = (Array.isArray(data.adaptiveFormats) ? data.adaptiveFormats : [])
        .filter(f => f && f.url)
        .map(f => ({
          url: f.url,
          mimeType: String(f.type || f.mimeType || ''),
          bitrate: Number(f.bitrate) || 0,
          height: Number(f.height) || 0,
          qualityLabel: String(f.qualityLabel || ''),
          audioQuality: String(f.audioQuality || '')
        }));
      const video = pickYouTubeVideo(adaptive.filter(f => /^video\//i.test(f.mimeType)));
      const audio = pickYouTubeAudio(adaptive.filter(f => /^audio\//i.test(f.mimeType)));
      const audioOptions = pickYouTubeAudioOptions(adaptive.filter(f => /^audio\//i.test(f.mimeType)));
      if (video && audio) {
        return {
          ok: true,
          mode: 'split',
          video: {
            url: video.url,
            mimeType: video.mimeType,
            quality: video.qualityLabel || video.quality || '',
            bitrate: video.bitrate
          },
          audio: {
            url: audio.url,
            mimeType: audio.mimeType,
            bitrate: audio.bitrate
          },
          audioOptions,
          source: 'invidious-' + host
        };
      }

      const muxed = (Array.isArray(data.formatStreams) ? data.formatStreams : [])
        .filter(f => f && f.url && /^video\//i.test(String(f.type || f.mimeType || '')));
      muxed.sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
      if (muxed[0]) {
        const pick = muxed[0];
        return {
          ok: true,
          mode: 'single',
          url: pick.url,
          mimeType: pick.mimeType || pick.type || '',
          quality: pick.qualityLabel || pick.quality || pick.resolution || '',
          source: 'invidious-' + host
        };
      }
      errors.push(host + ' sin formatos utilizables');
    } catch (e) {
      errors.push(host + ': ' + (e && e.message ? e.message : 'error'));
    }
  }
  throw new Error(errors.join(' | '));
}

async function fetchYouTubeVisitorId() {
  const r = await fetch('https://www.youtube.com/youtubei/v1/visitor_id?prettyPrint=false', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
      'Origin': 'https://www.youtube.com',
      'Referer': 'https://www.youtube.com/'
    },
    body: JSON.stringify({
      context: {
        client: {
          clientName: 'WEB',
          clientVersion: '2.20261222.00.00',
          hl: 'en',
          gl: 'US'
        }
      }
    })
  });
  if (!r.ok) throw new Error('visitor_id HTTP ' + r.status);
  const data = await r.json();
  const raw = data && data.responseContext && data.responseContext.visitorData;
  const visitorData = typeof raw === 'string' ? raw : (raw && typeof raw.visitorData === 'string' ? raw.visitorData : '');
  if (!visitorData) throw new Error('visitor_id sin visitorData');
  return visitorData;
}

function saveYouTubeVisitorData(value) {
  if (!value) return;
  YT_VISITOR_CACHE.value = value;
  YT_VISITOR_CACHE.until = Date.now() + YT_VISITOR_CACHE_MS;
}

async function loadYouTubeVisitor(id, force) {
  if (!force && YT_VISITOR_CACHE.value && YT_VISITOR_CACHE.until > Date.now()) {
    return { visitorData: YT_VISITOR_CACHE.value, fromCache: true, player: null };
  }
  const errors = [];
  try {
    const visitorData = await fetchYouTubeVisitorId();
    saveYouTubeVisitorData(visitorData);
    return { visitorData, fromCache: false, player: null };
  } catch (e) {
    errors.push('visitor_id: ' + (e && e.message ? e.message : 'error'));
  }
  try {
    const watch = await fetchYouTubeWatch(id);
    if (watch.visitorData) saveYouTubeVisitorData(watch.visitorData);
    return { visitorData: watch.visitorData || '', fromCache: false, player: watch.player || null };
  } catch (e) {
    errors.push('youtube-watch: ' + (e && e.message ? e.message : 'error'));
  }
  throw new Error(errors.join(' | '));
}

async function handleYouTubeStream(url) {
  const id = String(url.searchParams.get('id') || '').trim();
  if (!/^[A-Za-z0-9_-]{6,20}$/.test(id)) {
    return json({ error: { message: 'ID de video invalido.' } }, 400);
  }

  const cached = YT_STREAM_CACHE.get(id);
  if (cached && cached.until > Date.now()) return json(cached.data);

  const errors = [];
  let visitorData = '';
  let visitorFromCache = false;

  const loadVisitor = async (force) => {
    const v = await loadYouTubeVisitor(id, force);
    visitorData = v.visitorData || '';
    visitorFromCache = v.fromCache;
    if (v.player) {
      const direct = directFromWatchPlayer(v.player);
      if (direct) return direct;
      errors.push('youtube-watch: sin formato progresivo directo');
    }
    return null;
  };

  try {
    const direct = await loadVisitor(false);
    if (direct) return cacheYouTubeStream(id, direct);
  } catch (e) {
    errors.push('visitor: ' + (e && e.message ? e.message : 'error'));
  }

  if (visitorData) {
    let firstError = '';
    try {
      const it = await extractFromInnertube(id, visitorData);
      if (it && (it.url || (it.video && it.audio))) return cacheYouTubeStream(id, it);
    } catch (e) {
      firstError = e && e.message ? e.message : 'error';
      errors.push('innertube: ' + firstError);
    }

    const retryable = visitorFromCache || /bot|sign in|LOGIN_REQUIRED|HTTP 429|HTTP 400/i.test(firstError);
    if (retryable) {
      try {
        const direct = await loadVisitor(true);
        if (direct) return cacheYouTubeStream(id, direct);
        if (visitorData) {
          const it = await extractFromInnertube(id, visitorData);
          if (it && (it.url || (it.video && it.audio))) return cacheYouTubeStream(id, it);
        }
      } catch (e) {
        errors.push('innertube(renovado): ' + (e && e.message ? e.message : 'error'));
      }
    }
  } else {
    errors.push('sin visitorData');
  }

  try {
    const inv = await extractFromInvidious(id);
    if (inv && (inv.url || (inv.video && inv.audio))) return cacheYouTubeStream(id, inv);
  } catch (e) {
    errors.push('invidious: ' + (e && e.message ? e.message : 'error'));
  }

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
        return cacheYouTubeStream(id, { ok: true, mode: 'single', url: pick.url, mimeType: pick.mimeType || '', quality: pick.quality || '', source: base });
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

async function fetchYouTubeWatch(id) {
  const watchUrl = 'https://www.youtube.com/watch?v=' + encodeURIComponent(id) + '&hl=en';
  const r = await fetch(watchUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9'
    }
  });
  if (!r.ok) throw new Error('watch HTTP ' + r.status);
  const html = await r.text();
  return {
    player: parseYouTubeInitialPlayer(html),
    visitorData: findYouTubeVisitorData(html)
  };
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
    const usage = (data && data.usage) || {};
    const rate = {
      limitTokens: groqHeaderNumber(r, 'x-ratelimit-limit-tokens'),
      remainingTokens: groqHeaderNumber(r, 'x-ratelimit-remaining-tokens'),
      resetTokens: r.headers.get('x-ratelimit-reset-tokens') || '',
      limitRequests: groqHeaderNumber(r, 'x-ratelimit-limit-requests'),
      remainingRequests: groqHeaderNumber(r, 'x-ratelimit-remaining-requests'),
      resetRequests: r.headers.get('x-ratelimit-reset-requests') || ''
    };
    return json({
      ok: true,
      model: model.id,
      answer: answer || 'Sin respuesta.',
      usage: {
        prompt: Number(usage.prompt_tokens) || 0,
        completion: Number(usage.completion_tokens) || 0,
        total: Number(usage.total_tokens) || 0
      },
      rate
    });
  }

  return json({ error: { message: friendlyGroqError(lastError, lastStatus) } }, lastStatus);
}

function groqHeaderNumber(response, name) {
  const value = response.headers.get(name);
  if (!value) return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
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
