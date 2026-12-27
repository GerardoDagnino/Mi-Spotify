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
let pipVolumeBefore = 0.8;
let pipLastCover = '';
let pipSaved = false;
let pipSavedTrackId = null;
let pipSavedBusy = false;
const pipTintCache = new Map();
let playerHasState = false;
let currentVolume = 0.8;
let currentPlaylist = null;
let currentPlaylistTrackIds = new Set();
let userPlaylists = [];
let currentUser = null;
let addModalTrack = null;
let artistViewToken = 0;
let homeViewToken = 0;
let lastApiDebug = null;
let directApiBlocked = false;
let currentPlaylistTracks = null; // canciones de la playlist abierta (para filtrar/buscar)
let searchDebounceTimer = null;
let searchSuggestToken = 0;
// Inactividad: si no suena música durante un rato, preguntamos "¿Sigues ahí?"
// y, si no respondes, se cierra la sesión.
let appActive = false;
let lastListenActivityAt = Date.now();
let inactivityPromptShown = false;
let inactivityDeadline = 0;
const INACTIVITY_LIMIT_MS = 30 * 60 * 1000;
const INACTIVITY_GRACE_MS = 5 * 60 * 1000;
try {
  directApiBlocked = sessionStorage.getItem('spotify_direct_blocked') === '1';
} catch (error) {}
const OWNER_EMAIL = 'gerardoangecala@gmail.com';
const OWNER_KEY = 'mi_spotify_owner';
const DEFAULT_PROXY = 'https://flat-poetry-5513.gerardoangecala.workers.dev';
const RECENT_PLAYLISTS_KEY = 'spotify_recent_playlists';
const RECENT_TRACKS_KEY = 'spotify_recent_tracks';
const NO_IMAGE_PLACEHOLDER = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%22160%22 height=%22160%22 viewBox=%220 0 160 160%22%3E%3Crect width=%22160%22 height=%22160%22 fill=%22%23121212%22/%3E%3Ccircle cx=%2280%22 cy=%2280%22 r=%2230%22 fill=%22%231ed760%22/%3E%3C/svg%3E';
const apiGetCache = new Map();
const HOME_CACHE_KEY = 'spotify_home_cache';
const HOME_RECO_CACHE_KEY = 'spotify_home_reco_cache';
const LIKED_SONGS_ID = '__liked__';
const LIKED_SONGS_NAME = 'Canciones que te gustan';
const LIKED_TRACKS_CACHE_KEY = 'spotify_liked_tracks';
const DAILY_GENRES_KEY = 'spotify_daily_genres';
const ARTIST_GENRES_CACHE_KEY = 'spotify_artist_genres';
const FALLBACK_DISCOVERY_GENRES = ['pop', 'rock', 'electronic'];
const ARTIST_ALBUMS_CACHE_PREFIX = 'spotify_artist_albums_';
const ARTIST_ALBUMS_CACHE_TTL = 12 * 60 * 60 * 1000;
const ALBUM_TRACKS_CACHE_TTL = 24 * 60 * 60 * 1000;
const API_COOLDOWN_KEY = 'spotify_api_cooldown_until';
let apiCooldownUntil = 0;
try {
  apiCooldownUntil = Number(localStorage.getItem(API_COOLDOWN_KEY)) || 0;
} catch (error) {}

function isOwnerBrowser() {
  if (localStorage.getItem(OWNER_KEY) === OWNER_EMAIL) return true;
  if (currentUser && currentUser.email && currentUser.email.toLowerCase() === OWNER_EMAIL) {
    try { localStorage.setItem(OWNER_KEY, OWNER_EMAIL); } catch (error) {}
    return true;
  }
  return false;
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

function recordRecentPlaylist(playlist) {
  if (!playlist || !playlist.id) return;
  const entry = {
    id: playlist.id,
    name: playlist.name || 'Playlist',
    uri: playlist.uri || 'spotify:playlist:' + playlist.id,
    images: playlist.images || [],
    tracks: playlist.tracks || null,
    owner: playlist.owner || null
  };
  const list = cacheGet(RECENT_PLAYLISTS_KEY, []);
  cacheSet(RECENT_PLAYLISTS_KEY, [entry, ...list.filter(item => item.id !== entry.id)].slice(0, 10));
}

function getRecentPlaylists() {
  const history = cacheGet(RECENT_PLAYLISTS_KEY, []);
  const merged = [];
  const seen = new Set();
  history.forEach(entry => {
    if (!entry || !entry.id || seen.has(entry.id)) return;
    const fresh = userPlaylists.find(item => item.id === entry.id) || entry;
    merged.push(fresh);
    seen.add(entry.id);
  });
  userPlaylists.forEach(item => {
    if (merged.length >= 8 || seen.has(item.id)) return;
    merged.push(item);
    seen.add(item.id);
  });
  return merged.slice(0, 8);
}

function recordRecentTrack(track) {
  if (!track || !track.uri || !track.uri.startsWith('spotify:track:')) return;
  const entry = {
    uri: track.uri,
    name: track.name || 'Sin título',
    artists: (track.artists || []).map(artist => ({ id: artist.id || '', name: artist.name || '' })),
    album: {
      id: (track.album && track.album.id) || '',
      name: (track.album && track.album.name) || '',
      images: (track.album && track.album.images) || []
    },
    duration_ms: track.duration_ms || 0,
    playedAt: Date.now()
  };
  const list = cacheGet(RECENT_TRACKS_KEY, []);
  cacheSet(RECENT_TRACKS_KEY, [entry, ...list.filter(item => item.uri !== entry.uri)].slice(0, 12));
}

function getRecentTracks() {
  return cacheGet(RECENT_TRACKS_KEY, []).filter(track => track && track.uri);
}

function showOfflineNotice(container, message) {
  const notice = document.createElement('div');
  notice.className = 'offline-notice';
  notice.textContent = 'Modo sin conexión con la API: ' + message + '. Mostrando datos guardados en este navegador.';
  container.prepend(notice);
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function fetchWithTimeout(url, init = {}, timeout = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  return fetch(url, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer));
}

function settleWithin(promise, ms, fallback) {
  let timer = null;
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([
    Promise.resolve(promise).catch(() => fallback),
    timeout
  ]).finally(() => clearTimeout(timer));
}

function retryDelay(attempt) {
  return Math.min(800 * Math.pow(2, attempt), 8000) + Math.floor(Math.random() * 500);
}

function retryAfterMs(response) {
  if (!response) return 0;
  const value = response.headers.get('retry-after');
  if (!value) return 0;
  const seconds = Number(value);
  if (!Number.isFinite(seconds)) return 0;
  return Math.min(Math.max(seconds * 1000, 0), 30000);
}

function isTransientStatus(status) {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function isQuotaError(error) {
  return !!(error && (error.reason === 'QUOTA_EXCEEDED' || /quota/i.test(String(error.message || ''))));
}

function isRateLimitError(error) {
  return !!(error && (error.status === 429 || isQuotaError(error) || /429|too many requests|rate limit/i.test(String(error.message || ''))));
}

function isApiQuotaBlocked() {
  if (!apiCooldownUntil) return false;
  if (apiCooldownUntil > Date.now()) return true;
  apiCooldownUntil = 0;
  try { localStorage.removeItem(API_COOLDOWN_KEY); } catch (error) {}
  return false;
}

async function noteApiRateLimit(response) {
  let reason = '';
  if (response) {
    try {
      const data = await response.clone().json();
      reason = data && data.error && data.error.reason ? String(data.error.reason) : '';
    } catch (error) {}
  }
  const seconds = response ? Number(response.headers.get('retry-after')) : 0;
  let waitMs = Number.isFinite(seconds) && seconds > 0
    ? seconds * 1000
    : (reason === 'QUOTA_EXCEEDED' ? 15 * 60 * 1000 : 30 * 1000);
  waitMs = Math.min(Math.max(waitMs, 15 * 1000), 12 * 60 * 60 * 1000);
  apiCooldownUntil = Math.max(apiCooldownUntil, Date.now() + waitMs);
  try { localStorage.setItem(API_COOLDOWN_KEY, String(apiCooldownUntil)); } catch (error) {}
}

function apiQuotaError() {
  const error = new Error('Spotify limitó temporalmente la API. Se usarán los respaldos públicos.');
  error.status = 429;
  error.reason = 'QUOTA_EXCEEDED';
  return error;
}

function setDirectApiBlocked(blocked) {
  directApiBlocked = blocked;
  try {
    if (blocked) sessionStorage.setItem('spotify_direct_blocked', '1');
    else sessionStorage.removeItem('spotify_direct_blocked');
  } catch (error) {}
}

function showToast(message, isError = false) {
  const toast = document.getElementById('toast');
  if (!toast) return;
  toast.textContent = message;
  toast.classList.toggle('error', isError);
  toast.hidden = false;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => {
    toast.hidden = true;
  }, 3600);
}

function showRetryNotice(container, message, onRetry) {
  const notice = document.createElement('div');
  notice.className = 'offline-notice';
  const text = document.createElement('span');
  text.textContent = message;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'retry-btn';
  button.textContent = 'Reintentar';
  button.addEventListener('click', onRetry);
  notice.append(text, button);
  container.prepend(notice);
}

function mergeTrackRows(primary, secondary) {
  const rows = new Map();
  [...primary, ...secondary].forEach(row => {
    const track = asTrack(row.item) || asTrack(row.track);
    const key = track && (track.uri || track.id);
    if (key && !rows.has(key)) rows.set(key, row);
  });
  return Array.from(rows.values());
}

function mergePlaylistItems(primary, secondary) {
  const rows = new Map();
  [...primary, ...secondary].forEach(playlist => {
    if (playlist && playlist.id && !rows.has(playlist.id)) rows.set(playlist.id, playlist);
  });
  return Array.from(rows.values());
}

function trackUriOf(track) {
  return track && typeof track.uri === 'string' ? track.uri : '';
}

function updateTrackMembershipIndicators() {
  document.querySelectorAll('[data-track-uri]').forEach(row => {
    const inPlaylist = currentPlaylistTrackIds.has(row.dataset.trackUri);
    const badge = row.querySelector('.track-membership');
    if (badge) badge.hidden = !inPlaylist;
    const removeButton = row.querySelector('.track-remove-btn');
    if (removeButton) removeButton.hidden = !inPlaylist;
  });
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

function clearAppDataAndReload() {
  try { sessionStorage.clear(); } catch (error) {}
  try { localStorage.clear(); } catch (error) {}
  try { apiGetCache.clear(); } catch (error) {}
  location.replace(location.pathname + '?reset=' + Date.now());
}

function showResetModal() {
  const ok = window.confirm('Esto borrará los datos guardados de esta página (sesión, caché y ajustes) y la reiniciará. ¿Continuar?');
  if (ok) clearAppDataAndReload();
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

// --- Inactividad: "¿Sigues ahí?" tras media hora sin escuchar música ---
function markListeningActivity() {
  lastListenActivityAt = Date.now();
  // Si vuelve a sonar música mientras se muestra el aviso, lo damos por bueno.
  if (inactivityPromptShown) confirmStillThere();
}

function evaluateInactivity() {
  if (!appActive) return;
  const now = Date.now();
  if (inactivityPromptShown) {
    if (now >= inactivityDeadline) autoLogoutForInactivity();
    return;
  }
  if (now - lastListenActivityAt >= INACTIVITY_LIMIT_MS) showStillTherePrompt();
}

function showStillTherePrompt() {
  inactivityPromptShown = true;
  inactivityDeadline = Date.now() + INACTIVITY_GRACE_MS;
  const modal = document.getElementById('still-there-modal');
  if (!modal) return;
  modal.hidden = false;
  const button = document.getElementById('still-there-yes');
  if (button) button.focus();
}

function confirmStillThere() {
  inactivityPromptShown = false;
  inactivityDeadline = 0;
  const modal = document.getElementById('still-there-modal');
  if (modal) modal.hidden = true;
  lastListenActivityAt = Date.now();
}

function autoLogoutForInactivity() {
  inactivityPromptShown = false;
  inactivityDeadline = 0;
  const modal = document.getElementById('still-there-modal');
  if (modal) modal.hidden = true;
  logout();
  location.replace(location.pathname);
}

function closeAddModal() {
  const modal = document.getElementById('add-modal');
  if (modal) modal.hidden = true;
  addModalTrack = null;
}

function closeCreateModal() {
  const modal = document.getElementById('create-modal');
  if (modal) modal.hidden = true;
}

function openCreateModal() {
  const modal = document.getElementById('create-modal');
  if (!modal) return;
  const nameInput = document.getElementById('create-playlist-name');
  const descInput = document.getElementById('create-playlist-desc');
  const publicInput = document.getElementById('create-playlist-public');
  const error = document.getElementById('create-error');
  if (nameInput) nameInput.value = '';
  if (descInput) descInput.value = '';
  if (publicInput) publicInput.checked = false;
  if (error) error.textContent = '';
  modal.hidden = false;
  if (nameInput) nameInput.focus();
}

async function createPlaylist() {
  const nameInput = document.getElementById('create-playlist-name');
  const descInput = document.getElementById('create-playlist-desc');
  const publicInput = document.getElementById('create-playlist-public');
  const error = document.getElementById('create-error');
  const button = document.getElementById('create-confirm');
  const name = nameInput ? nameInput.value.trim() : '';
  if (!name) {
    if (error) error.textContent = 'Escribe un nombre para la playlist.';
    if (nameInput) nameInput.focus();
    return;
  }

  if (error) error.textContent = '';
  if (button) button.disabled = true;
  try {
    const payload = {
      name: name,
      description: descInput ? descInput.value.trim() : '',
      public: !!(publicInput && publicInput.checked)
    };
    let created = null;
    let lastError = null;
    try {
      created = await api('/v1/me/playlists', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
    } catch (err) {
      lastError = err;
    }

    if (!created) {
      let user = currentUser;
      if (!user || !user.id) {
        try {
          user = await api('/v1/me');
          currentUser = user;
        } catch (e) {
          user = null;
        }
      }
      if (user && user.id) {
        try {
          created = await api('/v1/users/' + encodeURIComponent(user.id) + '/playlists', {
            method: 'POST',
            body: JSON.stringify(payload)
          });
          lastError = null;
        } catch (err) {
          lastError = err;
        }
      }
    }

    if (!created) throw lastError || new Error('No se pudo crear la playlist.');

    closeCreateModal();
    showToast('Playlist "' + name + '" creada.');
    try {
      await loadPlaylists();
      const selected = userPlaylists.find(item => item && item.id === (created && created.id));
      if (selected) {
        await loadTracks(selected);
      }
    } catch (refreshError) {
      console.warn('Playlist creada, pero no se pudo refrescar la lista:', refreshError);
    }
  } catch (createError) {
    const message = String(createError && createError.message || 'No se pudo crear la playlist.');
    if (/403|forbidden|scope|insufficient|permiso/i.test(message)) {
      if (error) error.textContent = 'Spotify rechazó la creación (permiso/sesión). Cierra sesión y vuelve a entrar para renovar permisos, luego intenta de nuevo.';
    } else {
      if (error) error.textContent = message;
    }
  } finally {
    if (button) button.disabled = false;
  }
}

function openAddModal(track) {
  if (!trackUriOf(track).startsWith('spotify:track:')) return;
  addModalTrack = track;
  const modal = document.getElementById('add-modal');
  const list = document.getElementById('add-playlist-list');
  const error = document.getElementById('add-error');
  if (!modal || !list) return;
  document.getElementById('add-track-name').textContent = track.name || 'Canción';
  if (error) error.textContent = '';
  list.innerHTML = '';

  const playlists = [...userPlaylists]
    .filter(playlist => playlist && playlist.id)
    .sort((a, b) => {
      if (currentPlaylist && a.id === currentPlaylist.id) return -1;
      if (currentPlaylist && b.id === currentPlaylist.id) return 1;
      return String(a.name || '').localeCompare(String(b.name || ''));
    });

  if (!playlists.length) {
    const empty = document.createElement('p');
    empty.className = 'add-empty';
    empty.textContent = 'No hay playlists disponibles para añadir.';
    list.appendChild(empty);
  }

  playlists.forEach(playlist => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'add-playlist-option';
    button.textContent = playlist.name || playlist.id;
    if (currentPlaylist && currentPlaylist.id === playlist.id) {
      const hint = document.createElement('span');
      hint.textContent = 'Actual';
      button.appendChild(hint);
    }
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        await addTrackToPlaylist(playlist, track);
        closeAddModal();
        showToast('Añadida a ' + (playlist.name || 'la playlist'));
      } catch (addError) {
        button.disabled = false;
        if (error) error.textContent = addError.message;
      }
    });
    list.appendChild(button);
  });

  modal.hidden = false;
  const first = list.querySelector('button');
  if (first) first.focus();
}

async function addTrackToPlaylist(playlist, track) {
  const uri = trackUriOf(track);
  if (!uri.startsWith('spotify:track:')) throw new Error('Ese resultado no es una canción.');
  try {
    await api('/v1/playlists/' + encodeURIComponent(playlist.id) + '/items', {
      method: 'POST',
      body: JSON.stringify({ uris: [uri] })
    });
  } catch (error) {
    if (/403|forbidden|scope|permiso/i.test(error.message || '')) {
      throw new Error('Tu sesión no tiene permiso para modificar playlists. Cierra sesión y vuelve a entrar para aceptar el permiso.');
    }
    throw error;
  }
  if (currentPlaylist && currentPlaylist.id === playlist.id) {
    currentPlaylistTrackIds.add(uri);
    updateTrackMembershipIndicators();
  }
}

