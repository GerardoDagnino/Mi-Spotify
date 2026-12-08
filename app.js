let player = null;
let deviceId = null;
let currentContext = null;
let shuffleState = false;
let repeatState = 'off';
let seeking = false;
let repeatRestarting = false;
let localCatalog = null;
let currentPaused = true;
let currentPosition = 0;
let currentDuration = 0;
let currentTrack = null;
let pipWindow = null;
let pipNodes = null;
let pipSeeking = false;
let playerHasState = false;
let currentVolume = 0.8;
const OWNER_EMAIL = 'gerardoangecala@gmail.com';
const OWNER_KEY = 'mi_spotify_owner';
const DEFAULT_PROXY = 'https://flat-poetry-5513.gerardoangecala.workers.dev';

function isOwnerBrowser() {
  return localStorage.getItem(OWNER_KEY) === OWNER_EMAIL;
}

function getProxyUrl() {
  return (localStorage.getItem('spotify_proxy') || DEFAULT_PROXY).trim().replace(/\/$/, '');
}

function isForbidden(error) {
  return /403|Forbidden/i.test(error.message || '');
}

function activateOwner() {
  const email = prompt('Correo de Spotify para activar el catálogo en este navegador:');
  if (!email) return;
  if (email.trim().toLowerCase() === OWNER_EMAIL) {
    localStorage.setItem(OWNER_KEY, OWNER_EMAIL);
    alert('Catálogo activado en este navegador.');
  } else {
    alert('El correo no coincide con el dueño de la página.');
  }
}

function showRestrictedNotice(container) {
  const notice = document.createElement('div');
  notice.className = 'offline-notice';
  notice.textContent = 'Esta red bloquea api.spotify.com. El catálogo guardado solo está activo en el navegador de ' + OWNER_EMAIL + '.';
  container.prepend(notice);
}

function cacheGet(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (error) {
    return fallback;
  }
}

function cacheSet(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {}
}

function showOfflineNotice(container, message) {
  const notice = document.createElement('div');
  notice.className = 'offline-notice';
  notice.textContent = 'Modo sin conexión con la API: ' + message + '. Mostrando datos guardados en este navegador.';
  container.prepend(notice);
}

async function getLocalCatalog() {
  if (!isOwnerBrowser()) return { playlists: [] };
  if (localCatalog) return localCatalog;
  try {
    const response = await fetch('catalog.json?v=2');
    localCatalog = response.ok ? await response.json() : { playlists: [] };
  } catch (error) {
    localCatalog = { playlists: [] };
  }
  return localCatalog;
}

