const CLIENT_ID = 'acfd4245080049a9b62687d90f3317c4';
const REDIRECT_URI = window.location.hostname.endsWith('.github.io')
  ? 'https://GerardoDagnino.github.io/Mi-Spotify/'
  : window.location.origin + window.location.pathname;
const SCOPES = [
  'playlist-read-private',
  'playlist-read-collaborative',
  'playlist-modify-public',
  'playlist-modify-private',
  'streaming',
  'user-read-private',
  'user-read-email',
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-top-read',
  'user-read-recently-played'
];

const STATE_KEY = 'spotify_pkce_state';
const VERIFIER_KEY = 'spotify_pkce_verifier';
const TOKEN_KEY = 'spotify_tokens';

function randomString(length) {
  const array = new Uint8Array(length);
  crypto.getRandomValues(array);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from(array, byte => chars[byte % chars.length]).join('');
}

function base64url(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256(text) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return base64url(hash);
}

async function login() {
  await startLogin(SCOPES);
}

async function startLogin(scopes) {
  const verifier = randomString(64);
  const challenge = await sha256(verifier);
  const state = randomString(16);
  sessionStorage.setItem(VERIFIER_KEY, verifier);
  sessionStorage.setItem(STATE_KEY, state);

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    state: state,
    code_challenge_method: 'S256',
    code_challenge: challenge,
    show_dialog: 'true'
  });
  if (scopes.length) params.set('scope', scopes.join(' '));

  window.location.href = 'https://accounts.spotify.com/authorize?' + params.toString();
}

function parseCallback() {
  const params = new URLSearchParams(window.location.search);
  if (params.has('error')) {
    const raw = window.location.search;
    history.replaceState({}, document.title, window.location.pathname);
    const description = params.get('error_description');
    throw new Error(params.get('error') + (description ? ': ' + description : '') + ' | callback: ' + raw);
  }
  const code = params.get('code');
  if (!code) return null;
  const state = params.get('state');
  if (state !== sessionStorage.getItem(STATE_KEY)) throw new Error('State inválido');
  history.replaceState({}, document.title, window.location.pathname);
  return code;
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function requestToken(body) {
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      const response = await fetch('https://accounts.spotify.com/api/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: controller.signal
      }).finally(() => clearTimeout(timer));
      if (response.status === 429 || response.status >= 500) {
        lastError = new Error('Spotify respondió ' + response.status + ' al renovar la sesión.');
        await wait(700 * Math.pow(2, attempt));
        continue;
      }
      return response;
    } catch (error) {
      lastError = error;
      await wait(700 * Math.pow(2, attempt));
    }
  }
  throw lastError || new Error('No se pudo conectar con Spotify para renovar la sesión.');
}

async function exchangeCode(code) {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: code,
    redirect_uri: REDIRECT_URI,
    client_id: CLIENT_ID,
    code_verifier: sessionStorage.getItem(VERIFIER_KEY)
  });
  const response = await requestToken(body);
  if (!response.ok) throw new Error('No se pudo obtener el token (' + response.status + ')');
  const data = await response.json();
  sessionStorage.removeItem(VERIFIER_KEY);
  sessionStorage.removeItem(STATE_KEY);
  return saveTokens(data);
}

function getTokens() {
  const raw = sessionStorage.getItem(TOKEN_KEY);
  return raw ? JSON.parse(raw) : null;
}

function saveTokens(data) {
  const previous = getTokens();
  const tokens = {
    access_token: data.access_token,
    refresh_token: data.refresh_token || (previous && previous.refresh_token),
    expires_at: Date.now() + ((data.expires_in || 3600) - 60) * 1000,
    scope: data.scope || (previous && previous.scope) || ''
  };
  sessionStorage.setItem(TOKEN_KEY, JSON.stringify(tokens));
  return tokens;
}

function hasScope(scope) {
  const tokens = getTokens();
  if (!tokens || !tokens.scope) return false;
  return tokens.scope.split(/\s+/).includes(scope);
}

let refreshPromise = null;

async function getValidAccessToken() {
  const tokens = getTokens();
  if (!tokens || !tokens.access_token) return null;
  if (Date.now() < tokens.expires_at) return tokens.access_token;

  // Evita renovaciones concurrentes: Spotify rota el refresh_token y dos
  // peticiones simultáneas harían fallar la segunda (invalid_grant) y cerrarían
  // la sesión, lo que detendría la reproducción.
  if (refreshPromise) return refreshPromise;

  refreshPromise = (async () => {
    const current = getTokens();
    if (!current || !current.access_token) return null;
    if (Date.now() < current.expires_at) return current.access_token;
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: current.refresh_token,
      client_id: CLIENT_ID
    });
    let response;
    try {
      response = await requestToken(body);
    } catch (error) {
      throw new Error('No se pudo renovar la sesión con Spotify: ' + error.message);
    }
    if (!response.ok) {
      if (response.status === 400 || response.status === 401) logout();
      return null;
    }
    const updated = saveTokens(await response.json());
    return updated.access_token;
  })();

  try {
    return await refreshPromise;
  } finally {
    refreshPromise = null;
  }
}

function logout() {
  sessionStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(VERIFIER_KEY);
  sessionStorage.removeItem(STATE_KEY);
}