async function removeTrackFromPlaylist(playlist, track) {
  if (!playlist || !playlist.id) {
    showToast('Elige una playlist primero.', true);
    return;
  }
  const uri = trackUriOf(track);
  if (!uri.startsWith('spotify:track:')) return;
  const endpoint = '/v1/playlists/' + encodeURIComponent(playlist.id) + '/items';
  try {
    await api(endpoint, {
      method: 'DELETE',
      body: JSON.stringify({ items: [{ uri: uri }] })
    });
  } catch (error) {
    if (/403|forbidden|scope|permiso/i.test(error.message || '')) {
      showToast('Tu sesión no tiene permiso para modificar playlists. Cierra sesión y vuelve a entrar.', true);
      return;
    }
    try {
      await api(endpoint, {
        method: 'DELETE',
        body: JSON.stringify({ tracks: [{ uri: uri }] })
      });
    } catch (fallbackError) {
      showToast('No se pudo quitar: ' + (fallbackError.message || 'error de red.'), true);
      return;
    }
  }

  currentPlaylistTrackIds.delete(uri);
  if (Array.isArray(currentPlaylistTracks)) {
    currentPlaylistTracks = currentPlaylistTracks.filter(item => trackUriOf(item) !== uri);
  }
  const cacheKey = 'spotify_tracks_' + playlist.id;
  const cached = cacheGet(cacheKey, []);
  if (cached.length) {
    cacheSet(cacheKey, cached.filter(row => trackUriOf(asTrack(row.item) || asTrack(row.track)) !== uri));
  }
  updateTrackMembershipIndicators();

  if (currentContext === playlist.uri) {
    const container = document.getElementById('tracks');
    Array.from(container.querySelectorAll('[data-track-uri]')).forEach(row => {
      if (row.dataset.trackUri === uri) row.remove();
    });
    if (!container.querySelector('.track')) {
      container.textContent = 'No hay canciones disponibles para esta playlist.';
    }
  }
  showToast('Quitada de ' + (playlist.name || 'la playlist'));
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

    await runDiagnostic(results, 'Última petición · API', async () => {
      if (!lastApiDebug) return { kind: 'info', detail: 'Todavía no se hizo una petición de la app.' };
      const parts = [
        lastApiDebug.path,
        'intentos ' + lastApiDebug.attempts,
        'directo: ' + (lastApiDebug.direct || 'sin dato'),
        'Worker: ' + (lastApiDebug.worker || 'sin dato'),
        'resultado: ' + (lastApiDebug.status || lastApiDebug.error || 'sin dato'),
        lastApiDebug.ms + ' ms'
      ];
      return parts.join(' · ');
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
  document.getElementById('still-there-yes').addEventListener('click', confirmStillThere);
  document.getElementById('logout-cancel').addEventListener('click', closeLogoutModal);
  document.getElementById('logout-modal').addEventListener('click', event => {
    if (event.target.id === 'logout-modal') closeLogoutModal();
  });
  document.getElementById('add-cancel').addEventListener('click', closeAddModal);
  document.getElementById('add-modal').addEventListener('click', event => {
    if (event.target.id === 'add-modal') closeAddModal();
  });
  document.getElementById('create-playlist-btn').addEventListener('click', openCreateModal);
  document.getElementById('create-cancel').addEventListener('click', closeCreateModal);
  document.getElementById('create-confirm').addEventListener('click', createPlaylist);
  document.getElementById('create-modal').addEventListener('click', event => {
    if (event.target.id === 'create-modal') closeCreateModal();
  });
  document.getElementById('create-playlist-name').addEventListener('keydown', event => {
    if (event.key === 'Enter') createPlaylist();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const logoutModal = document.getElementById('logout-modal');
    const addModal = document.getElementById('add-modal');
    const createModal = document.getElementById('create-modal');
    if (!logoutModal.hidden) closeLogoutModal();
    else if (!addModal.hidden) closeAddModal();
    else if (!createModal.hidden) closeCreateModal();
  });
  document.getElementById('login-btn').addEventListener('click', login);
  document.getElementById('play-btn').addEventListener('click', () => {
    activatePlayerAudio();
    runPlayerAction(() => player.togglePlay());
  });
  document.getElementById('prev-btn').addEventListener('click', () => {
    runPlayerActionWithSync(() => player.previousTrack());
  });
  document.getElementById('next-btn').addEventListener('click', () => {
    goNext();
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
  document.getElementById('home-btn').addEventListener('click', loadHome);
  const likedSongsButton = document.getElementById('liked-songs-btn');
  if (likedSongsButton) likedSongsButton.addEventListener('click', loadLikedSongs);
  document.getElementById('search-btn').addEventListener('click', searchTracks);
  const searchInput = document.getElementById('search-input');
  searchInput.addEventListener('input', handleSearchInput);
  searchInput.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      hideSearchSuggestions();
      searchTracks();
    } else if (event.key === 'Escape') {
      hideSearchSuggestions();
    }
  });
  searchInput.addEventListener('blur', () => {
    setTimeout(hideSearchSuggestions, 200);
  });
  document.getElementById('volume').addEventListener('input', event => {
    currentVolume = Number(event.target.value) / 100;
    setPlayerVolume(currentVolume);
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
  setInterval(evaluateInactivity, 1000);
  const diagPanel = document.getElementById('diag-panel');
  if (diagPanel && !diagPanel.hidden) runDiagnostics();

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
  appActive = true;
  lastListenActivityAt = Date.now();

  const userArea = document.getElementById('user-area');
  userArea.innerHTML = '';
  try {
    const me = await api('/v1/me');
    currentUser = me;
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
  const resetButton = document.createElement('button');
  resetButton.type = 'button';
  resetButton.className = 'small ghost';
  resetButton.textContent = 'Reiniciar';
  resetButton.title = 'Borra datos guardados de esta página y la reinicia';
  resetButton.addEventListener('click', showResetModal);
  userArea.appendChild(resetButton);
  const logoutButton = document.createElement('button');
  logoutButton.textContent = 'Salir';
  logoutButton.addEventListener('click', showLogoutModal);
  userArea.appendChild(logoutButton);
  await loadPlaylists();
  loadHome();
}

function decodeProxyEnvelope(wrapper) {
  const binary = atob(wrapper.body || '');
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  const headers = { 'Content-Type': wrapper.type || 'application/json' };
  if (wrapper.retryAfter) headers['Retry-After'] = String(wrapper.retryAfter);
  const status = Number(wrapper.status) || 200;
  const nullBody = status === 204 || status === 205 || status === 304;
  return new Response(nullBody ? null : bytes, {
    status,
    headers
  });
}

async function fetchViaWorkerSimple(proxy, target, token, options = {}) {
  const response = await fetchWithTimeout(proxy + '/proxy', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify({
      url: target,
      method: (options.method || 'GET').toUpperCase(),
      t: encodeToken(token),
      body: options.body == null ? null : options.body,
      encode: true
    })
  }, 15000);

  if (response.headers.get('x-proxy-encoded') === '1') {
    return decodeProxyEnvelope(await response.json());
  }

  const copy = response.clone();
  try {
    const wrapper = await copy.json();
    if (wrapper && Number.isInteger(wrapper.status) && typeof wrapper.body === 'string' && wrapper.type) {
      return decodeProxyEnvelope(wrapper);
    }
  } catch (error) {}
  return response;
}

function isJsonResponse(response) {
  if (!response || response.status === 204) return true;
  return (response.headers.get('content-type') || '').toLowerCase().includes('application/json');
}

async function parseApiResponse(response, path) {
  if (response.status === 204) return null;
  const text = await response.text();
  let parsed = null;
  let parsedOk = false;
  if (text) {
    try {
      parsed = JSON.parse(text);
      parsedOk = true;
    } catch (error) {}
  }
  if (!response.ok) {
    let detail = response.status + ' ' + response.statusText;
    let reason = '';
    if (parsedOk && parsed && parsed.error && parsed.error.message) detail = parsed.error.message;
    if (parsedOk && parsed && parsed.error && parsed.error.reason) reason = String(parsed.error.reason);
    const apiError = new Error(detail + ' (' + path + ')');
    apiError.status = response.status;
    apiError.reason = reason;
    apiError.retryAfterMs = retryAfterMs(response);
    if (reason === 'QUOTA_EXCEEDED') {
      apiError.message = 'Spotify agotó temporalmente la cuota de la API (' + detail + ') (' + path + ')';
    }
    throw apiError;
  }
  if (!text) return null;
  if (parsedOk) return parsed;
  if (!isJsonResponse(response)) {
    throw new Error('La red devolvió una página de bloqueo en lugar de datos de Spotify (HTTP ' + response.status + ').');
  }
  return text;
}

async function api(path, options = {}) {
  const token = await getValidAccessToken();
  if (!token) throw new Error('Sesión caducada: vuelve a entrar con Spotify.');
  const url = path === '/v1' || path.startsWith('/v1/')
    ? 'https://api.spotify.com' + path
    : 'https://api.spotify.com/v1' + path;

  const directInit = {
    ...options,
    headers: {
      'Authorization': 'Bearer ' + token,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    }
  };
  const proxy = getProxyUrl();
  const started = Date.now();
  const debug = {
    path: path,
    attempts: 0,
    direct: directApiBlocked ? 'omitido' : '',
    worker: '',
    status: '',
    error: '',
    ms: 0
  };

  // Ojo: esta comprobación de caché va después de declarar "started"/"debug";
  // antes provocaba un error de inicialización en la segunda búsqueda idéntica.
  // Solo cacheamos peticiones GET: los PUT/POST (aunque no lleven cuerpo, como
  // shuffle o repeat) deben llegar siempre a Spotify y no leerse de la caché.
  const isGetRequest = !options.method || options.method.toUpperCase() === 'GET';
  if (!options.bypassCache && isGetRequest) {
    const cached = apiGetCache.get(url);
    if (cached !== undefined) {
      debug.status = 'HTTP 200 (caché)';
      debug.ms = Date.now() - started;
      lastApiDebug = debug;
      return cached;
    }
  }
  if (isApiQuotaBlocked()) {
    debug.status = 'HTTP 429 (espera)';
    debug.error = 'cuota o límite temporal activo';
    debug.ms = Date.now() - started;
    lastApiDebug = debug;
    throw apiQuotaError();
  }

  let lastResponse = null;
  let lastError = null;
  let legacyTried = false;
  const maxAttempts = options.attempts || 3;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    debug.attempts = attempt + 1;

    if (!directApiBlocked) {
      try {
        const response = await fetchWithTimeout(url, directInit, 8000);
        lastResponse = response;
        debug.direct = 'HTTP ' + response.status + (isJsonResponse(response) ? '' : ' no JSON');
        if (response.ok && (isJsonResponse(response) || response.status === 204)) {
          const result = parseApiResponse(response, path);
          if (!options.bypassCache && isGetRequest) {
            apiGetCache.set(url, result);
          }
          debug.status = 'HTTP ' + response.status;
          debug.ms = Date.now() - started;
          lastApiDebug = debug;
          return result;
        }
        if (response.status === 429 && isJsonResponse(response)) {
          await noteApiRateLimit(response);
          break;
        }
        if (!isJsonResponse(response)) setDirectApiBlocked(true);
      } catch (error) {
        lastError = error;
        debug.direct = diagError(error);
        setDirectApiBlocked(true);
      }
    }

    if (proxy) {
      try {
        const response = await fetchViaWorkerSimple(proxy, url, token, options);
        lastResponse = response;
        debug.worker = 'HTTP ' + response.status;
        if (response.ok || response.status === 204) {
          const result = parseApiResponse(response, path);
          if (!options.bypassCache && isGetRequest) {
            apiGetCache.set(url, result);
          }
          debug.status = 'HTTP ' + response.status;
          debug.ms = Date.now() - started;
          lastApiDebug = debug;
          return result;
        }
        if (!isTransientStatus(response.status)) {
          debug.status = 'HTTP ' + response.status;
          debug.ms = Date.now() - started;
          lastApiDebug = debug;
          return parseApiResponse(response, path);
        }
        if (response.status === 429) {
          await noteApiRateLimit(response);
          break;
        }
      } catch (error) {
        lastError = error;
        debug.worker = diagError(error);
      }

      if (!legacyTried && lastResponse && (lastResponse.status === 404 || lastResponse.status === 405)) {
        legacyTried = true;
        try {
          const legacy = await fetchWithTimeout(proxy + '?url=' + encodeURIComponent(url), directInit, 12000);
          if (legacy.ok || isJsonResponse(legacy)) {
            const result = parseApiResponse(legacy, path);
            if (!options.bypassCache && isGetRequest) {
              apiGetCache.set(url, result);
            }
            debug.worker = 'legado HTTP ' + legacy.status;
            debug.ms = Date.now() - started;
            lastApiDebug = debug;
            return result;
          }
        } catch (error) {
          lastError = error;
        }
      }
    }

    if (attempt < maxAttempts - 1) {
      await sleep(retryAfterMs(lastResponse) || retryDelay(attempt));
    }
  }

  debug.ms = Date.now() - started;
  if (lastResponse) {
    debug.status = 'HTTP ' + lastResponse.status;
    debug.error = lastError ? diagError(lastError) : '';
    lastApiDebug = debug;
    return parseApiResponse(lastResponse, path);
  }
  debug.error = lastError ? diagError(lastError) : 'sin respuesta';
  lastApiDebug = debug;
  throw new Error('No se pudo conectar con api.spotify.com (' + debug.error + ').');
}

function setHomeActive(active) {
  const button = document.getElementById('home-btn');
  if (button) button.classList.toggle('active', !!active);
}

function activatePlaylistCard(id) {
  document.querySelectorAll('.playlist-card.active').forEach(card => card.classList.remove('active'));
  if (!id) return;
  const key = String(id);
  const card = Array.from(document.querySelectorAll('.playlist-card')).find(item => item.dataset.playlistId === key);
  if (card) card.classList.add('active');
}

async function deletePlaylistFromLibrary(item, card) {
  const name = (item && item.name) ? item.name : 'esta playlist';
  const ok = confirm('¿Estas seguro de que quieres eliminar la playlist "' + name + '"?');
  if (!ok) return;
  try {
    const playlistUri = 'spotify:playlist:' + item.id;
    try {
      await api('/v1/me/library?uris=' + encodeURIComponent(playlistUri), { method: 'DELETE' });
    } catch (error) {
      const msg = String((error && error.message) || '');
      if (/403|404|405|not found|method/i.test(msg)) {
        await api('/v1/playlists/' + encodeURIComponent(item.id) + '/followers', { method: 'DELETE' });
      } else {
        throw error;
      }
    }
    userPlaylists = (userPlaylists || []).filter(p => p.id !== item.id);
    cacheSet('spotify_playlists', userPlaylists);
    if (card && card.parentNode) card.parentNode.removeChild(card);
    if (currentPlaylist && currentPlaylist.id === item.id) {
      currentPlaylist = null;
      currentPlaylistTrackIds.clear();
      currentPlaylistTracks = null;
      await loadHome();
    }
    showToast('Playlist eliminada de tu biblioteca.');
  } catch (error) {
    console.error('No se pudo eliminar la playlist:', error);
    const msg = (error && error.message) ? error.message : 'Error desconocido';
    if (/403|forbidden|scope|permiso/i.test(msg)) {
      alert('No se pudo eliminar la playlist por permisos de Spotify. Cierra sesión y vuelve a entrar para actualizar permisos, y luego intenta de nuevo.');
    } else {
      alert('No se pudo eliminar la playlist. ' + msg);
    }
  }
}

async function renamePlaylistFromLibrary(item, card, nameEl, fallbackEl) {
  if (!item || !item.id) return;
  const oldName = item.name || 'Playlist';
  const newName = (prompt('Nuevo nombre de la playlist:', oldName) || '').trim();
  if (!newName || newName === oldName) return;
  try {
    await api('/v1/playlists/' + encodeURIComponent(item.id), {
      method: 'PUT',
      body: JSON.stringify({ name: newName })
    });
    item.name = newName;
    userPlaylists = (userPlaylists || []).map(p => p.id === item.id ? { ...p, name: newName } : p);
    cacheSet('spotify_playlists', userPlaylists);
    cacheSet(RECENT_PLAYLISTS_KEY, cacheGet(RECENT_PLAYLISTS_KEY, []).map(p => p.id === item.id ? { ...p, name: newName } : p));
    card.title = newName;
    if (nameEl) nameEl.textContent = newName;
    if (fallbackEl) fallbackEl.textContent = newName.trim().charAt(0).toUpperCase() || '?';
    if (currentPlaylist && currentPlaylist.id === item.id) {
      currentPlaylist.name = newName;
      const playlistTitle = document.getElementById('playlist-title');
      if (playlistTitle) playlistTitle.textContent = newName;
    }
    if (document.getElementById('home-btn').classList.contains('active')) await loadHome();
    showToast('Playlist renombrada.');
  } catch (error) {
    console.error('No se pudo renombrar la playlist:', error);
    const msg = (error && error.message) ? error.message : 'Error desconocido';
    if (/403|404|forbidden|permiso/i.test(msg)) {
      alert('No se pudo renombrar la playlist. Solo puedes cambiar el nombre de las playlists que creaste.');
    } else {
      alert('No se pudo renombrar la playlist. ' + msg);
    }
  }
}

function createLibraryPlaylistCard(item) {
  const card = document.createElement('div');
  card.className = 'playlist-card';
  card.dataset.playlistId = item.id;
  card.title = item.name || 'Playlist';
  card.tabIndex = 0;
  card.setAttribute('role', 'button');

  const cover = document.createElement('span');
  cover.className = 'playlist-cover';
  const fallback = document.createElement('span');
  fallback.className = 'playlist-cover-letter';
  fallback.textContent = (item.name || '?').trim().charAt(0).toUpperCase() || '?';
  cover.appendChild(fallback);
  const image = pickImage(item.images, 160);
  if (image) {
    const art = document.createElement('img');
    art.alt = '';
    art.src = image;
    cover.appendChild(art);
  }

  const copy = document.createElement('span');
  copy.className = 'playlist-copy';
  const name = document.createElement('strong');
  name.textContent = item.name || 'Playlist';
  const meta = document.createElement('small');
  const count = item.tracks && Number(item.tracks.total);
  meta.textContent = count ? count + ' canciones' : 'Playlist';
  copy.append(name, meta);

  const actions = document.createElement('span');
  actions.className = 'playlist-actions';
  const edit = document.createElement('button');
  edit.type = 'button';
  edit.className = 'playlist-rename-btn';
  edit.title = 'Cambiar nombre';
  edit.setAttribute('aria-label', 'Cambiar nombre de la playlist');
  edit.textContent = '✎';
  edit.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    renamePlaylistFromLibrary(item, card, name, fallback);
  });
  edit.addEventListener('keydown', e => e.stopPropagation());

  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'playlist-delete-btn';
  del.title = 'Eliminar playlist';
  del.setAttribute('aria-label', 'Eliminar playlist');
  del.textContent = '×';
  del.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    deletePlaylistFromLibrary(item, card);
  });
  del.addEventListener('keydown', e => e.stopPropagation());
  actions.append(edit, del);

  card.append(cover, copy, actions);
  card.addEventListener('click', () => {
    activatePlaylistCard(item.id);
    loadTracks(item);
  });
  card.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      activatePlaylistCard(item.id);
      loadTracks(item);
    }
  });
  return card;
}

async function loadPlaylists() {
  const container = document.getElementById('playlists');
  container.innerHTML = '';
  let items = [];
  let loadMessage = '';
  let partial = false;
  try {
    items = await loadAllPlaylists();
    cacheSet('spotify_playlists', items);
  } catch (error) {
    const cached = cacheGet('spotify_playlists', []);
    if (error.rows && error.rows.length) {
      items = mergePlaylistItems(cached, error.rows);
      partial = true;
      loadMessage = 'Carga incompleta de playlists. Se puede reintentar.';
      cacheSet('spotify_playlists', items);
    } else {
      items = isOwnerBrowser() ? cached : [];
      if (!items.length) {
        const catalog = await getLocalCatalog();
        items = catalog.playlists || [];
      }
      loadMessage = error.message;
    }
  }

  userPlaylists = items;
  try {
    if (!items.length) {
      if (loadMessage && isOwnerBrowser()) {
        container.textContent = 'No se pudieron cargar las playlists.';
        showRetryNotice(container, loadMessage, loadPlaylists);
      } else if (loadMessage) {
        showRestrictedNotice(container);
      } else {
        container.textContent = 'No tienes playlists.';
      }
      return;
    }
    for (const item of items) {
      container.appendChild(createLibraryPlaylistCard(item));
    }
    if (currentPlaylist && !document.getElementById('home-btn').classList.contains('active')) {
      activatePlaylistCard(currentPlaylist.id);
    }
    if (partial && loadMessage) {
      showRetryNotice(container, loadMessage, loadPlaylists);
    } else if (loadMessage && isOwnerBrowser()) {
      showRetryNotice(container, 'No se pudo actualizar: ' + loadMessage + '. Mostrando la copia guardada.', loadPlaylists);
    } else if (loadMessage && !items.length) {
      showRestrictedNotice(container);
    }
  } catch (error) {
    container.textContent = 'Error: ' + error.message;
  }
}

async function loadAllPlaylists() {
  const all = [];
  let offset = 0;
  while (true) {
    let data;
    try {
      data = await api('/v1/me/playlists?limit=50&offset=' + offset);
    } catch (error) {
      if (all.length) {
        error.rows = all;
        error.partial = true;
      }
      throw error;
    }
    const rows = data.items || [];
    all.push(...rows);
    if (!data.next || rows.length < 50) break;
    offset += rows.length;
  }
  return all;
}

async function fetchLikedTracksPage(offset) {
  const limit = 50;
  try {
    return await api('/v1/me/tracks?limit=' + limit + '&offset=' + offset, { bypassCache: true });
  } catch (error) {
    const msg = String((error && error.message) || '');
    if (!/403|404|405|not found|method/i.test(msg)) throw error;
    try {
      return await api('/v1/me/library?type=track&limit=' + limit + '&offset=' + offset, { bypassCache: true });
    } catch (fallbackError) {
      const fallbackMsg = String((fallbackError && fallbackError.message) || '');
      if (!/403|404|405|not found|method/i.test(fallbackMsg)) throw fallbackError;
      return await api('/v1/me/library?limit=' + limit + '&offset=' + offset, { bypassCache: true });
    }
  }
}

async function loadAllLikedTracks(container) {
  const all = [];
  let offset = 0;
  let total = 0;
  while (true) {
    let data;
    try {
      data = await fetchLikedTracksPage(offset);
    } catch (error) {
      if (all.length) {
        error.rows = all;
        error.total = total;
        error.partial = true;
      }
      throw error;
    }
    const rows = data.items || [];
    const pageTracks = rows.map(row => asTrack(row.item) || asTrack(row.track) || asTrack(row)).filter(Boolean);
    all.push(...pageTracks);
    total = data.total || total || all.length;
    if (container) container.textContent = 'Cargando canciones que te gustan. ' + all.length + '/' + total;
    if (!data.next || rows.length < 50) break;
    offset += rows.length;
  }
  return all;
}

function mergeLikedTracks(primary, secondary) {
  const merged = new Map();
  [...primary, ...secondary].forEach(track => {
    const uri = trackUriOf(track);
    if (uri && !merged.has(uri)) merged.set(uri, track);
  });
  return Array.from(merged.values());
}

function renderLikedTracks(tracks, container, playlist, retryMessage = '') {
  currentPlaylistTracks = tracks.slice();
  currentPlaylistTrackIds = new Set();
  container.innerHTML = '';
  if (retryMessage) {
    showRetryNotice(container, retryMessage, loadLikedSongs);
  }
  if (!tracks.length) {
    container.appendChild(document.createTextNode('Todavía no tienes canciones con me gusta.'));
    return;
  }
  const trackUris = tracks.map(track => track.uri).filter(Boolean);
  tracks.forEach((track, index) => {
    container.appendChild(createTrackRow(
      track,
      index + 1,
      () => playUris(trackUris, false, index, playlist.uri),
      'Reproducir',
      { showAdd: true }
    ));
  });
  updatePlayingTrackHighlight(currentTrack);
}

async function loadLikedSongs() {
  if (typeof hideAIView === 'function') hideAIView();
  if (typeof window.hideYouTubeView === 'function') window.hideYouTubeView();
  artistViewToken += 1;
  homeViewToken += 1;
  const playlist = {
    id: LIKED_SONGS_ID,
    name: LIKED_SONGS_NAME,
    uri: 'spotify:collection:tracks',
    liked: true
  };
  currentPlaylist = playlist;
  currentContext = playlist.uri;
  currentPlaylistTracks = null;
  currentPlaylistTrackIds = new Set();
  setHomeActive(false);
  activatePlaylistCard(playlist.id);
  resetSearchField();
  document.getElementById('playlist-title').textContent = playlist.name;
  const container = document.getElementById('tracks');
  const cached = cacheGet(LIKED_TRACKS_CACHE_KEY, []);
  if (cached.length) {
    renderLikedTracks(cached, container, playlist, 'Mostrando copia guardada mientras se actualiza.');
  } else {
    container.textContent = 'Cargando canciones que te gustan.';
  }
  try {
    const tracks = await loadAllLikedTracks(container);
    if (currentPlaylist !== playlist || currentContext !== playlist.uri) return;
    cacheSet(LIKED_TRACKS_CACHE_KEY, tracks);
    renderLikedTracks(tracks, container, playlist);
  } catch (error) {
    if (currentPlaylist !== playlist || currentContext !== playlist.uri) return;
    const partial = error.rows || [];
    const merged = mergeLikedTracks(cached, partial);
    if (merged.length) {
      cacheSet(LIKED_TRACKS_CACHE_KEY, merged);
      renderLikedTracks(
        merged,
        container,
        playlist,
        'Carga incompleta: ' + merged.length + ' de ' + (error.total || '?') + ' canciones. Se puede reintentar.'
      );
      return;
    }
    container.innerHTML = '';
    showRetryNotice(container, 'No se pudieron cargar las canciones que te gustan: ' + error.message, loadLikedSongs);
  }
}

async function loadAllPlaylistItems(playlistId, container) {
  const all = [];
  const fields = 'items(item(id,name,artists(name),uri,album(name,images),duration_ms)),total,next';
  let offset = 0;
  let limit = 50;
  let total = 0;
  while (true) {
    let data;
    try {
      data = await api('/v1/playlists/' + encodeURIComponent(playlistId) + '/items?limit=' + limit + '&offset=' + offset + '&fields=' + encodeURIComponent(fields));
    } catch (error) {
      if (limit > 10) {
        limit = 10;
        continue;
      }
      const partialError = new Error(error.message);
      partialError.rows = all;
      partialError.total = total;
      partialError.partial = true;
      throw partialError;
    }
    const rows = data.items || [];
    total = data.total || total || all.length;
    all.push(...rows);
    container.textContent = 'Cargando canciones… ' + all.length + '/' + total;
    if (!data.next || rows.length < limit) break;
    offset += rows.length;
  }
  return all;
}

function renderPlaylistTracks(rows, container, playlist, retryMessage = '') {
  const tracks = rows.map(row => asTrack(row.item) || asTrack(row.track)).filter(Boolean);
  currentPlaylistTracks = tracks.slice();
  currentPlaylistTrackIds = new Set(tracks.map(trackUriOf).filter(Boolean));
  container.innerHTML = '';
  if (retryMessage) {
    showRetryNotice(container, retryMessage, () => loadTracks(playlist));
  }
  if (!tracks.length) {
    container.appendChild(document.createTextNode('No hay canciones disponibles para esta playlist.'));
    return;
  }
  const trackUris = tracks.map(track => track.uri);
  tracks.forEach((track, index) => {
    container.appendChild(createTrackRow(
      track,
      index + 1,
      () => playUris(trackUris, false, index, playlist.uri),
      'Reproducir',
      { showRemove: true }
    ));
  });
  updatePlayingTrackHighlight(currentTrack);
}