async function exportCatalog() {
  const button = document.getElementById('export-btn');
  button.disabled = true;
  button.textContent = 'Exportando…';
  try {
    const playlists = await loadAllPlaylists();
    const catalog = { playlists: [] };
    for (const playlist of playlists) {
      let rows = [];
      let restricted = false;
      try {
        rows = await loadAllPlaylistItems(playlist.id, document.getElementById('tracks'));
      } catch (error) {
        if (isForbidden(error)) restricted = true;
        else throw error;
      }
      catalog.playlists.push({
        id: playlist.id,
        name: playlist.name,
        uri: playlist.uri,
        restricted: restricted,
        tracks: rows.map(row => asTrack(row.item) || asTrack(row.track)).filter(Boolean)
      });
      document.getElementById('device-info').textContent = 'Exportando… ' + catalog.playlists.length + '/' + playlists.length;
    }
    const blob = new Blob([JSON.stringify(catalog, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'catalog.json';
    link.click();
    URL.revokeObjectURL(link.href);
    document.getElementById('device-info').textContent = 'Catálogo descargado: súbelo a GitHub como catalog.json';
  } catch (error) {
    document.getElementById('device-info').textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = 'Exportar';
  }
}

window.onSpotifyWebPlaybackSDKReady = setupPlayer;

function showLogoutModal() {
  const modal = document.getElementById('logout-modal');
  if (!modal) {
    finishLogout();
    return;
  }
  modal.hidden = false;
  document.getElementById('logout-confirm').focus();
}

function closeLogoutModal() {
  const modal = document.getElementById('logout-modal');
  if (modal) modal.hidden = true;
  const logoutButton = document.querySelector('#user-area button');
  if (logoutButton) logoutButton.focus();
}

function finishLogout() {
  const spotifyLogout = window.open('https://accounts.spotify.com/en/logout', '_blank');
  logout();
  if (spotifyLogout) {
    setTimeout(() => {
      spotifyLogout.close();
      location.replace(location.pathname);
    }, 2500);
  } else {
    location.replace(location.pathname);
  }
}

const DIAG_SPOTIFY_URL = 'https://api.spotify.com/v1/search?q=diagnostico&type=track&limit=1';
let diagnosticsRunning = false;

function encodeToken(token) {
  return btoa(token.split('').reverse().join(''));
}

function randomBase64(size) {
  const bytes = new Uint8Array(Math.ceil(size * 3 / 4));
  crypto.getRandomValues(bytes);
  let binary = '';
  bytes.forEach(byte => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary).slice(0, size);
}

function diagError(error) {
  return (error && (error.name || 'Error')) + ': ' + (error && error.message ? error.message : String(error));
}

async function diagFetch(url, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(url, { ...init, cache: 'no-store', signal: controller.signal });
    let text = '';
    try {
      text = (await response.text()).slice(0, 220);
    } catch (error) {}
    return {
      status: response.status,
      type: response.headers.get('content-type') || '',
      text: text
    };
  } finally {
    clearTimeout(timer);
  }
}

function renderDiagnostics(results) {
  const list = document.getElementById('diag-list');
  if (!list) return;
  list.innerHTML = '';
  results.forEach(result => {
    const item = document.createElement('li');
    item.className = 'diag-item ' + result.kind;
    const dot = document.createElement('span');
    dot.className = 'diag-status';
    const body = document.createElement('div');
    const label = document.createElement('div');
    label.className = 'diag-label';
    label.textContent = result.label;
    const detail = document.createElement('div');
    detail.className = 'diag-detail';
    detail.textContent = result.detail;
    body.append(label, detail);
    item.append(dot, body);
    list.appendChild(item);
  });
}

function updateDiagSummary(results) {
  const panel = document.getElementById('diag-panel');
  const summary = document.getElementById('diag-summary');
  const body = document.getElementById('diag-body');
  const toggle = document.getElementById('diag-toggle');
  if (!panel || !summary || !body || !toggle) return;
  const failures = results.filter(result => result.kind === 'fail').length;
  const passes = results.filter(result => result.kind === 'ok').length;
  panel.classList.toggle('fail', failures > 0);
  panel.classList.toggle('ok', failures === 0 && passes > 0);
  summary.textContent = failures
    ? failures + ' fallo' + (failures === 1 ? '' : 's') + ' · ' + passes + ' OK'
    : passes + ' OK';
  if (failures) {
    body.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
  }
}

async function runDiagnostic(results, label, task) {
  try {
    const result = await task();
    if (result && result.kind) {
      results.push({ label: label, kind: result.kind, detail: result.detail });
    } else {
      results.push({ label: label, kind: 'ok', detail: String(result) });
    }
  } catch (error) {
    results.push({ label: label, kind: 'fail', detail: diagError(error) });
  }
  renderDiagnostics(results);
}

async function runDiagnostics() {
  if (diagnosticsRunning) return;
  const list = document.getElementById('diag-list');
  const time = document.getElementById('diag-time');
  const summary = document.getElementById('diag-summary');
  const panel = document.getElementById('diag-panel');
  if (!list || !time || !summary || !panel) return;

  diagnosticsRunning = true;
  const results = [];
  const worker = getProxyUrl();
  panel.classList.remove('ok', 'fail');
  summary.textContent = 'Probando…';
  time.textContent = 'Ejecutando pruebas…';
  list.innerHTML = '';

  try {
    await runDiagnostic(results, 'GitHub Pages · catalog.json', async () => {
      const response = await fetch('catalog.json?diag=' + Date.now(), { cache: 'no-store' });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const data = await response.json();
      return 'HTTP 200 · ' + ((data.playlists || []).length) + ' playlists';
    });

    await runDiagnostic(results, 'Spotify directo · sin token', async () => {
      const probe = await diagFetch(DIAG_SPOTIFY_URL);
      if (!/json/i.test(probe.type)) throw new Error('Respuesta no JSON: HTTP ' + probe.status);
      return 'HTTP ' + probe.status + ' · alcanzable';
    });

    await runDiagnostic(results, 'Spotify directo · preflight', async () => {
      const probe = await diagFetch(DIAG_SPOTIFY_URL, {
        headers: { Authorization: 'Bearer diagnostico' }
      });
      if (!/json/i.test(probe.type)) throw new Error('Respuesta no JSON: HTTP ' + probe.status);
      return 'HTTP ' + probe.status + ' · preflight permitido';
    });

    await runDiagnostic(results, 'Worker · GET sin token', async () => {
      const probe = await diagFetch(worker + '?url=' + encodeURIComponent(DIAG_SPOTIFY_URL));
      if (!/json/i.test(probe.type)) throw new Error('Respuesta no JSON: HTTP ' + probe.status);
      return 'HTTP ' + probe.status + ' · Worker alcanzable';
    });

    await runDiagnostic(results, 'Worker · GET con Authorization', async () => {
      const probe = await diagFetch(worker + '?url=' + encodeURIComponent(DIAG_SPOTIFY_URL), {
        headers: { Authorization: 'Bearer diagnostico' }
      });
      if (!/json/i.test(probe.type)) throw new Error('Respuesta no JSON: HTTP ' + probe.status);
      return 'HTTP ' + probe.status + ' · preflight al Worker permitido';
    });

    await runDiagnostic(results, 'Worker · POST sin preflight', async () => {
      const probe = await diagFetch(worker + '/proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ url: DIAG_SPOTIFY_URL, method: 'GET', t: encodeToken('diagnostico') })
      });
      if (probe.status === 404 || probe.status === 405 || /Invalid target/i.test(probe.text)) {
        throw new Error('HTTP ' + probe.status + ' · falta desplegar el nuevo /proxy');
      }
      if (!/json/i.test(probe.type)) throw new Error('Respuesta no JSON: HTTP ' + probe.status);
      return 'HTTP ' + probe.status + ' · modo simple funcionando';
    });

    await runDiagnostic(results, 'Echo · token real', async () => {
      const token = await getValidAccessToken();
      if (!token) return { kind: 'info', detail: 'Sin sesión iniciada todavía.' };
      const probe = await diagFetch(worker + '/echo', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ t: encodeToken(token) })
      });
      if (!/json/i.test(probe.type)) throw new Error('Respuesta no JSON: HTTP ' + probe.status);
      const data = JSON.parse(probe.text);
      if (!data.ok) throw new Error('El Worker no confirmó el eco.');
      return 'HTTP ' + probe.status + ' · ' + data.length + ' caracteres';
    });

    await runDiagnostic(results, 'Echo · alta entropía', async () => {
      const probe = await diagFetch(worker + '/echo', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ data: randomBase64(240) })
      });
      if (!/json/i.test(probe.type)) throw new Error('Respuesta no JSON: HTTP ' + probe.status);
      const data = JSON.parse(probe.text);
      if (!data.ok) throw new Error('El Worker no confirmó el eco.');
      return 'HTTP ' + probe.status + ' · ' + data.length + ' caracteres aleatorios';
    });

    await runDiagnostic(results, 'Echo · token en 3 partes', async () => {
      const token = await getValidAccessToken();
      if (!token) return { kind: 'info', detail: 'Sin sesión iniciada todavía.' };
      const encoded = encodeToken(token);
      const size = Math.ceil(encoded.length / 3);
      const parts = [
        encoded.slice(0, size),
        encoded.slice(size, size * 2),
        encoded.slice(size * 2)
      ];
      for (let index = 0; index < parts.length; index += 1) {
        const probe = await diagFetch(worker + '/echo', {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain' },
          body: JSON.stringify({ data: parts[index] })
        });
        if (!/json/i.test(probe.type)) {
          throw new Error('Parte ' + (index + 1) + ': respuesta no JSON (HTTP ' + probe.status + ')');
        }
        const data = JSON.parse(probe.text);
        if (!data.ok) throw new Error('Parte ' + (index + 1) + ': el Worker no confirmó el eco.');
      }
      return '3/3 partes · el token troceado pasa';
    });

    await runDiagnostic(results, 'Token refresh · accounts.spotify.com', async () => {
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: 'diagnostico',
        client_id: 'diagnostico'
      });
      const probe = await diagFetch('https://accounts.spotify.com/api/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString()
      });
      if (!/json/i.test(probe.type)) throw new Error('Respuesta no JSON: HTTP ' + probe.status);
      return 'HTTP ' + probe.status + ' · alcanzable';
    });

    await runDiagnostic(results, 'Sesión Spotify · token plano', async () => {
      const token = await getValidAccessToken();
      if (!token) return { kind: 'info', detail: 'Sin sesión iniciada todavía.' };
      const probe = await diagFetch(worker + '/proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ url: 'https://api.spotify.com/v1/me', method: 'GET', token: token })
      });
      if (probe.status === 404 || probe.status === 405 || /Invalid target/i.test(probe.text)) {
        throw new Error('HTTP ' + probe.status + ' · falta desplegar el nuevo /proxy');
      }
      if (!/json/i.test(probe.type)) throw new Error('Respuesta no JSON: HTTP ' + probe.status);
      if (probe.status === 401) throw new Error('HTTP 401 · token rechazado');
      return 'HTTP ' + probe.status + ' · API con sesión';
    });

    await runDiagnostic(results, 'Sesión Spotify · token ofuscado', async () => {
      const token = await getValidAccessToken();
      if (!token) return { kind: 'info', detail: 'Sin sesión iniciada todavía.' };
      const probe = await diagFetch(worker + '/proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ url: 'https://api.spotify.com/v1/me', method: 'GET', t: encodeToken(token) })
      });
      if (probe.status === 404 || probe.status === 405 || /Invalid target/i.test(probe.text)) {
        throw new Error('HTTP ' + probe.status + ' · falta desplegar el nuevo /proxy');
      }
      if (!/json/i.test(probe.type)) throw new Error('Respuesta no JSON: HTTP ' + probe.status);
      if (probe.status === 401) throw new Error('HTTP 401 · token rechazado');
      return 'HTTP ' + probe.status + ' · API con sesión';
    });

    await runDiagnostic(results, 'Sesión Spotify · respuesta codificada', async () => {
      const token = await getValidAccessToken();
      if (!token) return { kind: 'info', detail: 'Sin sesión iniciada todavía.' };
      const probe = await diagFetch(worker + '/proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({
          url: 'https://api.spotify.com/v1/me',
          method: 'GET',
          t: encodeToken(token),
          encode: true
        })
      });
      if (!/json/i.test(probe.type)) throw new Error('Respuesta no JSON: HTTP ' + probe.status);
      if (probe.status !== 200) throw new Error('HTTP ' + probe.status + ' · el Worker no codificó la respuesta');
      return 'HTTP 200 · respuesta de Spotify codificada';
    });

    await runDiagnostic(results, 'Deezer · búsqueda', async () => {
      const probe = await diagFetch('https://api.deezer.com/search?q=diagnostico&limit=1');
      if (!/json/i.test(probe.type)) throw new Error('Respuesta no JSON: HTTP ' + probe.status);
      return 'HTTP ' + probe.status + ' · alcanzable';
    });
  } finally {
    time.textContent = 'Última prueba: ' + new Date().toLocaleTimeString();
    updateDiagSummary(results);
    diagnosticsRunning = false;
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  document.getElementById('redirect-uri').textContent = REDIRECT_URI;
  const diagToggle = document.getElementById('diag-toggle');
  const diagBody = document.getElementById('diag-body');
  diagToggle.addEventListener('click', () => {
    const open = diagBody.hidden;
    diagBody.hidden = !open;
    diagToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  document.getElementById('diag-run').addEventListener('click', runDiagnostics);
  document.getElementById('logout-confirm').addEventListener('click', finishLogout);
  document.getElementById('logout-cancel').addEventListener('click', closeLogoutModal);
  document.getElementById('logout-modal').addEventListener('click', event => {
    if (event.target.id === 'logout-modal') closeLogoutModal();
  });
  document.addEventListener('keydown', event => {
    const modal = document.getElementById('logout-modal');
    if (event.key === 'Escape' && !modal.hidden) closeLogoutModal();
  });
  document.getElementById('login-btn').addEventListener('click', login);
  document.getElementById('play-btn').addEventListener('click', () => {
    runPlayerAction(() => player.togglePlay());
  });
  document.getElementById('prev-btn').addEventListener('click', () => {
    runPlayerActionWithSync(() => player.previousTrack());
  });
  document.getElementById('next-btn').addEventListener('click', () => {
    runPlayerActionWithSync(() => player.nextTrack());
  });
  document.getElementById('shuffle-btn').addEventListener('click', toggleShuffle);
  document.getElementById('repeat-btn').addEventListener('click', cycleRepeat);
  const pipButton = document.getElementById('pip-btn');
  if (!('documentPictureInPicture' in window)) {
    pipButton.hidden = true;
  } else {
    pipButton.addEventListener('click', openMiniPlayer);
  }
  document.getElementById('export-btn').addEventListener('click', exportCatalog);
  document.getElementById('owner-btn').addEventListener('click', activateOwner);
  document.getElementById('search-btn').addEventListener('click', searchTracks);
  document.getElementById('search-input').addEventListener('keydown', event => {
    if (event.key === 'Enter') searchTracks();
  });
  document.getElementById('volume').addEventListener('input', event => {
    currentVolume = Number(event.target.value) / 100;
    if (player) player.setVolume(currentVolume);
    syncVolumeControls();
  });
  document.getElementById('progress').addEventListener('input', event => {
    seeking = true;
    const value = Number(event.target.value);
    const max = Number(event.target.max) || 1;
    event.target.style.setProperty('--progress', (value / max) * 100 + '%');
    document.getElementById('current-time').textContent = formatTime(value);
  });
  document.getElementById('progress').addEventListener('change', event => {
    runPlayerAction(() => player.seek(Number(event.target.value)));
    seeking = false;
  });
  setInterval(updateProgressFromPlayer, 250);
  runDiagnostics();

  try {
    const code = parseCallback();
    if (code) await exchangeCode(code);
  } catch (error) {
    document.getElementById('login-error').textContent = 'No se pudo iniciar sesión: ' + error.message;
  }

  if (getTokens()) {
    await showApp();
  }
});

async function showApp() {
  document.getElementById('login-screen').hidden = true;
  document.getElementById('app-screen').hidden = false;
  document.getElementById('player-bar').hidden = false;

  const userArea = document.getElementById('user-area');
  userArea.innerHTML = '';
  try {
    const me = await api('/v1/me');
    if (me.email && me.email.toLowerCase() === OWNER_EMAIL) {
      localStorage.setItem(OWNER_KEY, OWNER_EMAIL);
    }
    const name = document.createElement('span');
    name.textContent = me.display_name || me.id;
    userArea.appendChild(name);
  } catch (error) {
    const label = document.createElement('span');
    label.textContent = 'Tu cuenta';
    userArea.appendChild(label);
  }
  const logoutButton = document.createElement('button');
  logoutButton.textContent = 'Salir';
  logoutButton.addEventListener('click', showLogoutModal);
  userArea.appendChild(logoutButton);
  await loadPlaylists();
}

function decodeProxyEnvelope(wrapper) {
  const binary = atob(wrapper.body || '');
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new Response(bytes, {
    status: Number(wrapper.status) || 200,
    headers: { 'Content-Type': wrapper.type || 'application/json' }
  });
}

async function fetchViaWorkerSimple(proxy, target, token, options = {}) {
  const response = await fetch(proxy + '/proxy', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify({
      url: target,
      method: (options.method || 'GET').toUpperCase(),
      t: encodeToken(token),
      body: options.body == null ? null : options.body,
      encode: true
    })
  });
  if (response.headers.get('x-proxy-encoded') === '1') {
    return decodeProxyEnvelope(await response.json());
  }
  return response;
}

