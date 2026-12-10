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