async function loadTracks(playlist) {
  if (typeof hideAIView === 'function') hideAIView();
  artistViewToken += 1;
  homeViewToken += 1;
  currentPlaylist = playlist;
  currentContext = playlist.uri;
  currentPlaylistTracks = null;
  recordRecentPlaylist(playlist);
  setHomeActive(false);
  activatePlaylistCard(playlist.id);
  resetSearchField();
  document.getElementById('playlist-title').textContent = playlist.name;
  const container = document.getElementById('tracks');
  const cached = cacheGet('spotify_tracks_' + playlist.id, []);
  if (cached.length) {
    renderPlaylistTracks(cached, container, playlist, 'Mostrando copia guardada mientras se actualiza.');
  } else {
    container.textContent = 'Cargando canciones…';
  }

  try {
    const rows = await loadAllPlaylistItems(playlist.id, container);
    cacheSet('spotify_tracks_' + playlist.id, rows);
    renderPlaylistTracks(rows, container, playlist);
  } catch (error) {
    const partialRows = error.rows || [];
    const merged = mergeTrackRows(cached, partialRows);
    if (merged.length) {
      cacheSet('spotify_tracks_' + playlist.id, merged);
      renderPlaylistTracks(
        merged,
        container,
        playlist,
        'Carga incompleta: ' + merged.length + ' de ' + (error.total || '?') + ' canciones. Se puede reintentar.'
      );
      return;
    }

    let rows = [];
    if (isOwnerBrowser()) {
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
    if (!rows.length) {
      container.innerHTML = '';
      if (isOwnerBrowser()) {
        showRetryNotice(container, 'No se pudieron cargar las canciones: ' + error.message, () => loadTracks(playlist));
      } else {
        showRestrictedNotice(container);
      }
      return;
    }
    renderPlaylistTracks(rows, container, playlist);
    if (isOwnerBrowser()) {
      showRetryNotice(container, 'No se pudo actualizar: ' + error.message + '. Mostrando la copia guardada.', () => loadTracks(playlist));
    } else {
      showRestrictedNotice(container);
    }
  }
}

function readAlbumTracksCache(albumId) {
  const raw = cacheGet('spotify_album_' + albumId, null);
  if (Array.isArray(raw)) return { ts: 0, rows: raw };
  if (raw && Array.isArray(raw.rows)) return { ts: Number(raw.ts) || 0, rows: raw.rows };
  return { ts: 0, rows: [] };
}

function writeAlbumTracksCache(albumId, rows) {
  if (!albumId || !Array.isArray(rows) || !rows.length) return;
  cacheSet('spotify_album_' + albumId, { ts: Date.now(), rows: rows });
}

function normalizeTrackArtists(value, fallbackName) {
  const list = Array.isArray(value) ? value : (value ? [value] : []);
  const artists = list.map(item => (typeof item === 'string' ? { name: item } : { name: item && item.name || '' }))
    .filter(item => item.name);
  if (!artists.length && fallbackName) artists.push({ name: fallbackName });
  return artists;
}

async function fetchAlbumTracksFallback(album) {
  const response = await fetchWithTimeout(getProxyUrl() + '/album-tracks?id=' + encodeURIComponent(album.id), {}, 10000);
  if (!response.ok) throw new Error('El respaldo del álbum respondió HTTP ' + response.status);
  const data = await response.json();
  const albumInfo = data && data.album ? data.album : {};
  const images = Array.isArray(albumInfo.images) && albumInfo.images.length
    ? albumInfo.images
    : (Array.isArray(album.images) ? album.images : []);
  const rows = (Array.isArray(data && data.tracks) ? data.tracks : [])
    .filter(track => track && /^spotify:track:/.test(track.uri || ''))
    .map(track => ({
      uri: track.uri,
      name: track.name || 'Sin título',
      duration_ms: Number(track.duration_ms) || 0,
      popularity: 0,
      artists: normalizeTrackArtists(track.artists || track.artist, albumInfo.artist || ''),
      album: {
        id: albumInfo.id || album.id,
        name: albumInfo.name || album.name || 'Álbum',
        images: images
      }
    }));
  return {
    rows: rows,
    album: {
      ...album,
      id: albumInfo.id || album.id,
      name: album.name || albumInfo.name || 'Álbum',
      images: images
    }
  };
}

async function loadAllAlbumItems(album, container) {
  const all = [];
  let offset = 0;
  let total = 0;
  while (true) {
    const data = await api('/v1/albums/' + encodeURIComponent(album.id) + '/tracks?limit=50&offset=' + offset, { attempts: 2 });
    const rows = data && data.items || [];
    total = data && data.total || total || all.length;
    all.push(...rows);
    container.textContent = 'Cargando álbum… ' + all.length + '/' + total;
    if (!data || !data.next || rows.length < 50) break;
    offset += rows.length;
    await sleep(250);
  }
  return all;
}

async function loadAlbum(album, options = {}) {
  if (!album || !album.id) return;
  artistViewToken += 1;
  homeViewToken += 1;
  setHomeActive(false);
  currentContext = album.uri || ('spotify:album:' + album.id);
  document.getElementById('playlist-title').textContent = (album.name || 'Álbum') + ' · Álbum';
  const container = document.getElementById('tracks');
  const cached = readAlbumTracksCache(album.id);
  const freshCache = cached.rows.length && !options.force && Date.now() - cached.ts < ALBUM_TRACKS_CACHE_TTL;
  if (cached.rows.length) {
    renderAlbumTracks(cached.rows, container, album, freshCache ? '' : 'Mostrando copia guardada mientras se actualiza.');
    if (freshCache) return;
  } else {
    container.textContent = 'Cargando álbum…';
  }

  let rows = [];
  let lastError = null;
  let loadedEmptyFromApi = false;
  try {
    const fallback = await fetchAlbumTracksFallback(album);
    if (fallback.rows.length) {
      writeAlbumTracksCache(album.id, fallback.rows);
      renderAlbumTracks(fallback.rows, container, fallback.album);
      return;
    }
  } catch (error) {
    lastError = error;
  }

  if (!isApiQuotaBlocked()) {
    try {
      rows = await loadAllAlbumItems(album, container);
      if (rows.length) {
        writeAlbumTracksCache(album.id, rows);
        renderAlbumTracks(rows, container, album);
        return;
      }
      loadedEmptyFromApi = true;
    } catch (error) {
      lastError = error;
    }
  }

  if (cached.rows.length) {
    renderAlbumTracks(cached.rows, container, album, 'No se pudo actualizar el álbum (' + ((lastError && lastError.message) || 'sin conexión') + '). Mostrando copia guardada.');
    return;
  }
  if (loadedEmptyFromApi) {
    container.innerHTML = '';
    container.textContent = 'Este álbum no tiene canciones disponibles.';
    return;
  }
  container.innerHTML = '';
  showRetryNotice(container, 'No se pudo cargar el álbum: ' + ((lastError && lastError.message) || 'sin respuesta'), () => loadAlbum(album, { force: true }));
}

function renderAlbumTracks(rows, container, album, retryMessage = '') {
  container.innerHTML = '';
  if (retryMessage) {
    showRetryNotice(container, retryMessage, () => loadAlbum(album));
  }
  if (!rows.length) {
    container.textContent = 'Este álbum no tiene canciones disponibles.';
    return;
  }
  container.appendChild(createSection('Canciones del álbum'));
  const albumUris = rows.map(track => track.uri).filter(Boolean);
  rows.forEach((track, index) => {
    const enriched = {
      ...track,
      album: { name: album.name, images: album.images || [] }
    };
    container.appendChild(createTrackRow(
      enriched,
      index + 1,
      () => playUris(albumUris, false, index, album.uri),
      'Reproducir',
      { showAdd: true, showRemove: true }
    ));
  });
  updatePlayingTrackHighlight(currentTrack);
}

function normalizeSearchText(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function formatArtistCount(value) {
  const number = Number(value) || 0;
  try {
    return new Intl.NumberFormat('es', { notation: 'compact', maximumFractionDigits: 1 }).format(number);
  } catch (error) {
    return String(number);
  }
}

function pickImage(images, minimum = 300) {
  const list = (images || []).filter(image => image && image.url);
  if (!list.length) return '';
  const sized = list.find(image => (image.width || 0) >= minimum);
  return (sized || list[0]).url;
}

function setImageSource(img, src, fallback = NO_IMAGE_PLACEHOLDER) {
  img.onerror = null;
  const applyFallback = () => {
    if (fallback) {
      img.onerror = null;
      img.hidden = false;
      img.src = fallback;
    } else {
      img.hidden = true;
      img.removeAttribute('src');
    }
  };
  if (!src) {
    applyFallback();
    return;
  }
  img.hidden = false;
  img.onerror = () => {
    img.onerror = null;
    applyFallback();
  };
  img.src = src;
}

function isLiveAlbum(album) {
  return /\b(live|en vivo|ao vivo|unplugged|acustico|acústico|en directo|concert)\b/i.test(album && album.name || '');
}

function albumTypeLabel(album) {
  const type = album && album.album_type;
  if (type === 'single') return 'Sencillo';
  if (type === 'compilation') return 'Recopilatorio';
  return 'Álbum';
}

function albumYear(album) {
  return String(album && album.release_date || '').slice(0, 4);
}

function createArtistHero(artist, topTracks) {
  const hero = document.createElement('section');
  hero.className = 'artist-hero';
  const background = pickImage(artist.images, 640);
  if (background) {
    hero.style.backgroundImage = 'linear-gradient(100deg, rgba(8, 8, 8, 0.96), rgba(8, 8, 8, 0.6) 62%, rgba(8, 8, 8, 0.82)), url("' + background.replace(/"/g, '%22') + '")';
  }

  const artWrap = document.createElement('div');
  artWrap.className = 'artist-hero-art-wrap';
  const art = document.createElement('img');
  art.className = 'artist-hero-art';
  art.alt = artist.name || 'Artista';
  const image = pickImage(artist.images, 300);
  setImageSource(art, image, '');
  artWrap.appendChild(art);

  const info = document.createElement('div');
  info.className = 'artist-hero-info';
  const kicker = document.createElement('span');
  kicker.className = 'artist-kicker';
  kicker.textContent = 'Artista';
  const name = document.createElement('h2');
  name.textContent = artist.name || 'Artista';
  const meta = document.createElement('p');
  meta.className = 'artist-meta';
  const followers = artist.followers && artist.followers.total;
  const metaParts = [];
  if (followers) metaParts.push(formatArtistCount(followers) + ' oyentes');
  if (artist.popularity) metaParts.push('Popularidad ' + artist.popularity + '/100');
  meta.textContent = metaParts.join(' · ');
  info.append(kicker, name, meta);

  if (artist.genres && artist.genres.length) {
    const genres = document.createElement('div');
    genres.className = 'artist-genres';
    artist.genres.slice(0, 4).forEach(genre => {
      const chip = document.createElement('span');
      chip.className = 'artist-genre';
      chip.textContent = genre;
      genres.appendChild(chip);
    });
    info.appendChild(genres);
  }

  const actions = document.createElement('div');
  actions.className = 'artist-actions';
  const uris = (topTracks || []).map(track => track.uri).filter(Boolean);
  if (uris.length) {
    const playTop = document.createElement('button');
    playTop.type = 'button';
    playTop.className = 'primary';
    playTop.textContent = 'Reproducir top';
    playTop.addEventListener('click', () => playUris(uris, false, 0));
    actions.appendChild(playTop);
  }
  const spotifyUrl = artist.external_urls && artist.external_urls.spotify;
  if (spotifyUrl) {
    const link = document.createElement('a');
    link.className = 'ghost-link artist-link';
    link.href = spotifyUrl;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = 'Abrir en Spotify';
    actions.appendChild(link);
  }
  if (actions.children.length) info.appendChild(actions);

  hero.append(artWrap, info);
  return hero;
}

function makeSurfacePlayable(element, onPlay, label) {
  element.classList.add('track-playable');
  element.tabIndex = 0;
  if (label) element.setAttribute('aria-label', label);
  const activate = event => {
    if (event.type === 'keydown') {
      if (event.target !== element || (event.key !== 'Enter' && event.key !== ' ')) return;
      event.preventDefault();
    } else if (event.target.closest('button, a, input, select, textarea, .track-actions')) {
      return;
    }
    onPlay();
  };
  element.addEventListener('click', activate);
  element.addEventListener('keydown', activate);
  return element;
}

function updatePlayingTrackHighlight(track) {
  const uri = trackUriOf(track);
  document.querySelectorAll('[data-track-uri]').forEach(element => {
    element.classList.toggle('playing', !!uri && element.dataset.trackUri === uri);
  });
}

function createArtistTrackCard(track, topUris, index) {
  const card = document.createElement('article');
  card.className = 'artist-track-card';
  card.dataset.trackUri = trackUriOf(track);

  const play = document.createElement('button');
  play.type = 'button';
  play.className = 'artist-track-play';
  play.setAttribute('aria-label', 'Reproducir ' + (track.name || 'canción'));
  const art = document.createElement('img');
  const image = pickImage((track.album && track.album.images) || [], 160) || NO_IMAGE_PLACEHOLDER;
  art.alt = '';
  setImageSource(art, image);
  play.appendChild(art);
  play.addEventListener('click', () => playUris(topUris, false, index));

  const info = document.createElement('div');
  info.className = 'artist-track-info';
  const name = document.createElement('strong');
  name.textContent = track.name || 'Sin título';
  const detail = document.createElement('span');
  detail.textContent = [
    (track.artists || []).map(artist => artist.name).join(', '),
    (track.album && track.album.name) || ''
  ].filter(Boolean).join(' · ');
  info.append(name, detail);

  const side = document.createElement('div');
  side.className = 'artist-track-side';
  const membership = document.createElement('span');
  membership.className = 'track-membership';
  membership.textContent = '✓';
  membership.hidden = !currentPlaylistTrackIds.has(card.dataset.trackUri);
  const duration = document.createElement('span');
  duration.className = 'artist-track-duration';
  duration.textContent = track.duration_ms ? formatTime(track.duration_ms) : '';
  const actions = document.createElement('div');
  actions.className = 'track-actions';
  if (card.dataset.trackUri.startsWith('spotify:track:')) {
    const addButton = document.createElement('button');
    addButton.type = 'button';
    addButton.className = 'track-add-btn';
    addButton.textContent = '+';
    addButton.title = 'Añadir a una playlist';
    addButton.setAttribute('aria-label', 'Añadir a una playlist');
    addButton.addEventListener('click', event => {
      event.stopPropagation();
      openAddModal(track);
    });
    actions.appendChild(addButton);

    const removeButton = document.createElement('button');
    removeButton.type = 'button';
    removeButton.className = 'track-remove-btn';
    removeButton.textContent = '−';
    removeButton.title = 'Quitar de la playlist seleccionada';
    removeButton.setAttribute('aria-label', 'Quitar de la playlist seleccionada');
    removeButton.hidden = !currentPlaylistTrackIds.has(card.dataset.trackUri);
    removeButton.addEventListener('click', event => {
      event.stopPropagation();
      removeTrackFromPlaylist(currentPlaylist, track);
    });
    actions.appendChild(removeButton);
  }
  side.append(membership, duration, actions);
  card.append(play, info, side);
  makeSurfacePlayable(card, () => playUris(topUris, false, index), 'Reproducir ' + (track.name || 'canción'));
  return card;
}

function createAlbumCard(album) {
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'artist-album-card';
  card.title = 'Abrir ' + (album.name || 'álbum');
  const art = document.createElement('img');
  const image = pickImage(album.images, 300);
  art.alt = '';
  setImageSource(art, image);
  const name = document.createElement('strong');
  name.textContent = album.name || 'Álbum';
  const meta = document.createElement('span');
  const parts = [albumYear(album), albumTypeLabel(album)];
  if (album.total_tracks) parts.push(album.total_tracks + ' canciones');
  meta.textContent = parts.filter(Boolean).join(' · ');
  card.append(art, name, meta);
  card.addEventListener('click', () => loadAlbum(album));
  return card;
}

function createAlbumGrid(albums, limit) {
  const grid = document.createElement('div');
  grid.className = 'artist-album-grid';
  albums.slice(0, limit).forEach(album => grid.appendChild(createAlbumCard(album)));
  return grid;
}

function homeGreeting() {
  const hour = new Date().getHours();
  if (hour < 12) return 'Buenos días';
  if (hour < 20) return 'Buenas tardes';
  return 'Buenas noches';
}

function createHomeHero() {
  const hero = document.createElement('section');
  hero.className = 'home-hero';
  const copy = document.createElement('div');
  copy.className = 'home-hero-copy';
  const eyebrow = document.createElement('span');
  eyebrow.className = 'home-eyebrow';
  eyebrow.textContent = 'Tu música';
  const title = document.createElement('h2');
  title.textContent = homeGreeting() + ((currentUser && currentUser.display_name) ? ', ' + currentUser.display_name.split(' ')[0] : '');
  const note = document.createElement('p');
  note.textContent = 'Tus playlists recientes, mixes, emisoras y descubrimientos en un solo lugar.';
  copy.append(eyebrow, title, note);

  const actions = document.createElement('div');
  actions.className = 'home-hero-actions';
  const search = document.createElement('button');
  search.type = 'button';
  search.className = 'primary';
  search.textContent = 'Buscar música';
  search.addEventListener('click', () => {
    const input = document.getElementById('search-input');
    input.focus();
    input.select();
  });
  const refresh = document.createElement('button');
  refresh.type = 'button';
  refresh.className = 'ghost';
  refresh.textContent = 'Actualizar';
  refresh.addEventListener('click', loadHome);
  actions.append(search, refresh);
  hero.append(copy, actions);
  return hero;
}

function createHomeSection(title, note, bodyClass = 'home-grid') {
  const section = document.createElement('section');
  section.className = 'home-section';
  const head = document.createElement('div');
  head.className = 'home-section-head';
  const heading = document.createElement('h3');
  heading.textContent = title;
  head.appendChild(heading);
  if (note) {
    const label = document.createElement('span');
    label.textContent = note;
    head.appendChild(label);
  }
  const body = document.createElement('div');
  body.className = bodyClass;
  section.append(head, body);
  return { section, body };
}

function createHomeMediaCard(options) {
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'home-media-card ' + (options.className || '');
  card.title = options.title || options.name || '';
  const artWrap = document.createElement('span');
  artWrap.className = 'home-media-art';
  const fallback = document.createElement('span');
  fallback.className = 'home-media-fallback';
  fallback.textContent = (options.name || '?').trim().charAt(0).toUpperCase() || '?';
  artWrap.appendChild(fallback);
  const image = pickImage(options.images || [], 300);
  if (image) {
    const art = document.createElement('img');
    art.alt = '';
    art.src = image;
    art.addEventListener('error', () => art.remove());
    artWrap.appendChild(art);
  }
  if (options.badge) {
    const badge = document.createElement('span');
    badge.className = 'home-media-badge';
    badge.textContent = options.badge;
    artWrap.appendChild(badge);
  }
  const copy = document.createElement('span');
  copy.className = 'home-media-copy';
  const name = document.createElement('strong');
  name.textContent = options.name || '';
  const meta = document.createElement('small');
  meta.textContent = options.subtitle || '';
  copy.append(name, meta);
  card.append(artWrap, copy);
  if (options.onClick) card.addEventListener('click', options.onClick);
  return card;
}

function createHomeTrackCard(track, uris, index) {
  const card = document.createElement('article');
  card.className = 'home-track-card';
  card.dataset.trackUri = trackUriOf(track);

  const play = document.createElement('button');
  play.type = 'button';
  play.className = 'home-track-art';
  play.setAttribute('aria-label', 'Reproducir ' + (track.name || 'canción'));
  const image = pickImage((track.album && track.album.images) || [], 160) || NO_IMAGE_PLACEHOLDER;
  const art = document.createElement('img');
  art.alt = '';
  setImageSource(art, image);
  play.appendChild(art);
  const mark = document.createElement('span');
  mark.className = 'home-track-mark';
  mark.textContent = '▶';
  play.appendChild(mark);
  play.addEventListener('click', () => playUris(uris, false, index));

  const info = document.createElement('div');
  info.className = 'home-track-info';
  const name = document.createElement('strong');
  name.textContent = track.name || 'Sin título';
  const detail = document.createElement('span');
  detail.textContent = (track.artists || []).map(artist => artist.name).filter(Boolean).join(', ') || 'Artista';
  info.append(name, detail);

  const side = document.createElement('div');
  side.className = 'home-track-side';
  const membership = document.createElement('span');
  membership.className = 'track-membership';
  membership.textContent = '✓';
  membership.hidden = !currentPlaylistTrackIds.has(card.dataset.trackUri);
  const actions = document.createElement('div');
  actions.className = 'track-actions';
  if (card.dataset.trackUri.startsWith('spotify:track:')) {
    const addButton = document.createElement('button');
    addButton.type = 'button';
    addButton.className = 'track-add-btn';
    addButton.textContent = '+';
    addButton.title = 'Añadir a una playlist';
    addButton.setAttribute('aria-label', 'Añadir a una playlist');
    addButton.addEventListener('click', event => {
      event.stopPropagation();
      openAddModal(track);
    });
    actions.appendChild(addButton);

    const removeButton = document.createElement('button');
    removeButton.type = 'button';
    removeButton.className = 'track-remove-btn';
    removeButton.textContent = '−';
    removeButton.title = 'Quitar de la playlist seleccionada';
    removeButton.setAttribute('aria-label', 'Quitar de la playlist seleccionada');
    removeButton.hidden = !currentPlaylistTrackIds.has(card.dataset.trackUri);
    removeButton.addEventListener('click', event => {
      event.stopPropagation();
      removeTrackFromPlaylist(currentPlaylist, track);
    });
    actions.appendChild(removeButton);
  }
  side.append(membership, actions);
  card.append(play, info, side);
  makeSurfacePlayable(card, () => playUris(uris, false, index), 'Reproducir ' + (track.name || 'canción'));
  return card;
}

function createHomeTrackGrid(tracks) {
  const grid = document.createElement('div');
  grid.className = 'home-track-grid';
  const uris = tracks.map(track => track.uri).filter(Boolean);
  tracks.forEach((track, index) => {
    grid.appendChild(createHomeTrackCard(track, uris, index));
  });
  return grid;
}

function showHomeMessage(body, message) {
  body.innerHTML = '';
  const note = document.createElement('p');
  note.className = 'home-empty';
  note.textContent = message;
  body.appendChild(note);
}

function mergeHomeTracks(primary, secondary) {
  const rows = new Map();
  [...primary, ...secondary].forEach(track => {
    const uri = trackUriOf(track);
    if (uri && !rows.has(uri)) rows.set(uri, track);
  });
  return Array.from(rows.values());
}

function shuffledUris(uris) {
  const copy = [...uris];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    [copy[index], copy[swap]] = [copy[swap], copy[index]];
  }
  return copy;
}

function mergeArtistTrackLists(limit, ...lists) {
  const tracks = [];
  const seen = new Set();
  lists.forEach(list => {
    (Array.isArray(list) ? list : []).forEach(track => {
      if (!track || !track.uri || seen.has(track.uri)) return;
      seen.add(track.uri);
      tracks.push(track);
    });
  });
  return tracks.slice(0, limit);
}

function rankArtistTracks(items, artist, name, limit) {
  const needle = normalizeSearchText(name);
  const matching = items.filter(track => (track.artists || []).some(item => {
    if (item.id && item.id === artist.id) return true;
    const itemName = normalizeSearchText(item.name);
    return itemName && (itemName === needle || itemName.includes(needle) || needle.includes(itemName));
  }));
  return matching
    .filter(track => track && track.uri)
    .sort((a, b) => (b.popularity || 0) - (a.popularity || 0))
    .slice(0, limit);
}

async function searchArtistTracks(artist, market, limit) {
  const name = String(artist.name || '').trim();
  if (!name) return [];
  const queries = ['artist:"' + name.replace(/"/g, '') + '"', name];
  for (const query of queries) {
    try {
      const suffix = market ? '&market=' + encodeURIComponent(market) : '';
      const data = await api('/v1/search?q=' + encodeURIComponent(query) + '&type=track&limit=10&offset=0' + suffix, { attempts: 1 });
      const items = data && data.tracks && Array.isArray(data.tracks.items) ? data.tracks.items : [];
      const tracks = rankArtistTracks(items, artist, name, limit);
      if (tracks.length) return tracks;
    } catch (error) {}
  }
  return [];
}

async function enrichEmbedTracks(tracks, market) {
  const hasArtwork = track => !!(track && track.album && Array.isArray(track.album.images)
    && track.album.images.some(image => image && image.url));
  if (tracks.every(track => hasArtwork(track) && Number(track.duration_ms) > 0)) return tracks;
  if (isApiQuotaBlocked()) return tracks;
  const ids = tracks.map(track => {
    const parts = String(track.uri || '').split(':');
    return parts.length === 3 ? parts[2] : '';
  }).filter(Boolean);
  if (!ids.length) return tracks;
  try {
    const suffix = market ? '&market=' + encodeURIComponent(market) : '';
    const data = await api('/v1/tracks?ids=' + ids.map(encodeURIComponent).join(',') + suffix, { attempts: 1 });
    const byId = new Map();
    (data && Array.isArray(data.tracks) ? data.tracks : []).forEach(track => {
      if (track && track.id) byId.set(track.id, track);
    });
    return tracks.map(track => {
      const id = String(track.uri || '').split(':')[2];
      const enriched = byId.get(id);
      if (!enriched) return track;
      if (!enriched.album) return { ...enriched, album: track.album || null };
      if ((!Array.isArray(enriched.album.images) || !enriched.album.images.length) && track.album && track.album.images && track.album.images.length) {
        return { ...enriched, album: { ...enriched.album, images: track.album.images } };
      }
      return enriched;
    });
  } catch (error) {
    return tracks;
  }
}

const artistEmbedImagesCache = new Map();
const artistEmbedTracksCache = new Map();

function rememberEmbedArtistImages(artistId, images) {
  if (!artistId || !Array.isArray(images)) return;
  const valid = images
    .filter(image => image && image.url)
    .map(image => ({
      url: image.url,
      width: Number(image.width) || Number(image.maxWidth) || 0,
      height: Number(image.height) || Number(image.maxHeight) || 0
    }));
  if (valid.length) artistEmbedImagesCache.set(artistId, valid);
}

function applyEmbedArtistImages(artist) {
  if (!artist || !artist.id) return false;
  if (Array.isArray(artist.images) && artist.images.some(image => image && image.url)) return false;
  const images = artistEmbedImagesCache.get(artist.id);
  if (!images || !images.length) return false;
  artist.images = images;
  return true;
}

function loadEmbedArtistTracks(artist, market) {
  if (!artist || !artist.id) return Promise.resolve([]);
  const key = artist.id + '|' + String(market || '').toUpperCase();
  let pending = artistEmbedTracksCache.get(key);
  if (!pending) {
    pending = (async () => {
      const response = await fetchWithTimeout(getProxyUrl() + '/artist-top?id=' + encodeURIComponent(artist.id), {}, 12000);
      if (!response.ok) throw new Error('Embed HTTP ' + response.status);
      const data = await response.json();
      rememberEmbedArtistImages(artist.id, data && data.images);
      const items = data && Array.isArray(data.tracks) ? data.tracks : [];
      const tracks = items.filter(item => item && /^spotify:track:/.test(item.uri || '')).map(item => {
        const image = item.image || (Array.isArray(item.images) && item.images[0] && item.images[0].url) || '';
        return {
          uri: item.uri,
          name: item.name || 'Sin título',
          duration_ms: Number(item.duration_ms) || 0,
          popularity: 0,
          artists: [{ name: item.artist || artist.name || '' }],
          album: { name: '', images: image ? [{ url: image, width: 300, height: 300 }] : [] }
        };
      });
      if (!tracks.length) return [];
      return tracks;
    })().catch(() => {
      artistEmbedTracksCache.delete(key);
      return [];
    });
    artistEmbedTracksCache.set(key, pending);
  }
  return pending;
}

async function searchAlbumTracks(artist, album, market) {
  const artistName = String(artist.name || '').trim();
  const albumName = String(album && album.name || '').trim();
  if (!artistName || !albumName) return [];
  const needle = normalizeSearchText(artistName);
  const title = normalizeSearchText(albumName);
  const queries = [
    'artist:"' + artistName.replace(/"/g, '') + '" album:"' + albumName.replace(/"/g, '') + '"',
    artistName + ' ' + albumName
  ];
  for (const query of queries) {
    try {
      const suffix = market ? '&market=' + encodeURIComponent(market) : '';
      const data = await api('/v1/search?q=' + encodeURIComponent(query) + '&type=track&limit=10&offset=0' + suffix, { attempts: 1 });
      const items = data && data.tracks && Array.isArray(data.tracks.items) ? data.tracks.items : [];
      const matching = items.filter(track => {
        const trackTitle = normalizeSearchText(track.album && track.album.name);
        const albumMatch = trackTitle && (trackTitle === title || trackTitle.includes(title) || title.includes(trackTitle));
        const artistMatch = (track.artists || []).some(item => {
          if (item.id && item.id === artist.id) return true;
          const itemName = normalizeSearchText(item.name);
          return itemName && (itemName === needle || itemName.includes(needle) || needle.includes(itemName));
        });
        return albumMatch && artistMatch;
      });
      if (matching.length) return matching;
    } catch (error) {}
  }
  return [];
}

async function loadArtistAlbumTracks(artist, market, limit, albums) {
  try {
    const suffix = market ? '&market=' + encodeURIComponent(market) : '';
    const list = Array.isArray(albums) ? albums : await loadArtistAlbums(artist, market, 10);
    if (!list.length) return [];
    const results = [];
    for (const album of list.slice(0, 4)) {
      try {
        const albumTracks = await api('/v1/albums/' + encodeURIComponent(album.id) + '/tracks?limit=10' + suffix);
        results.push({ album, albumTracks });
      } catch (error) {
        results.push(null);
      }
      await sleep(180);
    }
    const tracks = [];
    const seen = new Set();
    results.forEach(result => {
      if (!result || !result.albumTracks || !Array.isArray(result.albumTracks.items)) return;
      result.albumTracks.items.forEach(track => {
        if (!track || !track.uri || seen.has(track.uri)) return;
        seen.add(track.uri);
        if (!track.album) track.album = result.album;
        tracks.push(track);
      });
    });
    return tracks.slice(0, limit);
  } catch (error) {
    return [];
  }
}

async function searchArtistAlbums(artist, market, limit = 10) {
  const name = String(artist.name || '').trim();
  if (!name) return [];
  const needle = normalizeSearchText(name);
  const queries = ['artist:"' + name.replace(/"/g, '') + '"', name];
  for (const query of queries) {
    const found = [];
    const seen = new Set();
    for (let offset = 0; offset < limit; offset += 10) {
      try {
        const suffix = market ? '&market=' + encodeURIComponent(market) : '';
        const data = await api('/v1/search?q=' + encodeURIComponent(query) + '&type=album&limit=10&offset=' + offset + suffix, { attempts: 1 });
        const items = data && data.albums && Array.isArray(data.albums.items) ? data.albums.items : [];
        items.forEach(album => {
          if (!album || !album.id || seen.has(album.id)) return;
          const matches = (album.artists || []).some(item => {
            if (item.id && item.id === artist.id) return true;
            const itemName = normalizeSearchText(item.name);
            return itemName && (itemName === needle || itemName.includes(needle) || needle.includes(itemName));
          });
          if (!matches) return;
          seen.add(album.id);
          found.push(album);
        });
        if (items.length < 10 || found.length >= limit) break;
      } catch (error) {
        break;
      }
    }
    if (found.length) return found.slice(0, limit);
  }
  return [];
}

async function fetchArtistAlbumPages(artist, market, groups, max, albums, seen) {
  const suffix = market ? '&market=' + encodeURIComponent(market) : '';
  for (let offset = 0; offset < max; offset += 10) {
    try {
      const data = await api('/v1/artists/' + encodeURIComponent(artist.id) + '/albums?include_groups=' + groups + '&limit=10&offset=' + offset + suffix);
      const items = data && Array.isArray(data.items) ? data.items : [];
      items.forEach(album => {
        if (!album || !album.id || seen.has(album.id)) return;
        seen.add(album.id);
        albums.push(album);
      });
      if (items.length < 10 || !data.next) break;
    } catch (error) {
      break;
    }
  }
}

async function fetchArtistDiscographyFallback(artist) {
  const name = String(artist && artist.name || '').trim();
  if (!name) return [];
  const response = await fetchWithTimeout(getProxyUrl() + '/artist-discography?name=' + encodeURIComponent(name) + '&limit=12', {}, 8000);
  if (!response.ok) throw new Error('El respaldo de discografía respondió HTTP ' + response.status);
  const data = await response.json();
  const list = data && Array.isArray(data.albums) ? data.albums : [];
  return list
    .filter(album => album && album.id && album.name)
    .map(album => ({
      id: album.id,
      name: album.name,
      uri: album.uri || ('spotify:album:' + album.id),
      album_type: album.album_type || 'album',
      release_date: album.release_date || '',
      total_tracks: Number(album.total_tracks) || 0,
      images: Array.isArray(album.images) ? album.images : [],
      artists: Array.isArray(album.artists) && album.artists.length ? album.artists : [{ name: name }],
      source: album.source || 'fallback'
    }));
}

async function fetchArtistAlbums(artist, market) {
  const albums = [];
  const seen = new Set();
  const addAlbums = list => {
    (Array.isArray(list) ? list : []).forEach(album => {
      if (!album || !album.id || seen.has(album.id)) return;
      seen.add(album.id);
      albums.push(album);
    });
  };
  try {
    addAlbums(await fetchArtistDiscographyFallback(artist));
  } catch (error) {}
  let apiError = null;
  let apiUnavailable = false;
  if (!albums.length && !isApiQuotaBlocked()) {
    try {
      const data = await settleWithin(api(
        '/v1/artists/' + encodeURIComponent(artist.id) + '/albums?include_groups=album,single&limit=10&market=' + encodeURIComponent(market),
        { attempts: 1 }
      ), 4000, null);
      if (data) addAlbums(data.items);
      else apiUnavailable = true;
    } catch (error) {
      apiError = error;
    }
    if (!albums.length && !apiUnavailable && !isQuotaError(apiError)) {
      try {
        addAlbums(await searchArtistAlbums(artist, market, 10));
      } catch (error) {}
    }
  }
  return albums.slice(0, 12);
}

const artistAlbumsCache = new Map();

function readArtistAlbumsCache(artistId) {
  const raw = cacheGet(ARTIST_ALBUMS_CACHE_PREFIX + artistId, null);
  if (Array.isArray(raw)) return { ts: 0, albums: raw };
  if (raw && Array.isArray(raw.albums)) return { ts: Number(raw.ts) || 0, albums: raw.albums };
  return { ts: 0, albums: [] };
}

function writeArtistAlbumsCache(artistId, albums) {
  if (!artistId || !Array.isArray(albums) || !albums.length) return;
  cacheSet(ARTIST_ALBUMS_CACHE_PREFIX + artistId, { ts: Date.now(), albums: albums });
}

function loadArtistAlbums(artist, market, limit = 6, options = {}) {
  if (!artist || !artist.id) return Promise.resolve([]);
  const stored = readArtistAlbumsCache(artist.id);
  if (!options.force && stored.albums.length && Date.now() - stored.ts < ARTIST_ALBUMS_CACHE_TTL) {
    return Promise.resolve(stored.albums.slice(0, limit));
  }
  const key = artist.id + '|' + String(market || '').toUpperCase();
  let pending = options.force ? null : artistAlbumsCache.get(key);
  if (!pending) {
    pending = fetchArtistAlbums(artist, market)
      .then(albums => {
        if (albums.length) {
          writeArtistAlbumsCache(artist.id, albums);
          return albums;
        }
        const fallback = readArtistAlbumsCache(artist.id);
        return fallback.albums;
      })
      .catch(() => {
        const fallback = readArtistAlbumsCache(artist.id);
        return fallback.albums;
      });
    artistAlbumsCache.set(key, pending);
    pending.then(albums => {
      if (!albums.length) artistAlbumsCache.delete(key);
    });
  }
  return pending.then(albums => albums.slice(0, limit));
}

const artistTopTracksCache = new Map();

function loadArtistTopTracks(artist, market, limit = 10) {
  if (!artist || !artist.id) return Promise.resolve([]);
  const key = artist.id + '|' + String(market || '').toUpperCase() + '|' + limit;
  let pending = artistTopTracksCache.get(key);
  if (!pending) {
    pending = (async () => {
      let merged = await settleWithin(loadEmbedArtistTracks(artist, market), 4500, []);
      if (merged.length < Math.min(limit, 10)) {
        const searched = await settleWithin(searchArtistTracks(artist, market, limit), 3500, []);
        merged = mergeArtistTrackLists(limit, merged, searched);
      }
      if (!merged.length) return [];
      const enriched = await settleWithin(enrichEmbedTracks(merged, market), 1800, merged);
      const result = mergeArtistTrackLists(limit, Array.isArray(enriched) && enriched.length ? enriched : merged);
      return result;
    })().catch(() => []);
    artistTopTracksCache.set(key, pending);
    pending.then(tracks => {
      if (!tracks.length) artistTopTracksCache.delete(key);
    });
  }
  return pending;
}

async function playArtistSelection(artist, radio) {
  if (!artist || !artist.id) return;
  showToast((radio ? 'Preparando radio de ' : 'Preparando mix de ') + (artist.name || 'artista') + '…');
  const market = (currentUser && currentUser.country) || 'US';
  try {
    const tracks = await loadArtistTopTracks(artist, market, 15);
    let uris = tracks.map(track => track.uri).filter(Boolean);
    if (radio) uris = shuffledUris(uris);
    if (!uris.length) {
      showToast('No hay canciones disponibles para ' + (artist.name || 'este artista') + '.', true);
      return;
    }
    await playUris(uris, false, 0);
  } catch (error) {
    showToast('No se pudo preparar la selección: ' + error.message, true);
  }
}

function createHomeScopeNotice() {
  const notice = document.createElement('div');
  notice.className = 'home-scope-notice';
  const copy = document.createElement('div');
  const title = document.createElement('strong');
  title.textContent = 'Activa tus recomendaciones';
  const note = document.createElement('span');
  note.textContent = 'Spotify necesita permiso para leer tus artistas top y tu historial reciente. Vuelve a iniciar sesión una vez para aceptar el nuevo permiso.';
  copy.append(title, note);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'primary';
  button.textContent = 'Reconectar';
  button.addEventListener('click', login);
  notice.append(copy, button);
  return notice;
}

function fillHomeMixes(body, topArtists) {
  body.innerHTML = '';
  const mixPlaylists = userPlaylists.filter(playlist => /\b(mix|mezcla|daily)\b/i.test(playlist.name || '')).slice(0, 4);
  mixPlaylists.forEach(playlist => {
    const count = playlist.tracks && Number(playlist.tracks.total);
    body.appendChild(createHomeMediaCard({
      name: playlist.name || 'Mix',
      images: playlist.images || [],
      subtitle: count ? count + ' canciones' : 'Playlist',
      badge: 'Mix',
      className: 'home-media-card--mix',
      title: 'Abrir ' + (playlist.name || 'mix'),
      onClick: () => loadTracks(playlist)
    }));
  });
  topArtists.slice(0, 4).forEach(artist => {
    body.appendChild(createHomeMediaCard({
      name: 'Mix de ' + (artist.name || 'artista'),
      images: artist.images || [],
      subtitle: 'Sus populares',
      badge: 'Mix',
      className: 'home-media-card--mix',
      title: 'Reproducir mix de ' + (artist.name || 'artista'),
      onClick: () => playArtistSelection(artist, false)
    }));
  });
  if (!body.children.length) showHomeMessage(body, 'Aún no hay mixes para mostrar.');
}

function fillHomeRecent(body, recentItems) {
  const apiTracks = recentItems
    .map(item => item && item.track)
    .filter(track => track && String(track.uri || '').startsWith('spotify:track:'));
  const tracks = mergeHomeTracks(apiTracks, getRecentTracks()).slice(0, 8);
  body.innerHTML = '';
  if (!tracks.length) {
    showHomeMessage(body, 'Todavía no hay canciones recientes. Reproduce algo para empezar.');
    return;
  }
  body.appendChild(createHomeTrackGrid(tracks));
  updatePlayingTrackHighlight(currentTrack);
}

function fillHomeStations(body, topArtists) {
  body.innerHTML = '';
  topArtists.slice(0, 6).forEach(artist => {
    const genres = (artist.genres || []).slice(0, 2).join(' · ');
    body.appendChild(createHomeMediaCard({
      name: artist.name || 'Emisora',
      images: artist.images || [],
      subtitle: genres || 'Canciones parecidas',
      badge: 'Radio',
      className: 'home-media-card--station',
      title: 'Reproducir radio de ' + (artist.name || 'artista'),
      onClick: () => playArtistSelection(artist, true)
    }));
  });
  if (!body.children.length) showHomeMessage(body, 'Inicia sesión de nuevo para ver emisoras recomendadas.');
}

function createHomeSubsection(title, note, content) {
  const block = document.createElement('section');
  block.className = 'home-subsection';
  const head = document.createElement('div');
  head.className = 'home-subsection-head';
  const heading = document.createElement('h4');
  heading.textContent = title;
  head.appendChild(heading);
  if (note) {
    const label = document.createElement('span');
    label.textContent = note;
    head.appendChild(label);
  }
  block.append(head, content);
  return block;
}

function addKnownRecoArtist(artist, profile) {
  if (!artist || !profile) return;
  if (artist.id) profile.knownArtistIds.add(String(artist.id));
  const name = normalizeSearchText(artist.name).trim();
  if (name) profile.knownArtistNames.add(name);
}

function buildHomeTasteProfile(topTracks, recentItems) {
  const profile = {
    knownTrackUris: new Set(),
    knownTrackIds: new Set(),
    knownAlbumIds: new Set(),
    knownAlbumNames: new Set(),
    knownArtistIds: new Set(),
    knownArtistNames: new Set()
  };
  const addTrack = track => {
    if (!track) return;
    const uri = String(track.uri || '');
    if (uri) profile.knownTrackUris.add(uri);
    let id = track.id ? String(track.id) : '';
    if (!id && uri.startsWith('spotify:track:')) id = uri.split(':')[2] || '';
    if (id) profile.knownTrackIds.add(id);
    if (track.album && track.album.id) profile.knownAlbumIds.add(String(track.album.id));
    if (track.album && track.album.name) {
      const albumName = normalizeSearchText(track.album.name).trim();
      if (albumName) profile.knownAlbumNames.add(albumName);
    }
    (track.artists || []).forEach(artist => addKnownRecoArtist(artist, profile));
  };
  (Array.isArray(topTracks) ? topTracks : []).forEach(addTrack);
  (Array.isArray(recentItems) ? recentItems : []).forEach(item => addTrack(item && item.track));
  getRecentTracks().forEach(addTrack);
  const likedCache = cacheGet(LIKED_TRACKS_CACHE_KEY, []);
  if (Array.isArray(likedCache)) likedCache.forEach(addTrack);
  return profile;
}

function isKnownRecoTrack(track, profile) {
  if (!track || !track.uri || !String(track.uri).startsWith('spotify:track:')) return true;
  if (profile.knownTrackUris.has(track.uri)) return true;
  const id = track.id ? String(track.id) : String(track.uri).split(':')[2];
  return !!id && profile.knownTrackIds.has(id);
}

function isKnownRecoArtist(artist, profile) {
  if (!artist || !artist.id) return true;
  if (profile.knownArtistIds.has(String(artist.id))) return true;
  const name = normalizeSearchText(artist.name).trim();
  return !!name && profile.knownArtistNames.has(name);
}

function isKnownRecoAlbum(album, profile) {
  if (!album || !album.id) return true;
  if (profile.knownAlbumIds.has(String(album.id))) return true;
  const name = normalizeSearchText(album.name).trim();
  return !!name && profile.knownAlbumNames.has(name);
}

function topTasteGenres(topArtists, limit = 3) {
  const scores = new Map();
  const artists = (Array.isArray(topArtists) ? topArtists : []).slice(0, 50);
  artists.forEach((artist, index) => {
    const weight = 1 + Math.max(0, 50 - index) / 50;
    ((artist && artist.genres) || []).forEach(genre => {
      const key = String(genre || '').trim().toLowerCase();
      if (!key) return;
      scores.set(key, (scores.get(key) || 0) + weight);
    });
  });
  return Array.from(scores.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(entry => entry[0]);
}

function localDateKey(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!date || Number.isNaN(date.getTime())) return '';
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return date.getFullYear() + '-' + month + '-' + day;
}

function normalizedGenres(genres) {
  return Array.from(new Set((Array.isArray(genres) ? genres : [])
    .map(genre => String(genre || '').trim().toLowerCase())
    .filter(Boolean)));
}

function readArtistGenreCache() {
  const raw = cacheGet(ARTIST_GENRES_CACHE_KEY, {});
  const store = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    ids: store.ids && typeof store.ids === 'object' && !Array.isArray(store.ids) ? store.ids : {},
    names: store.names && typeof store.names === 'object' && !Array.isArray(store.names) ? store.names : {}
  };
}

function cachedArtistGenres(artist, store) {
  if (!artist) return [];
  const id = artist.id ? String(artist.id) : '';
  if (id && store && store.ids && store.ids[id]) {
    const genres = normalizedGenres(store.ids[id]);
    if (genres.length) return genres;
  }
  const name = normalizeSearchText(artist.name).trim();
  if (name && store && store.names && store.names[name]) {
    return normalizedGenres(store.names[name]);
  }
  return [];
}

function saveArtistGenreCache(entries) {
  const store = readArtistGenreCache();
  let changed = false;
  (Array.isArray(entries) ? entries : []).forEach(entry => {
    const genres = normalizedGenres(entry && entry.genres);
    if (!genres.length) return;
    const id = entry.id ? String(entry.id) : '';
    const name = normalizeSearchText(entry.name).trim();
    if (id) {
      store.ids[id] = genres;
      changed = true;
    }
    if (name) {
      store.names[name] = genres;
      changed = true;
    }
  });
  if (changed) cacheSet(ARTIST_GENRES_CACHE_KEY, store);
}

function readDailyGenreHistory() {
  const raw = cacheGet(DAILY_GENRES_KEY, {});
  const history = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return history;
  Object.keys(raw).forEach(dateKey => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return;
    const day = raw[dateKey];
    if (!day || typeof day !== 'object' || Array.isArray(day)) return;
    const genres = normalizedGenres(day.genres);
    if (!genres.length) return;
    history[dateKey] = {
      genres: genres,
      tracks: Array.isArray(day.tracks) ? day.tracks.slice(0, 3) : [],
      source: typeof day.source === 'string' ? day.source : 'history',
      ts: Number(day.ts) || 0
    };
  });
  return history;
}

function writeDailyGenreHistory(history) {
  const keys = Object.keys(history)
    .filter(dateKey => /^\d{4}-\d{2}-\d{2}$/.test(dateKey))
    .sort()
    .reverse()
    .slice(0, 30);
  const pruned = {};
  keys.forEach(dateKey => {
    const day = history[dateKey];
    if (day && typeof day === 'object' && !Array.isArray(day)) pruned[dateKey] = day;
  });
  cacheSet(DAILY_GENRES_KEY, pruned);
}

function listListenedEntries(recentItems, localTracks) {
  const timeOf = value => {
    const time = Date.parse(value || '');
    return Number.isFinite(time) ? time : 0;
  };
  const entries = [];
  const seenUris = new Set();
  (Array.isArray(recentItems) ? recentItems : [])
    .filter(item => item && item.track)
    .slice()
    .sort((a, b) => timeOf(b.played_at) - timeOf(a.played_at))
    .forEach(item => {
      entries.push({ track: item.track, playedAt: item.played_at || '' });
      const uri = String(item.track.uri || '');
      if (uri) seenUris.add(uri);
    });
  (Array.isArray(localTracks) ? localTracks : []).forEach(track => {
    if (!track) return;
    const uri = String(track.uri || '');
    if (!uri || seenUris.has(uri)) return;
    seenUris.add(uri);
    entries.push({
      track,
      playedAt: track.playedAt ? new Date(track.playedAt).toISOString() : ''
    });
  });
  entries.sort((a, b) => timeOf(b.playedAt) - timeOf(a.playedAt));
  return entries;
}

function genresForTrack(track, genreMap, nameGenreMap) {
  const genres = [];
  const seen = new Set();
  const addList = list => {
    normalizedGenres(list).forEach(genre => {
      if (seen.has(genre)) return;
      seen.add(genre);
      genres.push(genre);
    });
  };
  ((track && track.artists) || []).forEach(artist => {
    if (!artist) return;
    if (Array.isArray(artist.genres) && artist.genres.length) addList(artist.genres);
    let known = [];
    if (artist.id && genreMap) known = genreMap.get(String(artist.id)) || [];
    if (!known.length && nameGenreMap) {
      const nameKey = normalizeSearchText(artist.name).trim();
      if (nameKey) known = nameGenreMap.get(nameKey) || [];
    }
    addList(known);
  });
  return genres;
}

function latestListeningGenres(recentItems, localTracks, allTopArtists, shortTermArtists, genreMap, nameGenreMap, limit = 3) {
  const entries = listListenedEntries(recentItems, localTracks);
  const selected = [];
  const seen = new Set();
  const addGenre = value => {
    const genre = String(value || '').trim().toLowerCase();
    if (!genre || seen.has(genre) || selected.length >= limit) return false;
    seen.add(genre);
    selected.push(genre);
    return true;
  };

  const latestEntries = entries.slice(0, limit);
  const latestGenres = latestEntries.map(entry => genresForTrack(entry.track, genreMap, nameGenreMap));
  let fromLatest = 0;
  latestGenres.forEach(genres => {
    if (!genres.length) return;
    const pick = genres.find(genre => !seen.has(genre)) || genres[0];
    if (addGenre(pick)) fromLatest += 1;
  });
  latestGenres.forEach(genres => genres.forEach(addGenre));

  const previousHistory = readDailyGenreHistory();
  entries.slice(limit).forEach(entry => {
    genresForTrack(entry.track, genreMap, nameGenreMap).forEach(addGenre);
  });
  const beforeHistory = selected.length;
  Object.keys(previousHistory).sort().reverse().forEach(dateKey => {
    (previousHistory[dateKey].genres || []).forEach(addGenre);
  });
  const historyUsed = selected.length > beforeHistory;

  const beforeTaste = selected.length;
  [...(allTopArtists || []), ...(shortTermArtists || [])].forEach(artist => {
    normalizedGenres(artist && artist.genres).forEach(addGenre);
  });
  const tasteUsed = selected.length > beforeTaste;

  const beforeDefault = selected.length;
  FALLBACK_DISCOVERY_GENRES.forEach(addGenre);
  const defaultUsed = selected.length > beforeDefault;

  const source = fromLatest
    ? 'latest'
    : (historyUsed ? 'history' : (tasteUsed ? 'taste' : (defaultUsed ? 'default' : 'taste')));
  const tracks = latestEntries.map(entry => ({
    uri: entry.track.uri || '',
    name: entry.track.name || '',
    artists: (entry.track.artists || []).map(artist => artist && artist.name).filter(Boolean),
    playedAt: entry.playedAt || ''
  }));
  const todayKey = localDateKey(new Date());
  previousHistory[todayKey] = {
    genres: selected.slice(0, limit),
    tracks: tracks,
    source: source,
    ts: Date.now()
  };
  writeDailyGenreHistory(previousHistory);
  return {
    genres: selected.slice(0, limit),
    source: source,
    tracks: tracks,
    isToday: true,
    todayCount: fromLatest
  };
}

function shuffleList(items) {
  const copy = [...(Array.isArray(items) ? items : [])];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    [copy[index], copy[swap]] = [copy[swap], copy[index]];
  }
  return copy;
}

async function fetchRelatedArtistDiscovery(seedArtists, profile) {
  const responses = await Promise.all(seedArtists.map(async (artist, index) => {
    try {
      const data = await api('/v1/artists/' + encodeURIComponent(artist.id) + '/related-artists', { attempts: 1 });
      return { index, items: data && Array.isArray(data.artists) ? data.artists : [] };
    } catch (error) {
      return { index, items: [] };
    }
  }));
  const scored = new Map();
  responses.forEach(result => {
    const seedWeight = Math.max(1, seedArtists.length - result.index);
    result.items.forEach((artist, rank) => {
      if (isKnownRecoArtist(artist, profile)) return;
      const score = seedWeight * (1 + Math.max(0, 10 - rank) / 10);
      const current = scored.get(artist.id);
      if (current) current.score += score;
      else scored.set(artist.id, { artist, score });
    });
  });
  return Array.from(scored.values()).sort((a, b) => (
    b.score - a.score || (b.artist.popularity || 0) - (a.artist.popularity || 0)
  ));
}

async function searchGenreArtistDiscovery(genres, market, profile) {
  const list = Array.isArray(genres) ? genres.slice(0, 3) : [];
  if (!list.length) return [];
  const suffix = '&type=artist&limit=10&market=' + encodeURIComponent(market);
  const searchGenre = async query => {
    try {
      const data = await api('/v1/search?q=' + encodeURIComponent(query) + suffix, { attempts: 1 });
      return data && data.artists && Array.isArray(data.artists.items) ? data.artists.items : [];
    } catch (error) {
      return [];
    }
  };
  const responses = await Promise.all(list.map(async (genre, index) => {
    const cleanGenre = genre.replace(/"/g, '');
    let items = await searchGenre('genre:"' + cleanGenre + '"');
    if (!items.length) items = await searchGenre(cleanGenre);
    return { index, items };
  }));
  const scored = new Map();
  responses.forEach(result => {
    const weight = Math.max(1, list.length - result.index);
    result.items.forEach(artist => {
      if (isKnownRecoArtist(artist, profile)) return;
      const current = scored.get(artist.id);
      if (current) current.score += weight;
      else scored.set(artist.id, { artist, score: weight });
    });
  });
  return Array.from(scored.values()).sort((a, b) => (
    b.score - a.score || (b.artist.popularity || 0) - (a.artist.popularity || 0)
  ));
}

async function fetchDeezerRelatedNames(artist) {
  const name = String(artist && artist.name || '').trim();
  if (!name) return [];
  try {
    const response = await fetchWithTimeout(
      getProxyUrl() + '/artist-related?name=' + encodeURIComponent(name) + '&limit=12',
      {},
      12000
    );
    if (!response.ok) return [];
    const data = await response.json();
    return data && Array.isArray(data.artists) ? data.artists : [];
  } catch (error) {
    return [];
  }
}

async function resolveSimilarArtistOnSpotify(name, market, profile) {
  const cleanName = String(name || '').trim();
  if (!cleanName) return null;
  const needle = normalizeSearchText(cleanName);
  try {
    const data = await api(
      '/v1/search?q=' + encodeURIComponent(cleanName) + '&type=artist&limit=5&market=' + encodeURIComponent(market),
      { attempts: 1 }
    );
    const items = data && data.artists && Array.isArray(data.artists.items) ? data.artists.items : [];
    return items.find(artist => {
      if (isKnownRecoArtist(artist, profile)) return false;
      const nameKey = normalizeSearchText(artist.name);
      return !!nameKey && (nameKey === needle || nameKey.includes(needle) || needle.includes(nameKey));
    }) || null;
  } catch (error) {
    return null;
  }
}

async function fetchDeezerArtistDiscovery(seedArtists, market, profile) {
  const seeds = (seedArtists || []).slice(0, 3);
  if (!seeds.length) return [];
  const responses = await Promise.all(seeds.map(async (artist, index) => ({
    index,
    items: await fetchDeezerRelatedNames(artist)
  })));
  const scoreMap = new Map();
  responses.forEach(result => {
    const seedWeight = Math.max(1, seeds.length - result.index);
    result.items.forEach((item, rank) => {
      const name = String(item && item.name || '').trim();
      const key = normalizeSearchText(name);
      if (!key || profile.knownArtistNames.has(key)) return;
      const score = seedWeight * (1 + Math.max(0, 10 - rank) / 10);
      const current = scoreMap.get(key);
      if (current) current.score += score;
      else scoreMap.set(key, { name, score });
    });
  });
  const candidates = Array.from(scoreMap.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, 12);
  const resolved = await Promise.all(candidates.map(async entry => {
    const artist = await resolveSimilarArtistOnSpotify(entry.name, market, profile);
    return artist ? { artist, score: entry.score } : null;
  }));
  const seenIds = new Set();
  return resolved.filter(Boolean).filter(entry => {
    const id = String(entry.artist.id);
    if (seenIds.has(id)) return false;
    seenIds.add(id);
    return true;
  }).sort((a, b) => b.score - a.score);
}

async function discoverSimilarRecoArtists(seedArtists, genres, market, profile) {
  const scored = new Map();
  const add = (entries, factor) => entries.forEach(entry => {
    if (!entry || !entry.artist || !entry.artist.id) return;
    const current = scored.get(entry.artist.id);
    const value = entry.score * factor;
    if (current) current.score += value;
    else scored.set(entry.artist.id, { artist: entry.artist, score: value });
  });
  const [deezer, byGenre] = await Promise.all([
    fetchDeezerArtistDiscovery(seedArtists, market, profile),
    searchGenreArtistDiscovery(genres, market, profile)
  ]);
  add(deezer, 1.2);
  add(byGenre, 1);
  if (scored.size < 6) {
    const related = await fetchRelatedArtistDiscovery(seedArtists, profile);
    add(related, 0.8);
  }
  return Array.from(scored.values()).sort((a, b) => (
    b.score - a.score || (b.artist.popularity || 0) - (a.artist.popularity || 0)
  ));
}

function collectUnknownArtistsFromTracks(tracks, profile, limit = 6) {
  const found = new Map();
  (tracks || []).forEach(track => {
    (track && track.artists || []).forEach((artist, index) => {
      if (!artist || !artist.id || isKnownRecoArtist(artist, profile)) return;
      const id = String(artist.id);
      const score = index === 0 ? 1 : 0.4;
      const current = found.get(id);
      if (current) current.score += score;
      else found.set(id, { artist, score });
    });
  });
  return Array.from(found.values())
    .sort((a, b) => b.score - a.score)
    .map(entry => entry.artist)
    .slice(0, limit);
}

async function fetchSeedTrackRecommendations(topTracks, seedArtists, market, profile) {
  const artistSeeds = (seedArtists || []).slice(0, 3).map(artist => artist.id).filter(Boolean);
  const trackSeeds = (topTracks || []).slice(0, 2).map(track => track && track.id).filter(Boolean);
  if (!artistSeeds.length && !trackSeeds.length) return [];
  const params = [
    'limit=20',
    'market=' + encodeURIComponent(market),
    artistSeeds.length ? 'seed_artists=' + artistSeeds.map(encodeURIComponent).join(',') : '',
    trackSeeds.length ? 'seed_tracks=' + trackSeeds.map(encodeURIComponent).join(',') : ''
  ].filter(Boolean).join('&');
  try {
    const data = await api('/v1/recommendations?' + params, { attempts: 1 });
    const tracks = data && Array.isArray(data.tracks) ? data.tracks : [];
    return tracks.filter(track => !isKnownRecoTrack(track, profile));
  } catch (error) {
    return [];
  }
}

const discoveryArtistAlbumsCache = new Map();

function loadDiscoveryArtistAlbums(artist, market, limit = 6) {
  if (!artist || !artist.id) return Promise.resolve([]);
  const key = artist.id + '|' + String(market || '').toUpperCase();
  let pending = discoveryArtistAlbumsCache.get(key);
  if (!pending) {
    pending = (async () => {
      try {
        const data = await api('/v1/artists/' + encodeURIComponent(artist.id) + '/albums?include_groups=album,single&limit=10&market=' + encodeURIComponent(market));
        const items = data && Array.isArray(data.items) ? data.items : [];
        if (items.length) {
          return items.map(album => {
            if (!album || !album.id) return null;
            if (Array.isArray(album.artists) && album.artists.length) return album;
            return { ...album, artists: [{ id: artist.id, name: artist.name || 'Artista' }] };
          }).filter(Boolean);
        }
      } catch (error) {}
      return searchArtistAlbums(artist, market, 10);
    })().catch(() => []).then(items => (Array.isArray(items) ? items : []).slice(0, limit));
    discoveryArtistAlbumsCache.set(key, pending);
    pending.then(items => {
      if (!items.length) discoveryArtistAlbumsCache.delete(key);
    });
  }
  return pending;
}

async function fetchKnownArtistAlbumLists(artists, market) {
  return Promise.all((artists || []).map(async artist => {
    try {
      const data = await api('/v1/artists/' + encodeURIComponent(artist.id) + '/albums?include_groups=album,single&limit=20&market=' + encodeURIComponent(market));
      return { artist, albums: data && Array.isArray(data.items) ? data.items : [] };
    } catch (error) {
      return { artist, albums: [] };
    }
  }));
}

function sortRecoAlbums(albums) {
  const seen = new Set();
  return (Array.isArray(albums) ? albums : [])
    .filter(album => {
      if (!album || !album.id || seen.has(album.id)) return false;
      seen.add(album.id);
      return !isLiveAlbum(album);
    })
    .sort((a, b) => {
      const typeDiff = (a.album_type === 'album' ? 0 : 1) - (b.album_type === 'album' ? 0 : 1);
      if (typeDiff) return typeDiff;
      return String(b.release_date || '').localeCompare(String(a.release_date || ''));
    });
}

function prepareKnownAlbumRecommendations(albumLists, profile, perArtist = 2) {
  const fresh = [];
  (albumLists || []).forEach(result => {
    if (!result || !result.artist) return;
    sortRecoAlbums(result.albums)
      .filter(album => !profile.knownAlbumIds.has(String(album.id)))
      .slice(0, perArtist)
      .forEach(album => fresh.push({ album, artist: result.artist }));
  });
  return fresh;
}

function selectKnownArtistTrackAlbums(albumLists, profile, perArtist = 2) {
  const selections = [];
  (albumLists || []).forEach(result => {
    if (!result || !result.artist) return;
    const candidates = sortRecoAlbums(result.albums);
    const fresh = candidates.filter(album => !profile.knownAlbumIds.has(String(album.id)));
    const known = candidates.filter(album => profile.knownAlbumIds.has(String(album.id)));
    const chosen = fresh.slice(0, perArtist);
    if (chosen.length < perArtist && known.length) chosen.push(known[0]);
    chosen.slice(0, perArtist).forEach(album => selections.push({ album, artist: result.artist }));
  });
  return selections;
}

async function fetchRecoTracksFromAlbumSelections(selections, market, profile) {
  const results = await Promise.all((selections || []).map(async selection => {
    try {
      const data = await api('/v1/albums/' + encodeURIComponent(selection.album.id) + '/tracks?limit=10&market=' + encodeURIComponent(market));
      const items = data && Array.isArray(data.items) ? data.items : [];
      return items.map(track => ({ ...track, album: selection.album }))
        .filter(track => !isKnownRecoTrack(track, profile));
    } catch (error) {
      return [];
    }
  }));
  return results.flat();
}

function pickRecoTracks(knownPool, discoveryPool, limit = 8) {
  const queues = [shuffleList(knownPool), shuffleList(discoveryPool)];
  const selected = [];
  const seen = new Set();
  const counts = new Map();
  const skipped = [];
  let progressed = true;
  while (selected.length < limit && progressed) {
    progressed = false;
    for (const queue of queues) {
      while (queue.length) {
        const track = queue.shift();
        if (!track || !track.uri || seen.has(track.uri)) continue;
        const mainArtist = (track.artists && track.artists[0]) || {};
        const artistKey = mainArtist.id ? String(mainArtist.id) : (normalizeSearchText(mainArtist.name) || '?');
        if ((counts.get(artistKey) || 0) >= 2) {
          skipped.push(track);
          continue;
        }
        seen.add(track.uri);
        counts.set(artistKey, (counts.get(artistKey) || 0) + 1);
        selected.push(track);
        progressed = true;
        break;
      }
      if (selected.length >= limit) break;
    }
  }
  for (const track of skipped) {
    if (selected.length >= limit) break;
    if (!track || !track.uri || seen.has(track.uri)) continue;
    seen.add(track.uri);
    selected.push(track);
  }
  return selected;
}

function pickRecoAlbums(discoveryAlbumLists, freshKnownAlbums, profile, limit = 18, genreAlbums = []) {
  const seen = new Set();
  const perArtist = new Map();
  const skipped = [];
  const take = (album, allowExtra) => {
    if (!album || !album.id || seen.has(String(album.id))) return false;
    if (profile.knownAlbumIds.has(String(album.id))) return false;
    if (isLiveAlbum(album)) return false;
    const artistId = (album.artists && album.artists[0] && album.artists[0].id) || ('album:' + album.id);
    if (!allowExtra && (perArtist.get(artistId) || 0) >= 2) {
      skipped.push(album);
      return false;
    }
    seen.add(String(album.id));
    perArtist.set(artistId, (perArtist.get(artistId) || 0) + 1);
    return true;
  };
  const queues = [
    shuffleList((discoveryAlbumLists || []).flat()),
    shuffleList(genreAlbums || []),
    shuffleList((freshKnownAlbums || []).map(entry => entry.album))
  ];
  const selected = [];
  let progressed = true;
  while (selected.length < limit && progressed) {
    progressed = false;
    for (const queue of queues) {
      while (queue.length) {
        const album = queue.shift();
        if (take(album, false)) {
          selected.push(album);
          progressed = true;
          break;
        }
      }
      if (selected.length >= limit) break;
    }
  }
  for (const album of skipped) {
    if (selected.length >= limit) break;
    if (take(album, true)) selected.push(album);
  }
  return selected;
}

async function searchGenreTrackDiscovery(genres, market, profile, limit = 24) {
  const list = Array.isArray(genres) ? genres.slice(0, 3) : [];
  if (!list.length) return [];
  const suffix = '&type=track&limit=10&market=' + encodeURIComponent(market);
  const searchTracks = async query => {
    try {
      const data = await api('/v1/search?q=' + encodeURIComponent(query) + suffix, { attempts: 1 });
      return data && data.tracks && Array.isArray(data.tracks.items) ? data.tracks.items : [];
    } catch (error) {
      return [];
    }
  };
  const responses = await Promise.all(list.map(async genre => {
    const cleanGenre = genre.replace(/"/g, '');
    let items = await searchTracks('genre:"' + cleanGenre + '"');
    if (!items.length) items = await searchTracks(cleanGenre);
    return items;
  }));
  const seen = new Set();
  return shuffleList(responses.flat()).filter(track => {
    if (!track || !track.uri || seen.has(track.uri) || isKnownRecoTrack(track, profile)) return false;
    seen.add(track.uri);
    return true;
  }).slice(0, limit);
}

async function searchGenreAlbumDiscovery(genres, market, profile, limit = 18) {
  const list = Array.isArray(genres) ? genres.slice(0, 3) : [];
  if (!list.length) return [];
  const suffix = '&type=album&limit=10&market=' + encodeURIComponent(market);
  const searchAlbums = async query => {
    try {
      const data = await api('/v1/search?q=' + encodeURIComponent(query) + suffix, { attempts: 1 });
      return data && data.albums && Array.isArray(data.albums.items) ? data.albums.items : [];
    } catch (error) {
      return [];
    }
  };
  const responses = await Promise.all(list.map(async genre => {
    const cleanGenre = genre.replace(/"/g, '');
    let items = await searchAlbums('genre:"' + cleanGenre + '"');
    if (!items.length) items = await searchAlbums(cleanGenre);
    return items;
  }));
  const seen = new Set();
  return shuffleList(responses.flat()).filter(album => {
    if (!album || !album.id || seen.has(album.id) || isLiveAlbum(album)) return false;
    if (profile.knownAlbumIds.has(String(album.id))) return false;
    seen.add(album.id);
    return true;
  }).slice(0, limit);
}

function readHomeRecoCache() {
  const cached = cacheGet(HOME_RECO_CACHE_KEY, null);
  if (!cached || typeof cached !== 'object' || Array.isArray(cached)) return null;
  return cached;
}

function writeHomeRecoCache(payload) {
  if (!payload) return;
  const tracks = Array.isArray(payload.tracks) ? payload.tracks.slice(0, 12) : [];
  const albums = Array.isArray(payload.albums) ? payload.albums.slice(0, 10) : [];
  const artists = Array.isArray(payload.artists) ? payload.artists.slice(0, 10) : [];
  if (!tracks.length && !albums.length && !artists.length) return;
  cacheSet(HOME_RECO_CACHE_KEY, {
    ts: Date.now(),
    dateKey: localDateKey(new Date()),
    genres: Array.isArray(payload.genres) ? payload.genres.slice(0, 3) : [],
    source: payload.source || 'latest',
    tracks: tracks,
    albums: albums,
    artists: artists
  });
}

function renderHomeRecommendations(body, result) {
  body.innerHTML = '';
  let rendered = false;
  const tracks = Array.isArray(result.tracks) ? result.tracks : [];
  const albums = Array.isArray(result.albums) ? result.albums : [];
  const artists = Array.isArray(result.artists) ? result.artists.filter(artist => artist && artist.id) : [];
  if (tracks.length) {
    body.appendChild(createHomeSubsection(
      'Canciones para ti',
      result.trackNote || 'Descubrimientos según tus artistas top',
      createHomeTrackGrid(tracks)
    ));
    rendered = true;
  }
  if (albums.length) {
    body.appendChild(createHomeSubsection(
      'Álbumes para ti',
      result.albumNote || 'Novedades de tus artistas',
      createAlbumGrid(albums, 20)
    ));
    rendered = true;
  }
  if (artists.length) {
    const artistCards = document.createElement('div');
    artistCards.className = 'home-grid';
    artists.slice(0, 10).forEach(artist => {
      artistCards.appendChild(createHomeMediaCard({
        name: artist.name || 'Artista',
        images: artist.images || [],
        subtitle: (artist.genres || []).slice(0, 2).join(', ') || 'Artista',
        badge: 'Artista',
        className: 'home-media-card--artist',
        title: 'Abrir ' + (artist.name || 'artista'),
        onClick: () => loadArtistPage(artist)
      }));
    });
    if (artistCards.children.length) {
      body.appendChild(createHomeSubsection(
        'Artistas para ti',
        result.artistNote || 'Similares a lo que más escuchas',
        artistCards
      ));
      rendered = true;
    }
  }
  if (!rendered) showHomeMessage(body, 'No se pudieron cargar recomendaciones personalizadas.');
  updatePlayingTrackHighlight(currentTrack);
}

function pickDiscoveryBuckets(buckets, kind, limit) {
  const lists = (Array.isArray(buckets) ? buckets : []).map(bucket => shuffleList(bucket && bucket[kind]));
  const selected = [];
  const seen = new Set();
  const perArtist = new Map();
  const keyOf = item => {
    if (!item) return '';
    if (kind === 'artists') return item.id ? String(item.id) : '';
    if (kind === 'tracks') return item.uri ? String(item.uri) : '';
    return item.id ? String(item.id) : '';
  };
  const artistKey = item => {
    if (kind === 'artists') return item && item.id ? String(item.id) : '';
    const artists = item && Array.isArray(item.artists) ? item.artists : [];
    const first = artists.find(artist => artist && (artist.id || artist.name));
    if (!first) return '';
    return first.id ? String(first.id) : normalizeSearchText(first.name).trim();
  };
  const maxPerArtist = kind === 'tracks' ? 2 : 1;
  let advanced = true;
  while (selected.length < limit && advanced) {
    advanced = false;
    for (const list of lists) {
      while (list.length && selected.length < limit) {
        const item = list.shift();
        const key = keyOf(item);
        if (!key || seen.has(key)) continue;
        const artist = artistKey(item);
        if (kind !== 'artists' && artist && (perArtist.get(artist) || 0) >= maxPerArtist) continue;
        seen.add(key);
        if (kind !== 'artists' && artist) perArtist.set(artist, (perArtist.get(artist) || 0) + 1);
        selected.push(item);
        advanced = true;
        break;
      }
      if (selected.length >= limit) break;
    }
  }
  return selected;
}

function discoveryQueriesForGenre(genre) {
  const clean = String(genre || '').replace(/"/g, '').trim();
  if (!clean) return [];
  const lower = clean.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const roots = [
    'reggaeton', 'reggae', 'salsa', 'bachata', 'cumbia', 'merengue', 'bolero', 'vallenato',
    'rock', 'pop', 'latin', 'electronic', 'electronica', 'dance', 'jazz', 'blues', 'hip hop',
    'rap', 'r&b', 'soul', 'funk', 'metal', 'punk', 'country', 'folk', 'indie', 'alternative',
    'classical', 'clasica', 'house', 'techno', 'trap', 'banda', 'corrido', 'k-pop', 'j-pop',
    'afrobeats', 'amapiano', 'disco', 'grunge', 'ska', 'gospel', 'orquesta', 'trova', 'flamenco', 'tango'
  ];
  const root = roots.find(item => lower === item || lower.startsWith(item + ' ') || lower.includes(' ' + item + ' ') || lower.endsWith(' ' + item)) || '';
  const queries = ['genre:"' + clean + '"'];
  if (root && root !== lower) queries.push('genre:"' + root + '"');
  queries.push(clean);
  return queries.filter((query, index) => queries.indexOf(query) === index);
}

function collectDiscoveryData(data, bucket, profile) {
  if (!data || !bucket) return;
  ((data.artists && data.artists.items) || []).forEach(artist => {
    if (!artist || !artist.id || isKnownRecoArtist(artist, profile)) return;
    bucket.artists.push(artist);
  });
  ((data.tracks && data.tracks.items) || []).forEach(track => {
    if (!track || !track.uri || isKnownRecoTrack(track, profile)) return;
    if (track.album && (isLiveAlbum(track.album) || isKnownRecoAlbum(track.album, profile))) return;
    bucket.tracks.push(track);
  });
  ((data.albums && data.albums.items) || []).forEach(album => {
    if (!album || !album.id || isLiveAlbum(album) || isKnownRecoAlbum(album, profile)) return;
    bucket.albums.push(album);
  });
}

async function searchDailyGenreDiscovery(genres, market, profile) {
  const list = (Array.isArray(genres) ? genres : []).slice(0, 3);
  const buckets = list.map(() => ({ artists: [], tracks: [], albums: [] }));
  if (!list.length) return buckets;
  const suffix = '&type=artist,track,album&limit=10&market=' + encodeURIComponent(market);
  let quotaBlocked = false;
  await Promise.all(list.map(async (genre, index) => {
    const bucket = buckets[index];
    const queries = discoveryQueriesForGenre(genre);
    for (const query of queries) {
      if (quotaBlocked) break;
      let hitLimit = false;
      const data = await settleWithin(
        api('/v1/search?q=' + encodeURIComponent(query) + suffix, { attempts: 1 }).catch(error => {
          if (isRateLimitError(error)) hitLimit = true;
          throw error;
        }),
        4500,
        null
      );
      if (hitLimit) {
        quotaBlocked = true;
        break;
      }
      collectDiscoveryData(data, bucket, profile);
      if (bucket.artists.length && bucket.tracks.length && bucket.albums.length) break;
    }
  }));
  return buckets;
}

async function fillHomeRecommendations(body, topArtists, topTracks, token, options = {}) {
  const offline = !!options.offline;
  const recentItems = Array.isArray(options.recentItems) ? options.recentItems : [];
  const shortTermArtists = (Array.isArray(options.shortTermArtists) ? options.shortTermArtists : [])
    .filter(artist => artist && artist.id);
  const allTopArtists = (Array.isArray(topArtists) ? topArtists : []).filter(artist => artist && artist.id);
  const market = (currentUser && currentUser.country) || 'US';

  const localRecentTracks = getRecentTracks();
  showHomeMessage(body, 'Buscando música nueva según tus últimas canciones…');
  if (offline && !recentItems.length && !allTopArtists.length && !shortTermArtists.length && !localRecentTracks.length) {
    showHomeMessage(body, 'Necesitas conexión con Spotify para descubrir música nueva.');
    return;
  }

  const profile = buildHomeTasteProfile(topTracks, recentItems);
  allTopArtists.forEach(artist => addKnownRecoArtist(artist, profile));
  shortTermArtists.forEach(artist => addKnownRecoArtist(artist, profile));
  const genreMap = new Map();
  const nameGenreMap = new Map();
  const artistGenreCache = readArtistGenreCache();
  Object.keys(artistGenreCache.names).forEach(nameKey => {
    const genres = normalizedGenres(artistGenreCache.names[nameKey]);
    if (genres.length) nameGenreMap.set(nameKey, genres);
  });
  const learnedGenres = new Map();
  const rememberGenres = artist => {
    if (!artist || !artist.id) return;
    const id = String(artist.id);
    const name = normalizeSearchText(artist.name).trim();
    let genres = normalizedGenres(artist.genres);
    if (!genres.length) genres = cachedArtistGenres(artist, artistGenreCache);
    if (!genres.length) return;
    if (!genreMap.has(id) || !genreMap.get(id).length) genreMap.set(id, genres);
    if (name && !nameGenreMap.has(name)) nameGenreMap.set(name, genres);
    if (!learnedGenres.has(id)) learnedGenres.set(id, { id: id, name: artist.name || '', genres: genres });
  };
  allTopArtists.forEach(rememberGenres);
  shortTermArtists.forEach(rememberGenres);
  recentItems.forEach(item => {
    const artists = item && item.track && Array.isArray(item.track.artists) ? item.track.artists : [];
    artists.forEach(rememberGenres);
  });
  localRecentTracks.forEach(track => {
    const artists = track && Array.isArray(track.artists) ? track.artists : [];
    artists.forEach(rememberGenres);
  });

  const missingArtistIds = [];
  const seenMissing = new Set();
  const collectMissingArtists = track => {
    const artists = track && Array.isArray(track.artists) ? track.artists : [];
    artists.forEach(artist => {
      if (!artist || !artist.id) return;
      const id = String(artist.id);
      if (genreMap.has(id) || seenMissing.has(id)) return;
      seenMissing.add(id);
      missingArtistIds.push(id);
    });
  };
  listListenedEntries(recentItems, localRecentTracks).slice(0, 3).forEach(entry => collectMissingArtists(entry.track));
  if (missingArtistIds.length && !isApiQuotaBlocked() && token === homeViewToken && body.isConnected) {
    const requested = missingArtistIds.slice(0, 6);
    const data = await settleWithin(
      api('/v1/artists?ids=' + requested.map(id => encodeURIComponent(id)).join(','), { attempts: 1 }),
      2500,
      null
    );
    ((data && data.artists) || []).forEach(artist => {
      if (!artist || !artist.id) return;
      rememberGenres(artist);
      addKnownRecoArtist(artist, profile);
    });
  }
  if (token !== homeViewToken || !body.isConnected) return;
  saveArtistGenreCache(Array.from(learnedGenres.values()));

  const dailyProfile = latestListeningGenres(
    recentItems,
    localRecentTracks,
    allTopArtists,
    shortTermArtists,
    genreMap,
    nameGenreMap,
    3
  );
  const genres = dailyProfile.genres.length ? dailyProfile.genres : FALLBACK_DISCOVERY_GENRES.slice(0, 3);

  const buckets = await settleWithin(
    searchDailyGenreDiscovery(genres, market, profile),
    5000,
    genres.map(() => ({ artists: [], tracks: [], albums: [] }))
  );
  if (token !== homeViewToken || !body.isConnected) return;

  let tracks = pickDiscoveryBuckets(buckets, 'tracks', 12).filter(track =>
    !isKnownRecoTrack(track, profile)
    && !(track.album && (isLiveAlbum(track.album) || isKnownRecoAlbum(track.album, profile)))
  ).slice(0, 12);
  let albums = pickDiscoveryBuckets(buckets, 'albums', 10).filter(album =>
    !isLiveAlbum(album)
    && !isKnownRecoAlbum(album, profile)
  ).slice(0, 10);
  let artists = pickDiscoveryBuckets(buckets, 'artists', 10).filter(artist =>
    !isKnownRecoArtist(artist, profile)
  ).slice(0, 10);
  let usingSaved = false;
  let saved = null;
  if (!tracks.length && !albums.length && !artists.length) {
    saved = readHomeRecoCache();
    if (saved) {
      const savedTracks = (Array.isArray(saved.tracks) ? saved.tracks : []).filter(track =>
        track && !isKnownRecoTrack(track, profile)
        && !(track.album && (isLiveAlbum(track.album) || isKnownRecoAlbum(track.album, profile)))
      ).slice(0, 12);
      const savedAlbums = (Array.isArray(saved.albums) ? saved.albums : []).filter(album =>
        album && !isLiveAlbum(album)
        && !isKnownRecoAlbum(album, profile)
      ).slice(0, 10);
      const savedArtists = (Array.isArray(saved.artists) ? saved.artists : []).filter(artist =>
        artist && !isKnownRecoArtist(artist, profile)
      ).slice(0, 10);
      if (savedTracks.length || savedAlbums.length || savedArtists.length) {
        tracks = savedTracks;
        albums = savedAlbums;
        artists = savedArtists;
        usingSaved = true;
      }
    }
  }
  if (!tracks.length && !albums.length && !artists.length) {
    showHomeMessage(body, 'No encontramos música nueva para ti en este momento. Vuelve a intentarlo más tarde.');
    return;
  }

  const noteGenres = usingSaved && Array.isArray(saved.genres) && saved.genres.length ? saved.genres : genres;
  const noteSource = usingSaved ? saved.source : dailyProfile.source;
  const genreLabel = noteGenres.join(', ');
  const genreNote = (noteSource === 'latest'
    ? 'Últimas 3 canciones: '
    : 'Géneros para ti: ') + genreLabel;
  if (!usingSaved) {
    writeHomeRecoCache({
      genres: genres,
      source: dailyProfile.source,
      tracks: tracks,
      albums: albums,
      artists: artists
    });
  }
  renderHomeRecommendations(body, {
    tracks,
    trackNote: 'Canciones' + (usingSaved ? ' guardadas' : ' nuevas') + ' · ' + genreNote,
    albums,
    albumNote: 'Álbumes' + (usingSaved ? ' guardados' : ' nuevos') + ' · ' + genreNote,
    artists,
    artistNote: 'Artistas' + (usingSaved ? ' guardados' : ' nuevos') + ' · ' + genreNote
  });
}

async function loadHome() {
  if (typeof hideAIView === 'function') hideAIView();
  document.body.classList.remove('ai-mode');
  const aiLayout = document.getElementById('app-screen');
  if (aiLayout) aiLayout.classList.remove('ai-mode');
  const aiView = document.getElementById('ai-view'); if (aiView) aiView.hidden = true;
  const tracksPanel = document.getElementById('tracks'); if (tracksPanel) { tracksPanel.hidden = false; tracksPanel.style.display = ''; }
  const spotifySidebar = document.getElementById('spotify-sidebar'); if (spotifySidebar) spotifySidebar.hidden = false;
  const aiSidebar = document.getElementById('ai-sidebar'); if (aiSidebar) aiSidebar.hidden = true;
  const token = ++homeViewToken;
  artistViewToken += 1;
  setHomeActive(true);
  document.querySelectorAll('.playlist-card.active').forEach(card => card.classList.remove('active'));
  currentContext = null;
  currentPlaylistTracks = null;
  currentPlaylistTrackIds = new Set();
  resetSearchField();
  document.getElementById('playlist-title').textContent = 'Spotify';
  const container = document.getElementById('tracks');
  container.innerHTML = '';
  const home = document.createElement('div');
  home.className = 'home';
  home.appendChild(createHomeHero());
  container.appendChild(home);

  const playlistsSection = createHomeSection('Tus playlists recientes', 'Vuelve a lo que estabas escuchando');
  const recentPlaylists = getRecentPlaylists();
  if (recentPlaylists.length) {
    recentPlaylists.forEach(playlist => {
      const count = playlist.tracks && Number(playlist.tracks.total);
      playlistsSection.body.appendChild(createHomeMediaCard({
        name: playlist.name || 'Playlist',
        images: playlist.images || [],
        subtitle: count ? count + ' canciones' : 'Playlist',
        badge: 'Playlist',
        className: 'home-media-card--playlist',
        title: 'Abrir ' + (playlist.name || 'playlist'),
        onClick: () => loadTracks(playlist)
      }));
    });
  } else {
    showHomeMessage(playlistsSection.body, 'Abre una playlist y aparecerá aquí.');
  }
  home.appendChild(playlistsSection.section);

  const canPersonalize = typeof hasScope === 'function'
    && hasScope('user-top-read')
    && hasScope('user-read-recently-played');
  if (!canPersonalize) {
    home.appendChild(createHomeScopeNotice());
  }

  const mixSection = createHomeSection('Tus mixes más escuchados', 'Según tus artistas top');
  const recentSection = createHomeSection('Recientes', 'Últimas canciones reproducidas');
  const stationSection = createHomeSection('Emisoras recomendadas', 'Radios basadas en tus gustos');
  const recoSection = createHomeSection('Recomendado para ti', 'Canciones, álbumes y artistas', 'home-reco');
  home.append(mixSection.section, recentSection.section, stationSection.section, recoSection.section);

  if (!canPersonalize) {
    fillHomeMixes(mixSection.body, []);
    fillHomeRecent(recentSection.body, []);
    showHomeMessage(stationSection.body, 'Reconecta tu cuenta para ver emisoras personalizadas.');
    showHomeMessage(recoSection.body, 'Reconecta tu cuenta para ver recomendaciones personalizadas.');
    return;
  }

  mixSection.body.textContent = 'Cargando mixes…';
  recentSection.body.textContent = 'Cargando recientes…';
  stationSection.body.textContent = 'Cargando emisoras…';
  recoSection.body.textContent = 'Cargando recomendaciones…';

  const results = await Promise.allSettled([
    api('/v1/me/top/artists?limit=50&time_range=medium_term', { attempts: 1 }),
    api('/v1/me/top/tracks?limit=50&time_range=medium_term', { attempts: 1 }),
    api('/v1/me/player/recently-played?limit=50', { attempts: 1 }),
    api('/v1/me/top/artists?limit=50&time_range=short_term', { attempts: 1 })
  ]);
  if (token !== homeViewToken || !home.isConnected) return;

  let topArtists = results[0].status === 'fulfilled' && results[0].value ? results[0].value.items || [] : [];
  let topTracks = results[1].status === 'fulfilled' && results[1].value ? results[1].value.items || [] : [];
  let recentItems = results[2].status === 'fulfilled' && results[2].value ? results[2].value.items || [] : [];
  let shortTermArtists = results[3].status === 'fulfilled' && results[3].value ? results[3].value.items || [] : [];

  const parsedCache = cacheGet(HOME_CACHE_KEY, null);
  const previousCache = parsedCache && parsedCache.ts ? parsedCache : null;
  const gotFreshData = topArtists.length || topTracks.length || recentItems.length || shortTermArtists.length;
  let usingCache = false;

  if (gotFreshData) {
    if (previousCache) {
      if (!topArtists.length) topArtists = previousCache.topArtists || [];
      if (!topTracks.length) topTracks = previousCache.topTracks || [];
      if (!recentItems.length) recentItems = previousCache.recentItems || [];
      if (!shortTermArtists.length) shortTermArtists = previousCache.shortTermArtists || [];
    }
    cacheSet(HOME_CACHE_KEY, {
      ts: Date.now(),
      topArtists,
      topTracks,
      recentItems,
      shortTermArtists
    });
  } else if (previousCache) {
    topArtists = previousCache.topArtists || [];
    topTracks = previousCache.topTracks || [];
    recentItems = previousCache.recentItems || [];
    shortTermArtists = previousCache.shortTermArtists || [];
    usingCache = true;
  }

  const failed = results.filter(result => result.status === 'rejected');
  if (failed.length && failed.some(result => isForbidden(result.reason))) {
    home.insertBefore(createHomeScopeNotice(), mixSection.section);
  } else if (failed.length === results.length && !usingCache) {
    const notice = document.createElement('div');
    notice.className = 'offline-notice';
    notice.textContent = 'No se pudieron cargar las recomendaciones. Revisa tu conexión y pulsa el botón de Inicio otra vez.';
    home.insertBefore(notice, mixSection.section);
  }

  fillHomeMixes(mixSection.body, topArtists);
  fillHomeRecent(recentSection.body, recentItems);
  fillHomeStations(stationSection.body, topArtists);
  fillHomeRecommendations(recoSection.body, topArtists, topTracks, token, {
    offline: usingCache,
    recentItems,
    shortTermArtists
  });
}

function createArtistBlock(title, note, content) {
  const block = document.createElement('section');
  block.className = 'artist-block';
  const head = document.createElement('div');
  head.className = 'artist-block-head';
  const heading = document.createElement('h3');
  heading.textContent = title;
  head.appendChild(heading);
  if (note) {
    const label = document.createElement('span');
    label.className = 'artist-block-note';
    label.textContent = note;
    head.appendChild(label);
  }
  block.append(head, content);
  return block;
}

function createConcertLinks(artist) {
  const grid = document.createElement('div');
  grid.className = 'concert-links';
  const name = artist.name || '';
  const links = [
    {
      title: 'Bandsintown',
      note: 'Fechas y entradas',
      url: 'https://www.bandsintown.com/search?q=' + encodeURIComponent(name)
    },
    {
      title: 'Songkick',
      note: 'Conciertos cerca de ti',
      url: 'https://www.songkick.com/search?query=' + encodeURIComponent(name)
    },
    {
      title: 'YouTube en vivo',
      note: 'Presentaciones y conciertos',
      url: 'https://www.youtube.com/results?search_query=' + encodeURIComponent(name + ' concierto en vivo')
    }
  ];
  links.forEach(item => {
    const link = document.createElement('a');
    link.className = 'concert-link';
    link.href = item.url;
    link.target = '_blank';
    link.rel = 'noopener';
    const title = document.createElement('strong');
    title.textContent = item.title;
    const note = document.createElement('span');
    note.textContent = item.note;
    const arrow = document.createElement('span');
    arrow.className = 'concert-arrow';
    arrow.textContent = '↗';
    link.append(title, note, arrow);
    grid.appendChild(link);
  });
  return grid;
}

async function loadArtistRecommendations(artist, target, options = {}) {
  const compact = !!options.compact;
  const token = ++artistViewToken;
  target.innerHTML = '';
  let hero = createArtistHero(artist, []);
  target.appendChild(hero);

  const loadingTracks = document.createElement('p');
  loadingTracks.className = 'artist-loading';
  loadingTracks.textContent = 'Cargando canciones populares…';
  target.appendChild(createArtistBlock('Populares', 'Las más escuchadas por todos los oyentes', loadingTracks));

  const albumsBody = document.createElement('div');
  albumsBody.className = 'artist-albums-body';
  const loadingAlbums = document.createElement('p');
  loadingAlbums.className = 'artist-loading';
  loadingAlbums.textContent = 'Cargando álbumes…';
  albumsBody.appendChild(loadingAlbums);
  target.appendChild(createArtistBlock('Álbumes recomendados', 'Discografía y lanzamientos', albumsBody));

  const liveContent = document.createElement('div');
  liveContent.className = 'artist-live-content';
  const concertTitle = document.createElement('h4');
  concertTitle.className = 'artist-live-title';
  concertTitle.textContent = 'Buscar conciertos y presentaciones';
  const concertNote = document.createElement('p');
  concertNote.className = 'artist-live-note';
  concertNote.textContent = 'Las fechas y entradas se abren en servicios externos.';
  liveContent.append(concertTitle, concertNote, createConcertLinks(artist));
  target.appendChild(createArtistBlock('En vivo', 'Conciertos y directos', liveContent));

  const market = (currentUser && currentUser.country) || 'US';
  const desiredTracks = compact ? 10 : 15;
  const desiredAlbums = 5;
  const tracksTask = settleWithin(loadArtistTopTracks(artist, market, desiredTracks), 6000, []);
  const albumsTask = settleWithin(loadArtistAlbums(artist, market, 12), 13000, []);

  const topTracks = await tracksTask;
  if (!target.isConnected || token !== artistViewToken) return;
  const tracks = Array.isArray(topTracks) ? topTracks : [];
  const gotArtistImages = applyEmbedArtistImages(artist);
  if (tracks.length) {
    const newHero = createArtistHero(artist, tracks);
    if (hero.isConnected) hero.replaceWith(newHero);
    else target.prepend(newHero);
    hero = newHero;
    const grid = document.createElement('div');
    grid.className = 'artist-track-grid';
    const uris = tracks.map(track => track.uri).filter(Boolean);
    tracks.slice(0, desiredTracks).forEach((track, index) => {
      grid.appendChild(createArtistTrackCard(track, uris, index));
    });
    loadingTracks.replaceWith(grid);
  } else {
    loadingTracks.textContent = 'No se pudieron cargar canciones populares en este momento.';
    if (gotArtistImages) {
      const newHero = createArtistHero(artist, []);
      if (hero.isConnected) hero.replaceWith(newHero);
      hero = newHero;
    }
  }

  const albumItems = await albumsTask;
  if (!target.isConnected || token !== artistViewToken) return;
  const albumMap = new Map();
  (Array.isArray(albumItems) ? albumItems : []).forEach(album => {
    if (album && album.id) albumMap.set(album.id, album);
  });
  tracks.forEach(track => {
    if (track && track.album && track.album.id && !albumMap.has(track.album.id)) {
      albumMap.set(track.album.id, track.album);
    }
  });
  const allAlbums = Array.from(albumMap.values());
  const liveAlbums = allAlbums.filter(isLiveAlbum);
  const recommendedAlbums = allAlbums.filter(album => !isLiveAlbum(album));
  if (recommendedAlbums.length) {
    albumsBody.innerHTML = '';
    albumsBody.appendChild(createAlbumGrid(recommendedAlbums, desiredAlbums));
  } else {
    albumsBody.innerHTML = '';
    const note = document.createElement('p');
    note.className = 'artist-loading';
    note.textContent = 'No se pudieron cargar álbumes en este momento.';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'small ghost';
    retry.textContent = 'Reintentar álbumes';
    retry.addEventListener('click', () => {
      if (compact) loadArtistRecommendations(artist, target, { compact: true });
      else loadArtistPage(artist);
    });
    albumsBody.append(note, retry);
  }
  if (liveAlbums.length) {
    const liveTitle = document.createElement('h4');
    liveTitle.className = 'artist-live-title';
    liveTitle.textContent = 'Álbumes en vivo';
    liveContent.prepend(liveTitle, createAlbumGrid(liveAlbums, 5));
  }
  updatePlayingTrackHighlight(currentTrack);
}

async function loadArtistPage(artist) {
  if (!artist || !artist.id) return;
  homeViewToken += 1;
  setHomeActive(false);
  currentContext = null;
  document.getElementById('playlist-title').textContent = artist.name || 'Artista';
  const container = document.getElementById('tracks');
  await loadArtistRecommendations(artist, container, { compact: false });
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

function createTrackRow(track, index, onPlay, actionLabel = 'Reproducir', options = {}) {
  const row = document.createElement('div');
  row.className = 'track';
  row.dataset.trackUri = trackUriOf(track);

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
  setImageSource(art, images.length ? images[images.length - 1].url : NO_IMAGE_PLACEHOLDER);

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

  const membership = document.createElement('span');
  membership.className = 'track-membership';
  membership.textContent = '✓';
  membership.title = 'Ya está en la playlist seleccionada';
  membership.hidden = !currentPlaylistTrackIds.has(row.dataset.trackUri);

  const duration = document.createElement('span');
  duration.className = 'track-duration';
  duration.textContent = track.duration_ms ? formatTime(track.duration_ms) : '';

  const actions = document.createElement('div');
  actions.className = 'track-actions';
  if (options.showAdd && row.dataset.trackUri.startsWith('spotify:track:')) {
    const addButton = document.createElement('button');
    addButton.type = 'button';
    addButton.className = 'track-add-btn';
    addButton.textContent = '+';
    addButton.title = 'Añadir a una playlist';
    addButton.setAttribute('aria-label', 'Añadir a una playlist');
    addButton.addEventListener('click', event => {
      event.stopPropagation();
      openAddModal(track);
    });
    actions.appendChild(addButton);
  }
  if (options.showRemove && row.dataset.trackUri.startsWith('spotify:track:')) {
    const removeButton = document.createElement('button');
    removeButton.type = 'button';
    removeButton.className = 'track-remove-btn';
    removeButton.textContent = '−';
    removeButton.title = 'Quitar de la playlist seleccionada';
    removeButton.setAttribute('aria-label', 'Quitar de la playlist seleccionada');
    removeButton.hidden = !currentPlaylistTrackIds.has(row.dataset.trackUri);
    removeButton.addEventListener('click', event => {
      event.stopPropagation();
      removeTrackFromPlaylist(currentPlaylist, track);
    });
    actions.appendChild(removeButton);
  }

  row.append(number, artButton, info, membership, duration, actions);
  makeSurfacePlayable(row, onPlay, actionLabel + ' ' + (track.name || ''));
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
      if (!state.paused) markListeningActivity();
      if (repeatState === 'track') handleTrackRepeat(state);
    }
  } catch (error) {}
}

function isPlaylistViewActive() {
  return Boolean(
    currentPlaylist &&
    Array.isArray(currentPlaylistTracks) &&
    currentContext === currentPlaylist.uri
  );
}

function matchesPlaylistQuery(track, needle) {
  if (!needle) return true;
  const artistNames = (track.artists || []).map(artist => artist.name).join(' ');
  const albumName = (track.album && track.album.name) || '';
  const haystack = normalizeSearchText(track.name + ' ' + artistNames + ' ' + albumName);
  return haystack.includes(needle);
}

function renderFilteredPlaylist(tracks) {
  const container = document.getElementById('tracks');
  if (!container) return;
  container.innerHTML = '';
  if (!tracks.length) {
    container.appendChild(document.createTextNode('No hay coincidencias en esta playlist.'));
    return;
  }
  const trackUris = tracks.map(track => track.uri);
  tracks.forEach((track, index) => {
    container.appendChild(createTrackRow(
      track,
      index + 1,
      () => playUris(trackUris, false, index, currentPlaylist.uri),
      'Reproducir',
      { showRemove: true }
    ));
  });
  updatePlayingTrackHighlight(currentTrack);
}

function applyPlaylistFilter(rawQuery) {
  if (!isPlaylistViewActive()) return;
  const needle = normalizeSearchText(String(rawQuery || '').trim());
  const source = currentPlaylistTracks;
  const filtered = needle ? source.filter(track => matchesPlaylistQuery(track, needle)) : source.slice();
  renderFilteredPlaylist(filtered);
}

function hideSearchSuggestions() {
  const box = document.getElementById('search-suggestions');
  if (!box) return;
  box.hidden = true;
  box.innerHTML = '';
}

function resetSearchField() {
  const input = document.getElementById('search-input');
  if (input) input.value = '';
  hideSearchSuggestions();
}

function showSearchSuggestions(items, onPick) {
  const box = document.getElementById('search-suggestions');
  if (!box) return;
  box.innerHTML = '';
  if (!items.length) {
    box.hidden = true;
    return;
  }
  items.forEach(item => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'search-suggestion';
    const name = document.createElement('span');
    name.className = 'ss-name';
    name.textContent = item.name;
    const sub = document.createElement('span');
    sub.className = 'ss-sub';
    sub.textContent = item.sub || '';
    button.append(name, sub);
    button.addEventListener('mousedown', event => event.preventDefault());
    button.addEventListener('click', () => onPick(item));
    box.appendChild(button);
  });
  box.hidden = false;
}

function showPlaylistSuggestions(rawQuery) {
  if (!isPlaylistViewActive()) return;
  const needle = normalizeSearchText(String(rawQuery || '').trim());
  if (!needle) {
    hideSearchSuggestions();
    return;
  }
  const matches = currentPlaylistTracks.filter(track => matchesPlaylistQuery(track, needle)).slice(0, 8);
  const items = matches.map(track => ({
    name: track.name,
    sub: (track.artists || []).map(artist => artist.name).join(', ') || 'En esta playlist'
  }));
  showSearchSuggestions(items, item => {
    const input = document.getElementById('search-input');
    if (input) input.value = item.name;
    applyPlaylistFilter(item.name);
    hideSearchSuggestions();
  });
}

async function fetchGlobalSuggestions(query) {
  const token = ++searchSuggestToken;
  try {
    const data = await api('/v1/search?q=' + encodeURIComponent(query) + '&type=track,artist,album&limit=5');
    if (token !== searchSuggestToken || isPlaylistViewActive()) return;
    const items = [];
    (data.tracks && data.tracks.items || []).forEach(track => {
      items.push({
        kind: 'track',
        name: track.name,
        sub: (track.artists || []).map(artist => artist.name).join(', ')
      });
    });
    (data.artists && data.artists.items || []).forEach(artist => {
      items.push({ kind: 'artist', name: artist.name, sub: 'Artista' });
    });
    (data.albums && data.albums.items || []).forEach(album => {
      items.push({
        kind: 'album',
        name: album.name,
        sub: 'Álbum · ' + (album.artists || []).map(artist => artist.name).join(', ')
      });
    });
    if (!items.length) {
      hideSearchSuggestions();
      return;
    }
    showSearchSuggestions(items.slice(0, 8), item => {
      const input = document.getElementById('search-input');
      if (input) input.value = item.name;
      hideSearchSuggestions();
      searchTracks();
    });
  } catch (error) {
    if (token === searchSuggestToken) hideSearchSuggestions();
  }
}

function handleSearchInput() {
  const input = document.getElementById('search-input');
  if (!input) return;
  const value = input.value;
  const trimmed = value.trim();
  clearTimeout(searchDebounceTimer);
  if (isPlaylistViewActive()) {
    searchDebounceTimer = setTimeout(() => {
      applyPlaylistFilter(trimmed);
      showPlaylistSuggestions(trimmed);
    }, 80);
    return;
  }
  if (trimmed.length < 2) {
    hideSearchSuggestions();
    return;
  }
  searchDebounceTimer = setTimeout(() => fetchGlobalSuggestions(trimmed), 300);
}

async function searchTracks() {
  clearTimeout(searchDebounceTimer);
  searchSuggestToken += 1;
  const query = document.getElementById('search-input').value.trim();
  if (!query) return;
  if (isPlaylistViewActive()) {
    applyPlaylistFilter(query);
    hideSearchSuggestions();
    return;
  }
  artistViewToken += 1;
  homeViewToken += 1;
  setHomeActive(false);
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
      const trackUris = tracks.map(track => track.uri).filter(Boolean);
      tracks.forEach((track, index) => {
        container.appendChild(createTrackRow(
          track,
          index + 1,
          () => playUris(trackUris, false, index),
          'Reproducir',
          { showAdd: true, showRemove: true }
        ));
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
        }, index + 1, () => loadAlbum(album), 'Ver canciones del álbum'));
      });
    }
    if (artists.length) {
      container.appendChild(createSection('Artistas'));
      artists.forEach((artist, index) => {
        const row = createTrackRow({ name: artist.name, uri: artist.uri }, index + 1, () => {
          loadArtistPage(artist);
        }, 'Ver populares');
        const info = row.querySelector('.track-info-row small');
        if (info) info.textContent = 'Artista';
        container.appendChild(row);
      });

      const needle = normalizeSearchText(query);
      const topArtist = artists.find(artist => {
        const name = normalizeSearchText(artist.name);
        return needle.length >= 2 && (name === needle || name.includes(needle) || needle.includes(name));
      });
      if (topArtist) {
        const spotlight = document.createElement('div');
        spotlight.className = 'artist-spotlight';
        container.insertBefore(spotlight, container.firstChild);
        loadArtistRecommendations(topArtist, spotlight, { compact: true });
      }
    }
    updatePlayingTrackHighlight(currentTrack);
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
    showRetryNotice(container, 'No se pudo buscar ahora: ' + error.message, searchTracks);
    if (!found.length) {
      container.appendChild(document.createTextNode('No hay resultados guardados para mostrar.'));
      return;
    }
    container.appendChild(createSection('Canciones guardadas'));
    const foundTracks = found.slice(0, 100);
    const foundUris = foundTracks.map(track => track.uri).filter(Boolean);
    foundTracks.forEach((track, index) => {
      container.appendChild(createTrackRow(
        track,
        index + 1,
        () => playUris(foundUris, false, index),
        'Reproducir',
        { showRemove: true }
      ));
    });
    updatePlayingTrackHighlight(currentTrack);
  }
}