async function api(path, options = {}) {
  const token = await getValidAccessToken();
  if (!token) throw new Error('Sesión caducada: vuelve a entrar con Spotify.');
  const url = path === '/v1' || path.startsWith('/v1/')
    ? 'https://api.spotify.com' + path
    : 'https://api.spotify.com/v1' + path;
  const init = {
    ...options,
    headers: {
      'Authorization': 'Bearer ' + token,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    }
  };
  const isJsonResponse = response => {
    if (!response || response.status === 204) return true;
    return (response.headers.get('content-type') || '').toLowerCase().includes('application/json');
  };
  const canUseProxyResponse = response => {
    if (!response) return false;
    return response.status === 204 || isJsonResponse(response);
  };

  let response = null;
  let directError = null;
  let proxyError = null;
  try {
    response = await fetch(url, init);
  } catch (error) {
    directError = error;
  }

  const proxy = getProxyUrl();
  if (proxy && (!response || !response.ok || !isJsonResponse(response))) {
    const direct = response;
    try {
      const simple = await fetchViaWorkerSimple(proxy, url, token, options);
      if (canUseProxyResponse(simple) || (!direct && simple.ok)) {
        response = simple;
      } else if (!direct || simple.status === 404 || simple.status === 405) {
        const legacy = await fetch(proxy + '?url=' + encodeURIComponent(url), init);
        if (canUseProxyResponse(legacy) || (!direct && legacy.ok)) response = legacy;
      }
    } catch (error) {
      proxyError = error;
      if (!direct) {
        try {
          const legacy = await fetch(proxy + '?url=' + encodeURIComponent(url), init);
          if (canUseProxyResponse(legacy) || legacy.ok) response = legacy;
        } catch (legacyError) {
          proxyError = legacyError;
        }
      }
    }
  }

  if (!response) {
    const reason = directError ? diagError(directError) : 'sin respuesta';
    const proxyDetail = proxyError ? ' | Worker: ' + diagError(proxyError) : '';
    throw new Error('No se pudo conectar con api.spotify.com (' + reason + proxyDetail + ').');
  }
  if (response.status === 204) return null;

  const text = await response.text();
  if (!response.ok) {
    let detail = response.status + ' ' + response.statusText;
    try {
      const body = JSON.parse(text);
      if (body.error && body.error.message) detail = body.error.message;
    } catch (error) {}
    throw new Error(detail + ' (' + path + ')');
  }
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (error) {
    if (!isJsonResponse(response)) {
      throw new Error('La red devolvió una página de bloqueo en lugar de datos de Spotify (HTTP ' + response.status + ').');
    }
    return text;
  }
}

