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
  if (request.method === 'GET' && (path === '/youtube-search' || path.endsWith('/youtube-search'))) {
    return handleYouTubeSearch(url);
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