// Chrome necesita que el audio se active dentro de un gesto del usuario; si no,
// la primera canción puede tardar (o quedar en silencio) por la política de
// autoplay. Lo llamamos al empezar a reproducir.
function activatePlayerAudio() {
  try {
    if (player && typeof player.activateElement === 'function') player.activateElement();
  } catch (error) {}
}

// Volumen real aplicado al reproductor. currentVolume es el volumen objetivo
// elegido por el usuario.
let effectiveVolume = 0.8;

function setPlayerVolume(value) {
  const v = Math.max(0, Math.min(1, value));
  effectiveVolume = v;
  if (player) {
    try { player.setVolume(v); } catch (error) {}
  }
}

// El aleatorio lo maneja Spotify (su propio shuffle). Así siempre funciona,
// incluso en listas enormes, y cambiar de aleatorio no corta la canción actual.
// Como puede tardar un instante en aplicarse, el botón muestra un indicador
// girando hasta confirmar el estado real con Spotify.
let shuffleBusy = false; // hay un cambio de aleatorio pendiente de confirmar

// Pide a Spotify que active o desactive su propia mezcla. Es de "dispara y
// olvida": se usa al empezar a reproducir para respetar la preferencia actual.
function applyServerShuffle() {
  if (!deviceId) return Promise.resolve();
  const url = '/v1/me/player/shuffle?state=' + shuffleState + '&device_id=' + encodeURIComponent(deviceId);
  return api(url, { method: 'PUT', attempts: 2 }).catch(() => {});
}