async function loadPlaylists() {
  const container = document.getElementById('playlists');
  container.innerHTML = '';
  let items;
  try {
    items = await loadAllPlaylists();
    cacheSet('spotify_playlists', items);
  } catch (error) {
    items = isOwnerBrowser() ? cacheGet('spotify_playlists', []) : [];
    if (!items.length) {
      const catalog = await getLocalCatalog();
      items = catalog.playlists || [];
    }
    if (isOwnerBrowser()) showOfflineNotice(container, error.message);
    else showRestrictedNotice(container);
  }
  try {
    if (!items.length) {
      container.textContent = 'No tienes playlists.';
      return;
    }
    for (const item of items) {
      const button = document.createElement('button');
      button.className = 'playlist-item';
      button.textContent = item.name;
      button.addEventListener('click', () => {
        document.querySelectorAll('.playlist-item.active').forEach(active => active.classList.remove('active'));
        button.classList.add('active');
        loadTracks(item);
      });
      container.appendChild(button);
    }
  } catch (error) {
    container.textContent = 'Error: ' + error.message;
  }
}

async function loadAllPlaylists() {
  const all = [];
  let offset = 0;
  while (true) {
    const data = await api('/v1/me/playlists?limit=50&offset=' + offset);
    const rows = data.items || [];
    all.push(...rows);
    if (!data.next || rows.length < 50) break;
    offset += rows.length;
  }
  return all;
}

async function loadAllPlaylistItems(playlistId, container) {
  const all = [];
  const fields = 'items(item(id,name,artists(name),uri,album(name,images),duration_ms)),total,next';
  let offset = 0;
  while (true) {
    const data = await api('/v1/playlists/' + encodeURIComponent(playlistId) + '/items?limit=50&offset=' + offset + '&fields=' + encodeURIComponent(fields));
    const rows = data.items || [];
    all.push(...rows);
    const total = data.total || all.length;
    container.textContent = 'Cargando canciones… ' + all.length + '/' + total;
    if (!data.next || rows.length < 50) break;
    offset += rows.length;
  }
  return all;
}

async function loadTracks(playlist) {
  currentContext = playlist.uri;
  document.getElementById('playlist-title').textContent = playlist.name;
  const container = document.getElementById('tracks');
  container.innerHTML = '';
  let rows;
  try {
    rows = await loadAllPlaylistItems(playlist.id, container);
    cacheSet('spotify_tracks_' + playlist.id, rows);
  } catch (error) {
    rows = isOwnerBrowser() ? cacheGet('spotify_tracks_' + playlist.id, []) : [];
    if (!rows.length) {
      const catalog = await getLocalCatalog();
      const saved = (catalog.playlists || []).find(item => item.id === playlist.id);
      if (saved && saved.restricted) {
        container.textContent = 'Spotify no permite exportar esta playlist: es de otro usuario.';
        return;
      }
      rows = (saved && saved.tracks || []).map(track => ({ item: track }));
    }
    if (!rows.length && isForbidden(error)) {
      container.textContent = 'Spotify solo permite ver el contenido de playlists que creaste o donde eres colaborador.';
      return;
    }
    if (isOwnerBrowser()) showOfflineNotice(container, error.message);
    else showRestrictedNotice(container);
  }
  const tracks = rows.map(row => asTrack(row.item) || asTrack(row.track)).filter(Boolean);
  if (!tracks.length) {
    container.textContent = 'No hay canciones disponibles para esta playlist.';
    return;
  }
  container.innerHTML = '';
  tracks.forEach((track, index) => {
    container.appendChild(createTrackRow(track, index + 1, () => playContext(currentContext, track.uri)));
  });
}

function createSection(title) {
  const heading = document.createElement('h3');
  heading.className = 'result-section';
  heading.textContent = title;
  return heading;
}

function asTrack(value) {
  return value && typeof value === 'object' && value.uri ? value : null;
}

function createTrackRow(track, index, onPlay, actionLabel = 'Reproducir') {
  const row = document.createElement('div');
  row.className = 'track';

  const number = document.createElement('span');
  number.className = 'track-index';
  number.textContent = index;

  const artButton = document.createElement('button');
  artButton.className = 'track-art-button';
  artButton.title = actionLabel;
  artButton.setAttribute('aria-label', actionLabel);
  artButton.addEventListener('click', onPlay);

  const art = document.createElement('img');
  art.className = 'track-art';
  art.alt = '';
  const images = (track.album && track.album.images) || track.images || [];
  if (images.length) art.src = images[images.length - 1].url;

  const overlay = document.createElement('span');
  overlay.className = 'track-play-overlay';
  artButton.append(art, overlay);

  const info = document.createElement('div');
  info.className = 'track-info-row';
  const title = document.createElement('strong');
  title.textContent = track.name;
  const subtitle = document.createElement('small');
  const artists = (track.artists || []).map(artist => artist.name).join(', ');
  subtitle.textContent = artists || (track.album && track.album.name) || 'Spotify';
  info.append(title, subtitle);

  const duration = document.createElement('span');
  duration.className = 'track-duration';
  duration.textContent = track.duration_ms ? formatTime(track.duration_ms) : '';

  row.append(number, artButton, info, duration);
  return row;
}

function formatTime(ms) {
  const total = Math.floor(ms / 1000);
  return Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
}

function updateProgress(position, duration) {
  if (seeking) return;
  const bar = document.getElementById('progress');
  bar.max = Math.max(duration || 0, 1);
  bar.value = position || 0;
  const progress = duration ? Math.min(100, Math.max(0, (position / duration) * 100)) : 0;
  bar.style.setProperty('--progress', progress + '%');
  document.getElementById('current-time').textContent = formatTime(position || 0);
  document.getElementById('duration-time').textContent = formatTime(duration || 0);
  updateMiniProgress(position, duration);
}

async function updateProgressFromPlayer() {
  if (!player) return;
  try {
    const state = await player.getCurrentState();
    if (state) {
      updateProgress(state.position, state.duration);
      if (repeatState === 'track') handleTrackRepeat(state);
    }
  } catch (error) {}
}

async function searchTracks() {
  const query = document.getElementById('search-input').value.trim();
  if (!query) return;
  currentContext = null;
  document.getElementById('playlist-title').textContent = 'Resultados para "' + query + '"';
  const container = document.getElementById('tracks');
  container.innerHTML = 'Buscando…';
  try {
    const data = await api('/v1/search?q=' + encodeURIComponent(query) + '&type=track,album,artist&limit=10');
    const tracks = data.tracks.items;
    const albums = data.albums.items;
    const artists = data.artists.items;
    if (!tracks.length && !albums.length && !artists.length) {
      container.textContent = 'No se encontraron resultados.';
      return;
    }
    container.innerHTML = '';

    if (tracks.length) {
      container.appendChild(createSection('Canciones'));
      tracks.forEach((track, index) => {
        container.appendChild(createTrackRow(track, index + 1, () => playUris([track.uri])));
      });
    }
    if (albums.length) {
      container.appendChild(createSection('Álbumes'));
      albums.forEach((album, index) => {
        container.appendChild(createTrackRow({
          name: album.name,
          artists: album.artists,
          album: { images: album.images },
          uri: album.uri
        }, index + 1, () => playContext(album.uri)));
      });
    }
    if (artists.length) {
      container.appendChild(createSection('Artistas'));
      artists.forEach((artist, index) => {
        const row = createTrackRow({ name: artist.name, uri: artist.uri }, index + 1, () => {
          document.getElementById('search-input').value = artist.name;
          searchTracks();
        }, 'Buscar artista');
        row.querySelector('.track-info-row small').textContent = 'Artista';
        container.appendChild(row);
      });
    }
  } catch (error) {
    const catalog = await getLocalCatalog();
    const found = [];
    const needle = query.toLowerCase();
    for (const playlist of catalog.playlists || []) {
      for (const track of playlist.tracks || []) {
        const artistNames = (track.artists || []).map(artist => artist.name).join(' ');
        const haystack = (track.name + ' ' + artistNames + ' ' + ((track.album && track.album.name) || '')).toLowerCase();
        if (haystack.includes(needle)) found.push(track);
      }
    }
    container.innerHTML = '';
    if (isOwnerBrowser()) showOfflineNotice(container, 'búsqueda en el catálogo guardado');
    else {
      showRestrictedNotice(container);
      return;
    }
    if (!found.length) {
      container.appendChild(document.createTextNode('No hay resultados en el catálogo guardado.'));
      return;
    }
    container.appendChild(createSection('Canciones guardadas'));
    found.slice(0, 100).forEach((track, index) => {
      container.appendChild(createTrackRow(track, index + 1, () => playUris([track.uri])));
    });
  }
}

async function playUris(uris, quiet = false) {
  if (!deviceId) {
    if (!quiet) setDeviceInfo('El reproductor aún no está listo.');
    return false;
  }
  try {
    await api('/v1/me/player/play?device_id=' + encodeURIComponent(deviceId), {
      method: 'PUT',
      body: JSON.stringify({ uris: uris })
    });
    return true;
  } catch (error) {
    if (!quiet) {
      setDeviceInfo('Red bloqueada: inicia la canción desde tu móvil eligiendo este navegador como dispositivo; luego usa los controles.');
    }
    return false;
  }
}