// Activa/desactiva el aleatorio y comprueba que Spotify lo aplicó. Si el
// estado tarda en aparecer o hay otro dispositivo activo, reintenta; si el
// cambio fue aceptado pero no se puede confirmar, lo damos por aplicado para
// que el botón nunca se quede atascado.
async function confirmShuffle(target) {
  if (!deviceId) return false;
  const url = '/v1/me/player/shuffle?state=' + target + '&device_id=' + encodeURIComponent(deviceId);
  const activateDevice = () => api('/v1/me/player', {
    method: 'PUT',
    body: JSON.stringify({ device_ids: [deviceId], play: false }),
    attempts: 1
  }).catch(() => {});
  const deadline = Date.now() + 3200;
  let lastPutOk = false;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    lastPutOk = false;
    try {
      await api(url, { method: 'PUT', attempts: 1 });
      lastPutOk = true;
    } catch (error) {}
    await sleep(180);
    let data = null;
    try {
      data = await api('/v1/me/player', { bypassCache: true });
    } catch (error) {}
    const current = data && typeof data.shuffle_state === 'boolean' ? data.shuffle_state : null;
    if (current === target) return true;
    // Sin estado que leer (no hay reproducción) aceptamos si el PUT fue bien.
    if (current === null && lastPutOk) return true;
    // Si el dispositivo activo es otro, el estado leído no es el nuestro:
    // nos volvemos a poner como dispositivo activo y reintentamos.
    if (data && data.device && data.device.id && data.device.id !== deviceId) {
      await activateDevice();
    } else if (!lastPutOk) {
      await activateDevice();
    }
    if (Date.now() >= deadline) return lastPutOk;
    await sleep(170);
  }
  return lastPutOk;
}

// Lee el estado real del aleatorio desde Spotify y lo refleja en la interfaz.
async function syncShuffleFromServer() {
  try {
    const data = await api('/v1/me/player', { bypassCache: true });
    if (data && typeof data.shuffle_state === 'boolean' && !shuffleBusy) {
      shuffleState = data.shuffle_state;
      updatePlaybackButtons();
      renderMiniPlayer();
    }
  } catch (error) {}
}

// Reproduce un contexto (lista/álbum) directamente, sin enviar la lista entera.
// Se usa cuando la lista es demasiado grande para mandarla como URIs.
async function playContextFallback(contextUri, trackUri, quiet = false) {
  if (!deviceId) {
    if (!quiet) setDeviceInfo('El reproductor aún no está listo.');
    return false;
  }
  activatePlayerAudio();
  const body = { context_uri: contextUri };
  if (trackUri) body.offset = { uri: trackUri };
  try {
    await api('/v1/me/player/play?device_id=' + encodeURIComponent(deviceId), {
      method: 'PUT',
      body: JSON.stringify(body)
    });
    if (trackUri) updatePlayingTrackHighlight({ uri: trackUri });
    return true;
  } catch (error) {
    if (!quiet) {
      setDeviceInfo('No se pudo iniciar aquí. Abre Spotify en el móvil, elige "Spotify Web" y vuelve a intentar.');
    }
    return false;
  }
}