async function toggleShuffle() {
  shuffleState = !shuffleState;
  updatePlaybackButtons();
  renderMiniPlayer();
  try {
    await api('/v1/me/player/shuffle?state=' + shuffleState, { method: 'PUT' });
  } catch (error) {
    setDeviceInfo('Aleatorio: ' + (shuffleState ? 'sí' : 'no') + '.');
  }
}

async function cycleRepeat() {
  const states = ['off', 'track'];
  const next = states[(states.indexOf(repeatState) + 1) % states.length];
  repeatState = next;
  updatePlaybackButtons();
  renderMiniPlayer();
  try {
    await api('/v1/me/player/repeat?state=' + next, { method: 'PUT' });
  } catch (error) {
    setDeviceInfo('Repetir: canción activado.');
  }
}

async function handleTrackRepeat(state) {
  if (repeatState !== 'track' || repeatRestarting) return;
  if (!state || !state.duration) return;
  if (state.duration - state.position > 300) return;
  const shouldResume = !!state.paused;
  repeatRestarting = true;
  try {
    await player.setVolume(0);
    await player.seek(0);
    if (shouldResume) await player.togglePlay();
    const target = currentVolume;
    let value = 0;
    const timer = setInterval(() => {
      value = Math.min(target, value + Math.max(0.04, target / 6));
      player.setVolume(value);
      if (value >= target) clearInterval(timer);
    }, 40);
  } catch (error) {
    player.setVolume(currentVolume);
    setDeviceInfo(error.message || 'No se pudo repetir la canción.');
  }
  setTimeout(() => { repeatRestarting = false; }, 600);
}

function updatePlaybackButtons() {
  const shuffleButton = document.getElementById('shuffle-btn');
  shuffleButton.textContent = '\u21C4';
  shuffleButton.classList.toggle('active', shuffleState);
  shuffleButton.setAttribute('aria-label', 'Aleatorio: ' + (shuffleState ? 'sí' : 'no'));

  const repeatButton = document.getElementById('repeat-btn');
  repeatButton.textContent = repeatState === 'track' ? '\u21BB\u00B9' : '\u21BB';
  repeatButton.classList.toggle('active', repeatState === 'track');
  repeatButton.setAttribute('aria-label', 'Repetir: ' + (repeatState === 'track' ? 'canción' : 'no'));

  document.getElementById('play-btn').textContent = currentPaused ? '\u25B6' : '\u275A\u275A';
}

async function playContext(contextUri, trackUri) {
  if (!deviceId) {
    document.getElementById('device-info').textContent = 'El reproductor aún no está listo.';
    return;
  }
  const body = { context_uri: contextUri };
  if (trackUri) body.offset = { uri: trackUri };
  try {
    await api('/v1/me/player/play?device_id=' + encodeURIComponent(deviceId), {
      method: 'PUT',
      body: JSON.stringify(body)
    });
  } catch (error) {
    setDeviceInfo('Red bloqueada: inicia la canción desde tu móvil eligiendo este navegador como dispositivo; luego usa los controles.');
  }
}

function setDeviceInfo(message) {
  document.getElementById('device-info').textContent = message;
}

function runPlayerAction(action) {
  if (!player || !deviceId || !playerHasState) {
    setDeviceInfo('El reproductor aún no tiene una canción cargada. Elige una canción para empezar.');
    return;
  }
  try {
    const result = action();
    if (result && typeof result.catch === 'function') {
      result.catch(error => setDeviceInfo(error.message || 'No se pudo controlar la reproducción.'));
    }
  } catch (error) {
    setDeviceInfo(error.message || 'No se pudo controlar la reproducción.');
  }
}

async function syncCurrentTrackState() {
  if (!player) return;
  try {
    const state = await player.getCurrentState();
    if (!state || !state.track_window || !state.track_window.current_track) return;
    const track = state.track_window.current_track;
    currentTrack = track;
    currentPaused = !!state.paused;
    currentPosition = state.position || 0;
    currentDuration = state.duration || 0;
    updatePlaybackButtons();
    updateMediaSession(track, state);
    renderMiniPlayer();
  } catch (error) {}
}

function runPlayerActionWithSync(action) {
  runPlayerAction(() => {
    const result = action();
    if (result && typeof result.then === 'function') {
      result.then(() => setTimeout(syncCurrentTrackState, 250));
    }
    return result;
  });
}

function setupMediaSession() {
  if (!('mediaSession' in navigator)) return;
  const handlers = {
    play: () => { if (currentPaused) runPlayerAction(() => player.togglePlay()); },
    pause: () => { if (!currentPaused) runPlayerAction(() => player.togglePlay()); },
    previoustrack: () => runPlayerActionWithSync(() => player.previousTrack()),
    nexttrack: () => runPlayerActionWithSync(() => player.nextTrack()),
    seekto: details => {
      if (typeof details.seekTime === 'number') {
        runPlayerAction(() => player.seek(details.seekTime * 1000));
      }
    },
    seekbackward: () => runPlayerAction(() => player.seek(Math.max(0, currentPosition - 10000))),
    seekforward: () => runPlayerAction(() => player.seek(Math.min(currentDuration, currentPosition + 10000)))
  };
  for (const [action, handler] of Object.entries(handlers)) {
    try {
      navigator.mediaSession.setActionHandler(action, handler);
    } catch (error) {}
  }
}

function updatePlayerArt(track) {
  const art = document.getElementById('player-art');
  const images = (track.album && track.album.images) || track.images || [];
  if (images.length) {
    art.src = images[images.length - 1].url;
    art.hidden = false;
  } else {
    art.removeAttribute('src');
    art.hidden = true;
  }
  document.getElementById('track-title').textContent = track.name || 'Sin título';
  document.getElementById('track-artist').textContent =
    (track.artists || []).map(artist => artist.name).join(', ') ||
    (track.album && track.album.name) ||
    '';
}