// Envía al reproductor una lista de URIs en el orden indicado.
async function sendQueuePlaylist(orderUris, offset, positionMs, quiet = false, opts = {}) {
  if (!deviceId) {
    if (!quiet) setDeviceInfo('El reproductor aún no está listo.');
    return false;
  }
  if (opts.activate !== false) activatePlayerAudio();
  const body = { uris: orderUris };
  if (offset > 0) body.offset = { position: offset };
  if (positionMs > 0) body.position_ms = positionMs;
  try {
    await api('/v1/me/player/play?device_id=' + encodeURIComponent(deviceId), {
      method: 'PUT',
      body: JSON.stringify(body),
      attempts: opts.attempts || 3
    });
    return true;
  } catch (error) {
    if (!quiet) {
      setDeviceInfo('No se pudo iniciar aquí. Abre Spotify en el móvil, elige "Spotify Web" y vuelve a intentar.');
    }
    return false;
  }
}

// Empieza a reproducir una lista. Si tenemos el contexto real (lista/álbum)
// lo reproducimos por contexto: Spotify maneja la cola, su shuffle funciona
// siempre y no hay límite de tamaño. Para listas sueltas (búsqueda, top) o si
// el contexto falla, enviamos las URIs.
async function playUris(uris, quiet = false, startIndex = 0, contextUri = null) {
  const list = (Array.isArray(uris) ? uris : []).filter(Boolean);
  if (!list.length) return false;
  const idx = Math.max(0, Math.min(startIndex, list.length - 1));
  activatePlayerAudio();
  if (contextUri) {
    const started = await playContextFallback(contextUri, list[idx], quiet);
    if (started) {
      applyServerShuffle();
      return true;
    }
  }
  const ok = await sendQueuePlaylist(list, idx, 0, quiet);
  if (ok) {
    updatePlayingTrackHighlight({ uri: list[idx] });
    applyServerShuffle();
    return true;
  }
  return false;
}

// Activa o quita el aleatorio. Mientras Spotify confirma el cambio, el botón
// muestra un indicador girando; cuando termina queda encendido o apagado fijo.
async function toggleShuffle() {
  if (shuffleBusy) return;
  const target = !shuffleState;
  shuffleBusy = true;
  updatePlaybackButtons();
  renderMiniPlayer();
  let ok = false;
  try {
    ok = await confirmShuffle(target);
  } catch (error) {
    ok = false;
  }
  if (ok) shuffleState = target;
  shuffleBusy = false;
  updatePlaybackButtons();
  renderMiniPlayer();
  if (!ok) setDeviceInfo('No se pudo cambiar el aleatorio. Inténtalo otra vez en un momento.');
}

function goNext() {
  runPlayerActionWithSync(() => player.nextTrack());
}

async function cycleRepeat() {
  const states = ['off', 'track'];
  const next = states[(states.indexOf(repeatState) + 1) % states.length];
  repeatState = next;
  updatePlaybackButtons();
  renderMiniPlayer();
  try {
    const target = deviceId ? '&device_id=' + encodeURIComponent(deviceId) : '';
    await api('/v1/me/player/repeat?state=' + next + target, { method: 'PUT' });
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
    setPlayerVolume(0);
    await player.seek(0);
    if (shouldResume) await player.togglePlay();
    const target = currentVolume;
    let value = 0;
    const timer = setInterval(() => {
      value = Math.min(target, value + Math.max(0.04, target / 6));
      setPlayerVolume(value);
      if (value >= target) clearInterval(timer);
    }, 40);
  } catch (error) {
    setPlayerVolume(currentVolume);
    setDeviceInfo(error.message || 'No se pudo repetir la canción.');
  }
  setTimeout(() => { repeatRestarting = false; }, 600);
}