function updateMediaSession(track, state) {
  currentTrack = track;
  currentPaused = !!state.paused;
  currentPosition = state.position || 0;
  currentDuration = state.duration || 0;
  updatePlayerArt(track);
  if (!('mediaSession' in navigator)) return;
  if ('MediaMetadata' in window) {
    const artwork = (track.album && track.album.images) || [];
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.name,
      artist: (track.artists || []).map(artist => artist.name).join(', '),
      album: (track.album && track.album.name) || '',
      artwork: artwork.map(image => ({
        src: image.url,
        sizes: (image.width && image.height) ? image.width + 'x' + image.height : '300x300',
        type: 'image/jpeg'
      }))
    });
  }
  navigator.mediaSession.playbackState = currentPaused ? 'paused' : 'playing';
  if (currentDuration > 0) {
    try {
      navigator.mediaSession.setPositionState({
        duration: currentDuration / 1000,
        position: Math.min(currentPosition, currentDuration) / 1000,
        playbackRate: 1
      });
    } catch (error) {}
  }
  document.title = track.name + ' - Spotify';
}

async function openMiniPlayer() {
  if (!('documentPictureInPicture' in window)) {
    setDeviceInfo('Tu navegador no soporta el mini reproductor flotante.');
    return;
  }
  if (pipWindow) {
    pipWindow.focus();
    return;
  }
  try {
    pipWindow = await window.documentPictureInPicture.requestWindow({ width: 300, height: 300 });
  } catch (error) {
    setDeviceInfo('No se pudo abrir el mini reproductor.');
    return;
  }

  const doc = pipWindow.document;
  doc.title = 'Spotify';
  doc.body.innerHTML = `
    <div class="pip">
      <div class="pip-top">
        <img id="pip-art" alt="">
        <div class="pip-info">
          <strong id="pip-title">Sin reproducción</strong>
          <span id="pip-artist"></span>
          <input id="pip-progress" type="range" min="0" max="1" value="0" step="1" aria-label="Progreso">
          <div class="pip-times"><span id="pip-current">0:00</span><span id="pip-duration">0:00</span></div>
          <div class="pip-controls">
            <button id="pip-shuffle" aria-label="Aleatorio">&#8644;</button>
            <button id="pip-prev" aria-label="Anterior">&#9198;</button>
            <button id="pip-play" aria-label="Reproducir o pausar">&#9654;</button>
            <button id="pip-next" aria-label="Siguiente">&#9197;</button>
            <button id="pip-repeat" aria-label="Repetir canción">&#8635;</button>
          </div>
        </div>
      </div>
      <div class="pip-volume-row">
        <span aria-hidden="true">&#9835;</span>
        <input id="pip-volume" type="range" min="0" max="100" value="80" aria-label="Volumen">
      </div>
    </div>`;

  const style = doc.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; }
    html, body { margin: 0; height: 100%; }
    body {
      background:
        radial-gradient(circle at 12% 8%, rgba(30, 215, 96, 0.2), transparent 42%),
        radial-gradient(circle at 88% 92%, rgba(80, 120, 255, 0.18), transparent 46%),
        #0b0b0b;
      color: #ffffff;
      font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
      display: flex;
      align-items: stretch;
      justify-content: center;
      overflow: hidden;
      padding: clamp(6px, 2vw, 10px);
    }
    .pip {
      display: flex;
      flex-direction: column;
      gap: clamp(8px, 3vw, 14px);
      width: 100%;
      height: 100%;
      min-height: 0;
      padding: clamp(10px, 3vw, 16px);
      border: 1px solid rgba(255, 255, 255, 0.1);
      border-radius: clamp(14px, 5vw, 24px);
      background: linear-gradient(145deg, rgba(255, 255, 255, 0.08), rgba(255, 255, 255, 0.025));
      box-shadow: 0 18px 50px rgba(0, 0, 0, 0.55);
      overflow: hidden;
    }
    .pip-top {
      display: flex;
      gap: clamp(8px, 3vw, 14px);
      align-items: center;
      flex: 1;
      min-height: 0;
    }
    #pip-art {
      width: min(40vw, 42vh, 132px);
      height: min(40vw, 42vh, 132px);
      border-radius: clamp(8px, 2.6vw, 14px);
      object-fit: cover;
      background: #242424;
      flex-shrink: 0;
      box-shadow: 0 12px 28px rgba(0, 0, 0, 0.5);
    }
    .pip-info {
      min-width: 0;
      flex: 1;
      display: flex;
      flex-direction: column;
      justify-content: center;
      gap: clamp(2px, 1vh, 6px);
    }
    #pip-title {
      font-size: clamp(12px, 4.3vw, 17px);
      font-weight: 700;
      letter-spacing: -0.2px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    #pip-artist {
      color: #b8b8b8;
      font-size: clamp(9px, 3.2vw, 12px);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    #pip-progress, #pip-volume {
      -webkit-appearance: none;
      appearance: none;
      width: 100%;
      height: clamp(4px, 1.4vh, 6px);
      margin: clamp(4px, 1.4vh, 8px) 0 0;
      border-radius: 99px;
      background: linear-gradient(to right, #1ed760 var(--progress, 0%), #3d3d3d var(--progress, 0%));
      cursor: pointer;
    }
    #pip-progress::-webkit-slider-thumb, #pip-volume::-webkit-slider-thumb {
      -webkit-appearance: none;
      width: clamp(10px, 3vw, 14px);
      height: clamp(10px, 3vw, 14px);
      border-radius: 50%;
      background: #ffffff;
      border: 2px solid #1ed760;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.5);
    }
    #pip-progress::-moz-range-thumb, #pip-volume::-moz-range-thumb {
      width: clamp(10px, 3vw, 14px);
      height: clamp(10px, 3vw, 14px);
      border-radius: 50%;
      background: #ffffff;
      border: 2px solid #1ed760;
    }
    .pip-times {
      display: flex;
      justify-content: space-between;
      color: #8f8f8f;
      font-size: clamp(8px, 2.6vw, 10px);
      font-variant-numeric: tabular-nums;
    }
    .pip-controls {
      display: grid;
      grid-template-columns: repeat(5, minmax(0, 1fr));
      gap: clamp(4px, 1.8vw, 9px);
      margin-top: clamp(3px, 1.2vh, 7px);
    }
    .pip-controls button {
      min-width: 0;
      height: clamp(26px, 8vh, 38px);
      border: 0;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.08);
      color: #ffffff;
      font-size: clamp(12px, 4vw, 18px);
      line-height: 1;
      display: grid;
      place-items: center;
      cursor: pointer;
      transition: background 0.18s ease, transform 0.18s ease, color 0.18s ease;
    }
    .pip-controls button:hover {
      background: rgba(255, 255, 255, 0.18);
      transform: translateY(-1px);
    }
    .pip-controls button.active {
      background: #1ed760;
      color: #000000;
      box-shadow: 0 0 14px rgba(30, 215, 96, 0.35);
    }
    #pip-play {
      background: #1ed760;
      color: #000000;
      font-weight: 700;
      box-shadow: 0 0 18px rgba(30, 215, 96, 0.4);
    }
    .pip-volume-row {
      display: flex;
      align-items: center;
      gap: clamp(6px, 2vw, 10px);
      padding-top: clamp(6px, 2vh, 10px);
      border-top: 1px solid rgba(255, 255, 255, 0.08);
      color: #1ed760;
      font-size: clamp(13px, 4vw, 17px);
    }
    @media (max-width: 230px), (max-height: 180px) {
      #pip-artist, .pip-times { display: none; }
      #pip-title { font-size: clamp(10px, 3.6vw, 13px); }
      #pip-art { width: min(34vw, 38vh, 96px); height: min(34vw, 38vh, 96px); }
      .pip-controls button { height: clamp(24px, 9vh, 30px); }
    }`;
  doc.head.appendChild(style);

  pipNodes = {
    art: doc.getElementById('pip-art'),
    title: doc.getElementById('pip-title'),
    artist: doc.getElementById('pip-artist'),
    progress: doc.getElementById('pip-progress'),
    current: doc.getElementById('pip-current'),
    duration: doc.getElementById('pip-duration'),
    play: doc.getElementById('pip-play'),
    shuffle: doc.getElementById('pip-shuffle'),
    repeat: doc.getElementById('pip-repeat'),
    volume: doc.getElementById('pip-volume')
  };

  pipNodes.progress.addEventListener('input', event => {
    pipSeeking = true;
    const value = Number(event.target.value);
    const max = Number(event.target.max) || 1;
    pipNodes.progress.style.setProperty('--progress', (value / max) * 100 + '%');
    pipNodes.current.textContent = formatTime(value);
  });
  pipNodes.progress.addEventListener('change', event => {
    const value = Number(event.target.value);
    runPlayerAction(() => player.seek(value));
    pipSeeking = false;
  });
  pipNodes.volume.addEventListener('input', event => {
    currentVolume = Number(event.target.value) / 100;
    if (player) player.setVolume(currentVolume);
    syncVolumeControls();
  });

  doc.getElementById('pip-shuffle').addEventListener('click', async () => {
    await toggleShuffle();
    renderMiniPlayer();
  });
  doc.getElementById('pip-prev').addEventListener('click', () => runPlayerActionWithSync(() => player.previousTrack()));
  doc.getElementById('pip-play').addEventListener('click', () => runPlayerAction(() => player.togglePlay()));
  doc.getElementById('pip-next').addEventListener('click', () => runPlayerActionWithSync(() => player.nextTrack()));
  doc.getElementById('pip-repeat').addEventListener('click', async () => {
    await cycleRepeat();
    renderMiniPlayer();
  });

  pipWindow.addEventListener('pagehide', () => {
    pipWindow = null;
    pipNodes = null;
    pipSeeking = false;
  });

  syncVolumeControls();
  renderMiniPlayer();
}

function renderMiniPlayer() {
  if (!pipNodes) return;
  const track = currentTrack;
  pipNodes.title.textContent = track ? track.name : 'Sin reproducción';
  pipNodes.artist.textContent = track ? (track.artists || []).map(artist => artist.name).join(', ') : '';
  const images = (track && track.album && track.album.images) || [];
  if (images.length) {
    pipNodes.art.src = images[images.length - 1].url;
    pipNodes.art.style.display = 'block';
  } else {
    pipNodes.art.removeAttribute('src');
    pipNodes.art.style.display = 'none';
  }
  pipNodes.play.textContent = currentPaused ? '\u25B6' : '\u275A\u275A';
  pipNodes.shuffle.classList.toggle('active', shuffleState);
  pipNodes.repeat.textContent = repeatState === 'track' ? '\u21BB\u00B9' : '\u21BB';
  pipNodes.repeat.classList.toggle('active', repeatState === 'track');
  updateMiniProgress(currentPosition, currentDuration);
}

function syncVolumeControls() {
  const value = Math.round(currentVolume * 100);
  const mainVolume = document.getElementById('volume');
  if (mainVolume) mainVolume.value = value;
  if (pipNodes && pipNodes.volume) {
    pipNodes.volume.value = value;
    pipNodes.volume.style.setProperty('--progress', value + '%');
  }
}

function updateMiniProgress(position, duration) {
  if (!pipNodes) return;
  const total = duration || 0;
  pipNodes.duration.textContent = formatTime(total);
  if (pipSeeking) return;
  const current = Math.min(position || 0, total);
  const percent = total ? Math.max(0, Math.min(100, (current / total) * 100)) : 0;
  pipNodes.progress.max = Math.max(total, 1);
  pipNodes.progress.value = current;
  pipNodes.progress.style.setProperty('--progress', percent + '%');
  pipNodes.current.textContent = formatTime(current);
}

function setupPlayer() {
  player = new Spotify.Player({
    name: 'Spotify Web',
    getOAuthToken: callback => {
      getValidAccessToken().then(token => callback(token)).catch(() => callback(''));
    },
    volume: 0.8
  });

  setupMediaSession();

  player.addListener('ready', event => {
    deviceId = event.device_id;
    setDeviceInfo('Listo: reproduce en este navegador');
    api('/v1/me/player', {
      method: 'PUT',
      body: JSON.stringify({ device_ids: [deviceId], play: false })
    }).catch(error => setDeviceInfo(error.message));
  });

  player.addListener('not_ready', () => {
    playerHasState = false;
    setDeviceInfo('Reproductor desconectado');
  });

  player.addListener('player_state_changed', state => {
    if (!state || !state.track_window || !state.track_window.current_track) {
      playerHasState = false;
      return;
    }
    playerHasState = true;
    const track = state.track_window.current_track;
    updateProgress(state.position, state.duration);
    updateMediaSession(track, state);
    updatePlaybackButtons();
    renderMiniPlayer();
    handleTrackRepeat(state);
  });

  ['initialization_error', 'authentication_error', 'account_error', 'playback_error'].forEach(event => {
    player.addListener(event, error => {
      if (event === 'playback_error') return;
      playerHasState = false;
      setDeviceInfo(error.message || event);
    });
  });

  player.setVolume(0.8);
  updatePlaybackButtons();
  player.connect();
}