function updatePlaybackButtons() {
  const shuffleButton = document.getElementById('shuffle-btn');
  shuffleButton.textContent = '\u21C4';
  shuffleButton.classList.toggle('pending', shuffleBusy);
  shuffleButton.classList.toggle('active', shuffleState && !shuffleBusy);
  shuffleButton.setAttribute('aria-label', 'Aleatorio: ' + (shuffleBusy ? 'aplicando' : (shuffleState ? 'sí' : 'no')));

  const repeatButton = document.getElementById('repeat-btn');
  repeatButton.textContent = repeatState === 'track' ? '\u21BB\u00B9' : '\u21BB';
  repeatButton.classList.toggle('active', repeatState === 'track');
  repeatButton.setAttribute('aria-label', 'Repetir: ' + (repeatState === 'track' ? 'canción' : 'no'));

  document.getElementById('play-btn').textContent = currentPaused ? '\u25B6' : '\u275A\u275A';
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
    nexttrack: () => goNext(),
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
  recordRecentTrack(track);
  updatePlayingTrackHighlight(track);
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

const PIP_ICONS = {
  play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.1v13.8a1 1 0 0 0 1.5.9l11-6.9a1 1 0 0 0 0-1.7l-11-6.9A1 1 0 0 0 8 5.1z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4h3.5v16H7zM13.5 4H17v16h-3.5z"/></svg>',
  prev: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 5h2v14H6zM20 5.5v13a.8.8 0 0 1-1.25.66L9.5 12.66a.8.8 0 0 1 0-1.32l9.25-6.5A.8.8 0 0 1 20 5.5z"/></svg>',
  next: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M16 5h2v14h-2zM4 5.5v13a.8.8 0 0 0 1.25.66l9.25-6.5a.8.8 0 0 0 0-1.32L5.25 4.84A.8.8 0 0 0 4 5.5z"/></svg>',
  shuffle: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/></svg>',
  repeat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/></svg>',
  vol: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/></svg>',
  mute: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="m22 9-6 6M16 9l6 6"/></svg>',
  share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><path d="m16 6-4-4-4 4"/><path d="M12 2v13"/></svg>',
  add: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><path d="M12 8v8M8 12h8"/></svg>',
  added: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#1ed760"/><path d="m7.5 12.5 3 3 6-6.5" fill="none" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  expand: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 3H3v6M15 3h6v6M9 21H3v-6M15 21h6v-6"/></svg>'
};

function pipTrackId(track) {
  if (!track) return '';
  return track.id || String(track.uri || '').split(':').pop() || '';
}

function pipTrackUri(track) {
  if (!track) return '';
  return track.uri || 'spotify:track:' + pipTrackId(track);
}

function pipTrackUrl(track) {
  const id = pipTrackId(track);
  return id ? 'https://open.spotify.com/track/' + id : '';
}

function pipTintFrom(url) {
  if (!url) return Promise.resolve(null);
  if (pipTintCache.has(url)) return Promise.resolve(pipTintCache.get(url));
  return new Promise(resolve => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 16;
        canvas.height = 16;
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0, 16, 16);
        const data = context.getImageData(0, 0, 16, 16).data;
        let r = 0;
        let g = 0;
        let b = 0;
        for (let i = 0; i < data.length; i += 4) {
          r += data[i];
          g += data[i + 1];
          b += data[i + 2];
        }
        const count = data.length / 4;
        const shade = 0.62;
        const tint = 'rgb(' + Math.round((r / count) * shade) + ', ' + Math.round((g / count) * shade) + ', ' + Math.round((b / count) * shade) + ')';
        pipTintCache.set(url, tint);
        resolve(tint);
      } catch (error) {
        pipTintCache.set(url, null);
        resolve(null);
      }
    };
    image.onerror = () => {
      pipTintCache.set(url, null);
      resolve(null);
    };
    image.src = url;
  });
}

async function pipCheckSaved(track) {
  const id = pipTrackId(track);
  if (!id) {
    pipSaved = false;
    return;
  }
  try {
    let values;
    try {
      const result = await api('/v1/me/library/contains?uris=' + encodeURIComponent(pipTrackUri(track)), { bypassCache: true });
      values = Array.isArray(result) ? result : [];
    } catch (error) {
      const msg = String((error && error.message) || '');
      if (!/403|404|405|not found/i.test(msg)) throw error;
      const result = await api('/v1/me/tracks/contains?ids=' + encodeURIComponent(id), { bypassCache: true });
      values = Array.isArray(result) ? result : [];
    }
    const first = values[0];
    pipSaved = Boolean(first && (typeof first === 'object' ? first.saved : first));
  } catch (error) {
    pipSaved = false;
  }
}

async function pipToggleSaved() {
  const id = pipTrackId(currentTrack);
  if (!id || pipSavedBusy) return;
  const uri = pipTrackUri(currentTrack);
  const previous = pipSaved;
  const target = !previous;
  pipSaved = target;
  pipSavedBusy = true;
  renderMiniPlayer();
  try {
    try {
      await api('/v1/me/library?uris=' + encodeURIComponent(uri), { method: target ? 'PUT' : 'DELETE' });
    } catch (error) {
      const msg = String((error && error.message) || '');
      if (!/403|404|405|not found/i.test(msg)) throw error;
      await api('/v1/me/tracks', {
        method: target ? 'PUT' : 'DELETE',
        body: JSON.stringify({ ids: [id] })
      });
    }
    showToast(target ? 'Canción guardada en tu biblioteca.' : 'Canción quitada de tu biblioteca.');
  } catch (error) {
    pipSaved = previous;
    const msg = (error && error.message) ? error.message : 'Error desconocido';
    alert('No se pudo actualizar tu biblioteca. ' + msg);
  } finally {
    pipSavedBusy = false;
    renderMiniPlayer();
  }
}

async function pipShareTrack() {
  const url = pipTrackUrl(currentTrack);
  if (!url) {
    alert('No hay una canción para compartir.');
    return;
  }
  try {
    await pipWindow.navigator.clipboard.writeText(url);
    showToast('Enlace de Spotify copiado.');
  } catch (error) {
    try {
      await navigator.clipboard.writeText(url);
      showToast('Enlace de Spotify copiado.');
    } catch (secondError) {
      prompt('Copia este enlace:', url);
    }
  }
}

function pipToggleMute() {
  if (currentVolume > 0) {
    pipVolumeBefore = currentVolume;
    currentVolume = 0;
  } else {
    currentVolume = pipVolumeBefore || 0.8;
  }
  setPlayerVolume(currentVolume);
  syncVolumeControls();
}

function pipRestoreSize() {
  try {
    if (pipWindow && typeof pipWindow.resizeTo === 'function') pipWindow.resizeTo(300, 360);
    if (pipWindow && typeof pipWindow.focus === 'function') pipWindow.focus();
  } catch (error) {}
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
    pipWindow = await window.documentPictureInPicture.requestWindow({ width: 300, height: 360, preferInitialWindowPlacement: true });
  } catch (error) {
    setDeviceInfo('No se pudo abrir el mini reproductor.');
    return;
  }

  const doc = pipWindow.document;
  doc.title = 'Spotify';
  doc.body.innerHTML = `
    <div class="stage" id="pip-stage" title="Doble clic para restaurar el tamaño">
      <div class="veil">
        <div class="controls">
          <button data-act="restoreSize" id="pip-restore" class="restore-btn" title="Restaurar tamaño" aria-label="Restaurar tamaño">${PIP_ICONS.expand}</button>
          <div class="volume-wrap">
            <button data-act="toggleMute" id="pip-vol" aria-label="Silenciar">${PIP_ICONS.vol}</button>
            <input type="range" id="pip-volume" class="volume-range" min="0" max="100" value="80" aria-label="Volumen">
          </div>
          <button data-act="toggleShuffle" id="pip-shuffle" aria-label="Aleatorio">${PIP_ICONS.shuffle}</button>
          <button data-act="prev" aria-label="Anterior">${PIP_ICONS.prev}</button>
          <button class="main" data-act="togglePlay" id="pip-play" aria-label="Reproducir o pausar">${PIP_ICONS.play}</button>
          <button data-act="next" aria-label="Siguiente">${PIP_ICONS.next}</button>
          <button data-act="toggleRepeat" id="pip-repeat" aria-label="Repetir">${PIP_ICONS.repeat}</button>
          <button data-act="share" aria-label="Copiar enlace">${PIP_ICONS.share}</button>
          <button class="like-compact" data-act="toggleLike" id="pip-like-compact" title="Guardar en tu biblioteca" aria-label="Guardar en tu biblioteca">${PIP_ICONS.add}</button>
        </div>
        <div class="seek-area">
          <div class="times"><span id="pip-current">0:00</span><span id="pip-duration">0:00</span></div>
          <input type="range" id="pip-progress" min="0" max="1000" value="0" aria-label="Progreso">
        </div>
      </div>
    </div>
    <div class="info">
      <div class="meta">
        <div class="title" id="pip-title">Nada reproduciéndose</div>
        <div class="src">Spotify Web</div>
      </div>
      <button class="like" data-act="toggleLike" id="pip-like" aria-label="Guardar en tu biblioteca">${PIP_ICONS.add}</button>
    </div>`;

  const style = doc.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; }
    html, body { height: 100%; }
    body {
      --tint: #4a2424;
      --cover: none;
      --pad: 10px;
      --pad-bottom: 0px;
      --control: clamp(14px, min(6.5vmin, 7vw), 24px);
      --main: clamp(28px, min(15vmin, 18vw), 52px);
      display: flex; flex-direction: column; padding: var(--pad) var(--pad) var(--pad-bottom);
      font-family: "Segoe UI", system-ui, -apple-system, sans-serif; color: #fff;
      background-color: #121212;
      background-image: linear-gradient(180deg, rgba(0,0,0,.12), rgba(0,0,0,.58)), var(--cover), linear-gradient(var(--tint), #121212 85%);
      background-size: cover, cover, auto;
      background-position: center, center, center;
      background-repeat: no-repeat;
      transition: background .35s; overflow: hidden; user-select: none;
    }
    svg { width: 100%; height: 100%; display: block; }
    button { background: none; border: 0; color: inherit; cursor: pointer; padding: 0; -webkit-tap-highlight-color: transparent; }
    button:focus-visible { outline: 2px solid #1ed760; outline-offset: 2px; border-radius: 4px; }
    .stage { position: relative; flex: 1 1 auto; min-height: 0; border-radius: 10px; overflow: hidden; background-color: #2a2a2a; background-image: var(--cover); background-position: center; background-size: cover; background-repeat: no-repeat; box-shadow: 0 6px 24px rgba(0,0,0,.35); }
    .veil { position: absolute; inset: 0; display: flex; flex-direction: column; justify-content: flex-end; gap: 8px; padding: 34px 10px 8px; background: rgba(0,0,0,.55); opacity: 0; transition: opacity .15s; }
    .stage:hover .veil, .stage:focus-within .veil { opacity: 1; }
    .restore-btn { position: absolute; top: 6px; right: 6px; width: 22px; height: 22px; color: #d9d9d9; opacity: .9; z-index: 2; }
    .restore-btn:hover { color: #fff; opacity: 1; transform: scale(1.08); }
    .controls { flex: 1 1 auto; display: flex; align-items: center; justify-content: center; align-content: center; gap: clamp(4px, 1.8vmin, 8px); min-height: 0; width: 100%; flex-wrap: wrap; }
    .controls button { width: var(--control); height: var(--control); flex: 0 0 auto; aspect-ratio: 1; color: #d9d9d9; opacity: .9; transition: color .15s, opacity .15s, transform .15s; }
    .controls button:hover { color: #fff; opacity: 1; transform: scale(1.08); }
    .controls button.on { color: #1ed760; }
    .controls button.pending { color: #8f8f8f; }
    .controls .main { width: var(--main); height: var(--main); flex: 0 0 var(--main); border-radius: 50%; background: #fff; color: #000; display: flex; align-items: center; justify-content: center; padding: 0; }
    .controls .main svg { width: 46%; height: 46%; }
    .controls .main:hover { color: #000; transform: scale(1.06); }
    .volume-wrap { display: inline-flex; align-items: center; gap: 0; flex: 0 0 auto; min-width: 0; }
    .volume-range { width: 0; min-width: 0; max-width: 0; opacity: 0; margin: 0; padding: 0; pointer-events: none; transition: width .18s ease, max-width .18s ease, opacity .18s ease, margin .18s ease; }
    .volume-wrap:hover .volume-range, .volume-wrap:focus-within .volume-range { width: clamp(28px, 14vw, 64px); max-width: 64px; opacity: 1; margin-left: 4px; pointer-events: auto; }
    .times { display: flex; justify-content: space-between; font-size: 11px; color: #e6e6e6; font-variant-numeric: tabular-nums; }
    input[type=range] { --p: 0%; -webkit-appearance: none; appearance: none; height: 14px; margin: 2px 0 0; background: transparent; cursor: pointer; }
    input[type=range]::-webkit-slider-runnable-track { height: 4px; border-radius: 2px; background: linear-gradient(90deg, #fff var(--p), rgba(255,255,255,.3) var(--p)); }
    .volume-range::-webkit-slider-runnable-track { background: linear-gradient(90deg, #1ed760 var(--p), rgba(255,255,255,.3) var(--p)); }
    input[type=range]::-webkit-slider-thumb { -webkit-appearance: none; width: 0; height: 0; margin-top: -4px; border-radius: 50%; background: #fff; }
    input[type=range]:hover::-webkit-slider-thumb, input[type=range]:focus-visible::-webkit-slider-thumb { width: 12px; height: 12px; }
    input[type=range]::-moz-range-track { height: 4px; border-radius: 2px; background: rgba(255,255,255,.3); }
    input[type=range]::-moz-range-progress { height: 4px; border-radius: 2px; background: #fff; }
    .volume-range::-moz-range-progress { background: #1ed760; }
    input[type=range]::-moz-range-thumb { width: 12px; height: 12px; border: 0; border-radius: 50%; background: #fff; }
    .seek-area { flex: 0 0 auto; width: 100%; }
    .seek-area input[type=range] { width: 100%; display: block; }
    .info { flex: 0 0 auto; display: flex; align-items: center; gap: 10px; padding: 10px 2px 8px; }
    .meta { flex: 1; min-width: 0; }
    .title { font-size: 16px; font-weight: 800; letter-spacing: -.2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .src { font-size: 11px; color: #1ed760; margin-top: 2px; }
    .like { width: 26px; height: 26px; color: #cfcfcf; flex: none; transition: color .15s, transform .15s; }
    .like:hover { color: #fff; transform: scale(1.06); }
    .like.saved { color: #1ed760; }
    .like-compact { display: none; }
    .like-compact.saved { color: #1ed760; }
    @media (max-width: 260px), (max-height: 260px) {
      body { --pad: 6px; --control: clamp(14px, 5.5vmax, 18px); --main: clamp(28px, 12vmax, 42px); }
      .veil { padding: 28px 8px 6px; opacity: 1; }
      .controls { gap: 3px; }
      .info { padding: 6px 2px 4px; gap: 6px; }
      .title { font-size: 13px; }
      .src { font-size: 10px; }
      .like { width: 22px; height: 22px; }
      .times { font-size: 9px; }
    }
    @media (max-height: 170px) {
      body { --pad: 4px; --control: clamp(14px, 10vmin, 20px); --main: clamp(28px, 18vmin, 42px); }
      .info { display: none; }
      .like-compact { display: block; }
      .stage { border-radius: 6px; }
      .veil { justify-content: flex-end; gap: 4px; padding: 24px 6px 6px; opacity: 1; }
      .restore-btn { top: 4px; right: 4px; width: 16px; height: 16px; }
      .controls { flex: 1 1 auto; min-height: 0; }
      .times { display: none; }
      .seek-area input { height: 10px; margin: 0; }
      .volume-wrap:hover .volume-range, .volume-wrap:focus-within .volume-range { width: 34px; max-width: 34px; }
    }
    @media (max-width: 210px) {
      .controls { flex-wrap: wrap; justify-content: center; gap: 4px 6px; }
      .controls .main { order: -1; width: var(--main); height: var(--main); flex-basis: var(--main); }
      .volume-wrap:hover .volume-range, .volume-wrap:focus-within .volume-range { width: 42px; max-width: 42px; }
    }
    @media (max-width: 160px) {
      body { --control: 15px; --main: 30px; }
      .controls { gap: 4px 5px; }
      .controls button:not(.main) { width: var(--control); height: var(--control); }
      .controls .main { width: var(--main); height: var(--main); flex-basis: var(--main); }
      .volume-wrap:hover .volume-range, .volume-wrap:focus-within .volume-range { width: 24px; max-width: 24px; }
      .title { font-size: 11px; }
      .like { display: none; }
      .like-compact { width: 16px; height: 16px; }
    }
  `;
  doc.head.appendChild(style);

  pipNodes = {
    stage: doc.getElementById('pip-stage'),
    title: doc.getElementById('pip-title'),
    progress: doc.getElementById('pip-progress'),
    current: doc.getElementById('pip-current'),
    duration: doc.getElementById('pip-duration'),
    play: doc.getElementById('pip-play'),
    shuffle: doc.getElementById('pip-shuffle'),
    repeat: doc.getElementById('pip-repeat'),
    vol: doc.getElementById('pip-vol'),
    volume: doc.getElementById('pip-volume'),
    like: doc.getElementById('pip-like'),
    likeCompact: doc.getElementById('pip-like-compact')
  };

  pipNodes.progress.addEventListener('input', event => {
    pipSeeking = true;
    const value = Number(event.target.value);
    event.target.style.setProperty('--p', (value / 10) + '%');
    if (currentTrack) pipNodes.current.textContent = formatTime((value / 1000) * (currentDuration || 0));
  });
  pipNodes.progress.addEventListener('change', event => {
    const value = Number(event.target.value);
    if (currentTrack) runPlayerAction(() => player.seek(Math.round((value / 1000) * (currentDuration || 0))));
    pipSeeking = false;
    setTimeout(renderMiniPlayer, 50);
  });
  pipNodes.volume.addEventListener('input', event => {
    currentVolume = Number(event.target.value) / 100;
    if (currentVolume > 0) pipVolumeBefore = currentVolume;
    setPlayerVolume(currentVolume);
    syncVolumeControls();
  });
  pipNodes.stage.addEventListener('dblclick', event => {
    if (!event.target.closest('input, button')) pipRestoreSize();
  });
  doc.body.addEventListener('click', async event => {
    const button = event.target.closest('[data-act]');
    if (!button) return;
    const action = button.dataset.act;
    if (action === 'toggleMute') pipToggleMute();
    else if (action === 'toggleShuffle') { await toggleShuffle(); renderMiniPlayer(); }
    else if (action === 'prev') runPlayerActionWithSync(() => player.previousTrack());
    else if (action === 'togglePlay') { activatePlayerAudio(); runPlayerAction(() => player.togglePlay()); }
    else if (action === 'next') goNext();
    else if (action === 'toggleRepeat') { await cycleRepeat(); renderMiniPlayer(); }
    else if (action === 'share') await pipShareTrack();
    else if (action === 'toggleLike') await pipToggleSaved();
    else if (action === 'restoreSize') pipRestoreSize();
  });
  doc.addEventListener('keydown', event => {
    if (event.code === 'Space') {
      event.preventDefault();
      activatePlayerAudio();
      runPlayerAction(() => player.togglePlay());
    }
  });

  pipWindow.addEventListener('pagehide', () => {
    pipWindow = null;
    pipNodes = null;
    pipSeeking = false;
    pipLastCover = '';
    pipSaved = false;
    pipSavedTrackId = null;
    pipSavedBusy = false;
  });

  syncVolumeControls();
  renderMiniPlayer();
}

function renderMiniPlayer() {
  if (!pipNodes) return;
  const track = currentTrack;
  const artist = track ? (track.artists || []).map(item => item.name).join(', ') : '';
  const label = track ? track.name + (artist ? ' • ' + artist : '') : 'Nada reproduciéndose';
  pipNodes.title.textContent = label;
  pipNodes.title.title = label;
  const images = (track && track.album && track.album.images) || [];
  const cover = pickImage(images, 300) || '';
  if (cover !== pipLastCover) {
    pipLastCover = cover;
    const coverValue = cover ? 'url("' + cover + '")' : 'none';
    pipNodes.stage.style.backgroundImage = coverValue;
    pipWindow.document.body.style.setProperty('--cover', coverValue);
    pipTintFrom(cover).then(tint => {
      if (pipNodes && pipWindow) pipWindow.document.body.style.setProperty('--tint', tint || '#4a2424');
    });
  }
  pipNodes.play.innerHTML = currentPaused ? PIP_ICONS.play : PIP_ICONS.pause;
  pipNodes.play.className = 'main paused-' + currentPaused;
  pipNodes.vol.innerHTML = currentVolume === 0 ? PIP_ICONS.mute : PIP_ICONS.vol;
  const volumeValue = Math.round(currentVolume * 100);
  pipNodes.volume.value = volumeValue;
  pipNodes.volume.style.setProperty('--p', volumeValue + '%');
  pipNodes.shuffle.innerHTML = PIP_ICONS.shuffle;
  pipNodes.shuffle.classList.toggle('on', shuffleState && !shuffleBusy);
  pipNodes.shuffle.classList.toggle('pending', shuffleBusy);
  pipNodes.repeat.innerHTML = PIP_ICONS.repeat;
  pipNodes.repeat.classList.toggle('on', repeatState !== 'off');
  for (const likeButton of [pipNodes.like, pipNodes.likeCompact]) {
    likeButton.innerHTML = pipSaved ? PIP_ICONS.added : PIP_ICONS.add;
    likeButton.classList.toggle('saved', pipSaved);
    likeButton.disabled = pipSavedBusy;
  }
  const id = pipTrackId(track);
  if (id && id !== pipSavedTrackId) {
    pipSavedTrackId = id;
    pipSaved = false;
    pipCheckSaved(track).then(() => {
      if (pipNodes) renderMiniPlayer();
    });
  }
  if (!id) pipSavedTrackId = null;
  updateMiniProgress(currentPosition, currentDuration);
}

function syncVolumeControls() {
  const value = Math.round(currentVolume * 100);
  const mainVolume = document.getElementById('volume');
  if (mainVolume) {
    mainVolume.value = value;
    mainVolume.style.setProperty('--progress', value + '%');
  }
  if (pipNodes) renderMiniPlayer();
}

function updateMiniProgress(position, duration) {
  if (!pipNodes) return;
  const total = duration || 0;
  pipNodes.duration.textContent = formatTime(total);
  if (pipSeeking) return;
  const current = Math.min(position || 0, total);
  const value = total ? Math.round((current / total) * 1000) : 0;
  pipNodes.progress.value = value;
  pipNodes.progress.style.setProperty('--p', (value / 10) + '%');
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
    // Usamos el shuffle propio de Spotify: reflejamos su estado real en la UI.
    syncShuffleFromServer();
  });

  player.addListener('not_ready', () => {
    playerHasState = false;
    setDeviceInfo('Reproductor desconectado');
  });

  player.addListener('player_state_changed', state => {
    if (!state || !state.track_window || !state.track_window.current_track) {
      playerHasState = false;
      updatePlayingTrackHighlight(null);
      return;
    }
    playerHasState = true;
    const track = state.track_window.current_track;
    updateProgress(state.position, state.duration);
    updateMediaSession(track, state);
    updatePlaybackButtons();
    renderMiniPlayer();
    if (!state.paused) markListeningActivity();
    handleTrackRepeat(state);
  });

  ['initialization_error', 'authentication_error', 'account_error', 'playback_error'].forEach(event => {
    player.addListener(event, error => {
      if (event === 'playback_error') return;
      playerHasState = false;
      setDeviceInfo(error.message || event);
    });
  });

  setPlayerVolume(0.8);
  updatePlaybackButtons();
  player.connect();
}
