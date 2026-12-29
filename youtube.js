const YT_DEFAULT_PROXY = 'https://flat-poetry-5513.gerardoangecala.workers.dev';
const YT_USAGE_KEY = 'mi_spotify_youtube_usage_v1';
const YT_HISTORY_KEY = 'mi_spotify_youtube_history_v1';

function getWorkerBase() {
  try {
    return String(localStorage.getItem('spotify_proxy') || YT_DEFAULT_PROXY).trim().replace(/\/$/, '');
  } catch (error) {
    return YT_DEFAULT_PROXY;
  }
}

(() => {
  'use strict';

  const state = {
    ready: false,
    player: null,
    playerReady: false,
    pendingVideoId: null,
    apiLoading: false,
    apiLoadFailed: false,
    lastQuery: '',
    currentVideoId: '',
    currentTitle: '',
    theater: false,
    lastErrorCode: null,
    lastPlayerState: null,
    watchdogTimer: null,
    fallbackActive: false,
    fallbackTriedFor: '',
    fallbackVideoEl: null,
    fallbackAudioEl: null,
    usage: null,
    dailyQuota: 10000,
    history: [],
    activeFilter: 'relevance',
    volume: 100,
    nextPageToken: '',
    loadingMore: false
  };

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(value) {
    return String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function setStatus(message, isError) {
    const el = $('youtube-status');
    if (!el) return;
    el.textContent = message || '';
    el.hidden = !message;
    el.classList.toggle('error', Boolean(isError));
  }

  function setNowTitle(text) {
    const el = $('youtube-now-title');
    if (el) el.textContent = text || '';
  }

  function showDiag(text, force) {
    const el = $('youtube-diag');
    if (!el) return;
    state.lastDiagText = text || '';
    const show = Boolean(force && state.lastDiagText);
    el.textContent = show ? state.lastDiagText : '';
    el.hidden = !show;
  }

  function setRetryVisible(visible) {
    // Reintento automï¿½tico/UI de reintento: no se usa en YouTube (el botï¿½n de reintentar es solo de Spotify).
    return;
  }

  function clearWatchdog() {
    if (state.watchdogTimer) {
      clearTimeout(state.watchdogTimer);
      state.watchdogTimer = null;
    }
  }

  function armWatchdog(videoId) {
    clearWatchdog();
    state.watchdogTimer = setTimeout(() => {
      if (state.currentVideoId !== videoId) return;
      // -1 unstarted, 3 buffering, 5 cued are "stuck" states for our purpose
      if (state.lastPlayerState === 1 || state.fallbackActive) return;
      if (state.lastErrorCode) return;
      // Plan B automatico: intentar reproducir por el worker (evita bloqueo de googlevideo en la PC)
      if (state.fallbackTriedFor !== videoId) {
        attemptPlanB(videoId, 'timeout-sin-reproducir');
        return;
      }
      setStatus('El video esta tardando en cargar. Prueba con otro video o pulsa DiagnÃ³stico.', true);
    }, 12000);
  }

  function todayKey() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function loadUsage() {
    state.dailyQuota = 10000;
    try {
      const raw = localStorage.getItem(YT_USAGE_KEY);
      const data = raw ? JSON.parse(raw) : null;
      if (data && data.date === todayKey()) {
        state.usage = { date: data.date, searches: Number(data.searches) || 0, units: Number(data.units) || 0 };
      } else {
        state.usage = { date: todayKey(), searches: 0, units: 0 };
      }
    } catch (e) {
      state.usage = { date: todayKey(), searches: 0, units: 0 };
    }
  }

  function loadHistory() {
    try {
      const raw = localStorage.getItem(YT_HISTORY_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      state.history = Array.isArray(arr) ? arr.filter(x => x && x.id).slice(0, 40) : [];
    } catch (e) {
      state.history = [];
    }
  }

  function saveHistory() {
    try { localStorage.setItem(YT_HISTORY_KEY, JSON.stringify(state.history.slice(0, 40))); } catch (e) {}
  }

  function pushHistory(item) {
    if (!item || !item.id) return;
    state.history = state.history.filter(x => x.id !== item.id);
    state.history.unshift({ id: item.id, title: item.title || 'Video', channel: item.channel || '', thumb: item.thumb || '', at: Date.now() });
    if (state.history.length > 40) state.history = state.history.slice(0, 40);
    saveHistory();
    renderHistory();
  }

  function clearHistory() {
    state.history = [];
    try { localStorage.removeItem(YT_HISTORY_KEY); } catch (e) {}
    renderHistory();
  }

  function renderHistory() {
    const wrap = $('youtube-history-wrap');
    const container = $('youtube-history');
    if (!wrap || !container) return;
    container.innerHTML = '';
    if (!state.history.length) { wrap.hidden = true; return; }
    wrap.hidden = false;
    state.history.forEach(item => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'youtube-history-item';
      btn.title = item.title || 'Video';
      const img = document.createElement('img');
      img.className = 'youtube-history-thumb';
      img.alt = '';
      img.loading = 'lazy';
      img.src = item.thumb || ('https://i.ytimg.com/vi/' + encodeURIComponent(item.id) + '/mqdefault.jpg');
      const meta = document.createElement('div');
      meta.className = 'youtube-history-meta';
      const name = document.createElement('strong');
      name.textContent = item.title || 'Video';
      const sub = document.createElement('span');
      sub.textContent = item.channel || 'YouTube';
      meta.append(name, sub);
      btn.append(img, meta);
      btn.addEventListener('click', () => playVideo(item.id, item.title || 'Video', item.channel || ''));
      container.appendChild(btn);
    });
  }

  function saveUsage() {
    try { localStorage.setItem(YT_USAGE_KEY, JSON.stringify(state.usage)); } catch (e) {}
  }

  function recordSearch(units) {
    if (!state.usage || state.usage.date !== todayKey()) {
      state.usage = { date: todayKey(), searches: 0, units: 0 };
    }
    state.usage.searches += 1;
    state.usage.units += Number(units) || 102;
    saveUsage();
    renderUsage();
  }

  function renderUsage() {
    const box = $('youtube-usage');
    if (!box) return;
    if (!state.usage) loadUsage();
    const limit = state.dailyQuota;
    const used = state.usage.units;
    const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
    box.hidden = false;
    const pctEl = $('youtube-usage-pct');
    if (pctEl) pctEl.textContent = pct + '%';
    const fill = $('youtube-usage-fill');
    if (fill) {
      fill.style.width = pct + '%';
      fill.classList.toggle('warn', pct >= 70 && pct < 90);
      fill.classList.toggle('danger', pct >= 90);
    }
    const detail = $('youtube-usage-detail');
    if (detail) {
      detail.textContent = 'Unidades hoy: ' + used.toLocaleString('es-ES') + ' / ' + limit.toLocaleString('es-ES')
        + ' ï¿½ ' + state.usage.searches + ' bï¿½squedas (102 unidades c/u)';
    }
  }

  function showYouTubeView() {
    const tracks = $('tracks');
    const yt = $('youtube-view');
    const ai = $('ai-view');
    const aiBtn = $('ai-btn');
    const title = $('playlist-title');
    const searchRow = document.querySelector('.search-row');
    const homeBtn = $('home-btn');
    const ytBtn = $('youtube-btn');
    const layout = $('app-screen');
    const playerBar = $('player-bar');
    if (tracks) tracks.hidden = true;
    if (yt) yt.hidden = false;
    if (ai) ai.hidden = true;
    if (aiBtn) aiBtn.classList.remove('active');
    if (title) {
      title.textContent = 'YouTube';
      title.style.display = '';
    }
    if (searchRow) searchRow.style.display = 'none';
    if (homeBtn) homeBtn.classList.remove('active');
    if (ytBtn) ytBtn.classList.add('active');
    if (layout) layout.classList.add('youtube-mode');
    document.body.classList.add('youtube-mode');
    if (playerBar) playerBar.style.display = 'none';
    document.querySelectorAll('.playlist-card.active').forEach(card => card.classList.remove('active'));
    renderUsage();
  }

  function hideYouTubeView() {
    const tracks = $('tracks');
    const yt = $('youtube-view');
    const searchRow = document.querySelector('.search-row');
    const ytBtn = $('youtube-btn');
    const layout = $('app-screen');
    const playerBar = $('player-bar');
    if (yt) yt.hidden = true;
    if (tracks) tracks.hidden = false;
    if (searchRow) searchRow.style.display = '';
    if (ytBtn) ytBtn.classList.remove('active');
    if (layout) layout.classList.remove('youtube-mode');
    document.body.classList.remove('youtube-mode');
    if (playerBar) playerBar.style.display = '';
  }

  function isYouTubeViewActive() {
    const yt = $('youtube-view');
    return Boolean(yt && !yt.hidden);
  }

  function safeInit() {
    try {
      init();
    } catch (error) {
      console.error('YouTube init error', error);
      const btn = $('youtube-btn');
      if (btn) {
        btn.addEventListener('click', () => {
          alert('No se pudo iniciar YouTube en esta pï¿½gina.');
        });
      }
    }
  }

  function playerStateLabel(value) {
    const map = {
      '-1': 'no iniciado',
      '0': 'terminado',
      '1': 'reproduciendo',
      '2': 'pausado',
      '3': 'cargando/buffering',
      '5': 'video en cola'
    };
    const key = String(value);
    return map[key] ? (key + ' (' + map[key] + ')') : key;
  }

  function playerErrorLabel(value) {
    const map = {
      '2': '2 (ID/parï¿½metro invï¿½lido)',
      '5': '5 (error del reproductor HTML5)',
      '100': '100 (video no disponible/privado/eliminado)',
      '101': '101 (no permite inserciï¿½n/restricciï¿½n)',
      '150': '150 (no permite inserciï¿½n/restricciï¿½n)'
    };
    const key = String(value);
    return map[key] ? map[key] : (key === 'null' ? 'ninguno' : key);
  }

  function buildDiagnosticText(reason, networkResults) {
    const lines = [];
    const videoId = state.currentVideoId || '(ninguno)';
    const title = state.currentTitle || '(ninguno)';
    lines.push('=== DIAGNï¿½STICO DE YOUTUBE (este video) ===');
    lines.push('');
    lines.push('Video probado');
    lines.push('- Tï¿½tulo: ' + title);
    lines.push('- ID del video: ' + videoId);
    lines.push('- Enlace: ' + (state.currentVideoId ? 'https://www.youtube.com/watch?v=' + encodeURIComponent(state.currentVideoId) : '(ninguno)'));
    lines.push('- Motivo del diagnï¿½stico: ' + (reason || 'manual'));
    lines.push('');
    lines.push('Estado del reproductor');
    lines.push('- Reproductor de YouTube cargado en la pï¿½gina: ' + (window.YT && window.YT.Player ? 'Sï¿½' : 'NO'));
    lines.push('- Reproductor listo: ' + (state.playerReady ? 'Sï¿½' : 'NO'));
    lines.push('- Estado del video: ' + playerStateLabel(state.lastPlayerState));
    lines.push('- Error del reproductor: ' + playerErrorLabel(state.lastErrorCode));
    lines.push('- API de YouTube cargando: ' + (state.apiLoading ? 'Sï¿½' : 'NO'));
    lines.push('- Fallï¿½ la carga de la API: ' + (state.apiLoadFailed ? 'Sï¿½' : 'NO'));
    lines.push('');
    lines.push('Conexiï¿½n / pï¿½gina');
    lines.push('- Navegador en lï¿½nea: ' + (navigator.onLine ? 'Sï¿½' : 'NO'));
    lines.push('- Pï¿½gina: ' + window.location.href);
    lines.push('');
    lines.push('Pruebas de red (para este intento)');
    if (networkResults && networkResults.length) {
      networkResults.forEach(r => lines.push('- ' + r.name + ': ' + r.result));
    } else {
      lines.push('- (aï¿½n no se ejecutaron)');
    }
    lines.push('');
    lines.push('Resultado probable');
    lines.push(getProbableCause(networkResults));
    lines.push('');
    lines.push('Detalle tï¿½cnico (por si hace falta)');
    lines.push('- user_agent: ' + navigator.userAgent);
    return lines.join('\n');
  }

  function getProbableCause(networkResults) {
    const err = String(state.lastErrorCode);
    if (err === '101' || err === '150') return '- Este video NO permite reproducciï¿½n embebida (restricciï¿½n del dueï¿½o/edad/regiï¿½n). No es falla de tu pï¿½gina.';
    if (err === '100') return '- Este video no estï¿½ disponible (privado/eliminado).';
    if (err === '2') return '- ID/parï¿½metro invï¿½lido para este video.';
    if (err === '5') return '- Error del reproductor HTML5. Puede ser red/codec o bloqueo parcial.';
    if (!networkResults || !networkResults.length) return '- Ejecuta el diagnï¿½stico para ver las pruebas de red.';
    const find = (needle) => networkResults.find(r => r.name.toLowerCase().indexOf(needle) !== -1);
    const yt = find('youtube.com');
    const nocookie = find('youtube-nocookie');
    const thumb = find('miniatura');
    const gstatic = find('gstatic/ytimg');
    const gv = find('servidor de video');
    const blocked = (r) => r && /NO FUNCIONA|BLOQUEADO|TIMEOUT/i.test(r.result);
    const ok = (r) => r && /FUNCIONA/i.test(r.result);
    if (blocked(yt) || blocked(nocookie) || blocked(thumb)) {
      return '- La red/PC del trabajo estï¿½ bloqueando dominios de YouTube. El buscador puede funcionar (usa el Worker), pero el video no. Pide desbloquear youtube.com, youtube-nocookie.com y i.ytimg.com.';
    }
    if (blocked(gv)) {
      return '- Los dominios de YouTube cargan, pero el servidor de video (googlevideo.com) parece bloqueado/lento. Por eso algunos videos cargan y otros se quedan en espera. Esto depende de la red/PC del trabajo (no de la pï¿½gina).';
    }
    if (ok(yt) && ok(nocookie) && ok(thumb) && ok(gv) && state.lastPlayerState !== 1) {
      return '- La red bï¿½sica responde, pero el video no arrancï¿½. Puede ser bloqueo intermitente de servidores de video (*.googlevideo.com), restricciï¿½n temporal o polï¿½tica de la PC/red. Prueba el enlace del video en youtube.com en la misma PC para confirmar.';
    }
    return '- No se detectï¿½ una sola causa clara. Revisa las pruebas de red de arriba y prueba el enlace en youtube.com en la misma PC.';
  }

  async function runDiagnostic(reason) {
    const baseReason = reason || 'manual';
    showDiag(buildDiagnosticText(baseReason) + '\n\nProbando red... espera un momento.', true);
    const videoId = state.currentVideoId || 'dQw4w9WgXcQ';
    const tests = [
      { name: 'youtube-nocookie.com (reproductor)', url: 'https://www.youtube-nocookie.com/favicon.ico' },
      { name: 'youtube.com (sitio YouTube)', url: 'https://www.youtube.com/favicon.ico' },
      { name: 'i.ytimg.com (miniatura del video)', url: 'https://i.ytimg.com/vi/' + encodeURIComponent(videoId) + '/default.jpg' },
      { name: 'ytimg.com/gstatic (recursos)', url: 'https://www.gstatic.com/youtube/img/branding/favicon/favicon_144x144.png' },
      { name: 'googlevideo.com (servidor de video)', url: 'https://rr1---sn-googlevideo.com/generate_204' },
      { name: 'googlevideo.com (servidor alterno)', url: 'https://rr4---sn-googlevideo.com/generate_204' }
    ];
    const results = [];
    for (const t of tests) {
      const r = await probeResource(t.url, 5000);
      results.push({ name: t.name, result: r });
    }
    showDiag(buildDiagnosticText(baseReason, results), true);
    setStatus('Diagnï¿½stico listo. Copia el texto y envï¿½amelo.', true);
  }

  function probeResource(url, timeoutMs) {
    return new Promise(resolve => {
      const img = new Image();
      let done = false;
      const finish = (value) => { if (done) return; done = true; clearTimeout(timer); img.onload = null; img.onerror = null; resolve(value); };
      const timer = setTimeout(() => finish('NO FUNCIONA (timeout/bloqueado por red o PC)'), timeoutMs);
      img.onload = () => finish('FUNCIONA');
      img.onerror = () => finish('NO FUNCIONA (bloqueado o error de red)');
      img.referrerPolicy = 'no-referrer';
      img.src = url + (url.includes('?') ? '&' : '?') + 'cb=' + Date.now();
    });
  }

  function toggleTheater() {
    state.theater = !state.theater;
    const wrap = $('youtube-player-wrap');
    const panel = document.querySelector('#app-screen.youtube-mode .tracks-panel');
    const btn = $('youtube-theater-btn');
    if (wrap) wrap.classList.toggle('theater', state.theater);
    if (panel) panel.classList.toggle('theater', state.theater);
    if (btn) btn.textContent = state.theater ? 'Salir de teatro' : 'Modo teatro';
  }

  // Sin reintento automï¿½tico/botï¿½n de reintento en YouTube: se usa Diagnï¿½stico para ver la causa.

  function createOrLoadPlayer(videoId) {
    if (state.apiLoadFailed) {
      // allow retry after previous failure
      state.apiLoadFailed = false;
      state.apiLoading = false;
    }
    if (window.YT && window.YT.Player) {
      createPlayer(videoId);
    } else {
      state.pendingVideoId = videoId;
      loadYouTubeApi();
    }
  }

  function init() {
    const btn = $('youtube-btn');
    const searchBtn = $('youtube-search-btn');
    const input = $('youtube-search-input');
    const homeBtn = $('home-btn');
    const playlists = $('playlists');
    const theaterBtn = $('youtube-theater-btn');
    const diagnoseBtn = $('youtube-diagnose-btn');
    if (!btn || !searchBtn || !input) return;

    loadUsage();
    renderUsage();
    loadHistory();
    renderHistory();
    syncVolumeUi();
    const closeBtn = $('youtube-close-btn');
    const retryBtn = $('youtube-retry-btn');
    const volume = $('youtube-volume');
    const historyClear = $('youtube-history-clear');
    if (volume) volume.addEventListener('input', () => { state.volume = Math.max(0, Math.min(100, Number(volume.value) || 0)); applyVolume(); });
    if (historyClear) historyClear.addEventListener('click', clearHistory);
    if (closeBtn) closeBtn.addEventListener('click', () => { stopFallbackVideo(); try { if (state.player && state.player.stopVideo) state.player.stopVideo(); } catch (e) {} const wrap = $('youtube-player-wrap'); if (wrap) wrap.hidden = true; setNowTitle(''); setStatus(''); });
    if (retryBtn) retryBtn.addEventListener('click', () => { if (state.currentVideoId) playVideo(state.currentVideoId, state.currentTitle || 'Video', ''); });
    document.querySelectorAll('.youtube-filter-btn[data-yt-filter]').forEach(b => {
      b.addEventListener('click', () => {
        state.activeFilter = b.dataset.ytFilter || 'relevance';
        state.nextPageToken = '';
        document.querySelectorAll('.youtube-filter-btn[data-yt-filter]').forEach(x => x.classList.toggle('active', x === b));
        syncShortsMode();
        if (String((input && input.value) || '').trim()) runSearch().catch(() => {});
      });
    });

    btn.addEventListener('click', () => {
      try {
        showYouTubeView();
        if (!state.ready) {
          state.ready = true;
          setStatus('Busca un video para reproducir.');
        }
      } catch (error) {
        console.error(error);
        setStatus('No se pudo abrir YouTube. La pï¿½gina sigue funcionando.', true);
      }
    });

    searchBtn.addEventListener('click', () => {
      runSearch().catch(error => {
        console.error(error);
        setStatus('No se pudo buscar en YouTube. Intenta de nuevo.', true);
      });
    });

    input.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        runSearch().catch(error => {
          console.error(error);
          setStatus('No se pudo buscar en YouTube. Intenta de nuevo.', true);
        });
      }
    });

    if (theaterBtn) theaterBtn.addEventListener('click', toggleTheater);
    const loadMoreBtn = youtube-load-more;
    if (loadMoreBtn) loadMoreBtn.addEventListener('click', () => { runSearch({ append: true }).catch(() => { state.loadingMore = false; setStatus('No se pudieron cargar más shorts.', true); syncShortsMode(); }); });
    if (diagnoseBtn) diagnoseBtn.addEventListener('click', () => {
      runDiagnostic().catch(error => {
        showDiag(buildDiagnosticText('manual-error') + '\n\nError ejecutando diagnï¿½stico: ' + (error && error.message ? error.message : error));
      });
    });

    // Hide YouTube view when user navigates Spotify sections (without touching app.js)
    if (homeBtn) {
      homeBtn.addEventListener('click', () => {
        hideYouTubeView();
      });
    }
    if (playlists) {
      playlists.addEventListener('click', () => {
        hideYouTubeView();
      });
    }

    // If Spotify renders into #tracks while YouTube view is active, return to Spotify view.
    const tracks = $('tracks');
    if (tracks && typeof MutationObserver !== 'undefined') {
      const obs = new MutationObserver(() => {
        if (isYouTubeViewActive()) {
          hideYouTubeView();
        }
      });
      obs.observe(tracks, { childList: true, subtree: false });
    }

    // Also hide when Spotify search button/input is used (Spotify search renders results)
    const spotifySearchBtn = $('search-btn');
    const spotifySearchInput = $('search-input');
    const onSpotifySearch = () => { hideYouTubeView(); };
    if (spotifySearchBtn) spotifySearchBtn.addEventListener('click', onSpotifySearch);
    if (spotifySearchInput) {
      spotifySearchInput.addEventListener('keydown', event => {
        if (event.key === 'Enter') onSpotifySearch();
      });
    }
  }

  function syncShortsMode() {
    const app = app-screen;
    if (app) app.classList.toggle('shorts-mode', state.activeFilter === 'shorts');
    const btn = youtube-load-more;
    if (btn) btn.hidden = !(state.activeFilter === 'shorts' && state.nextPageToken);
  }

  async function runSearch(opts) {
    const append = Boolean(opts && opts.append);
    if (append && (state.loadingMore || !state.nextPageToken)) return;
    const input = youtube-search-input;
    if (!input) return;
    const query = append ? (state.lastQuery || '') : input.value.trim();
    if (!query) { setStatus('Escribe algo para buscar videos.'); return; }
    state.lastQuery = query;
    if (append) { state.loadingMore = true; } else { state.nextPageToken = ''; renderResults([]); }
    setStatus(append ? 'Cargando más shorts…' : (state.activeFilter === 'shorts' ? 'Buscando shorts…' : 'Buscando en YouTube…'));
    syncShortsMode();

    const workerBase = getWorkerBase();
    let url = workerBase + '/youtube-search?q=' + encodeURIComponent(query) + '&filter=' + encodeURIComponent(state.activeFilter || 'relevance');
    if (append && state.nextPageToken) url += '&pageToken=' + encodeURIComponent(state.nextPageToken);

    let response;
    try { response = await fetch(url); } catch (error) { state.loadingMore = false; setStatus('No se pudo conectar con YouTube. Revisa la conexión o la red.', true); syncShortsMode(); return; }
    let data;
    try { data = await response.json(); } catch (error) { state.loadingMore = false; setStatus('Respuesta inválida de YouTube.', true); syncShortsMode(); return; }
    if (!response.ok) { state.loadingMore = false; const reason = data && data.error && data.error.message ? data.error.message : 'error desconocido'; setStatus('YouTube no permitió la búsqueda: ' + reason, true); syncShortsMode(); return; }

    const items = (data.items || []).filter(item => item.id && item.id.videoId);
    state.nextPageToken = data.nextPageToken || '';
    recordSearch(data.quotaUnits);
    state.loadingMore = false;
    if (!items.length && !append) { setStatus('No se encontraron videos disponibles para reproducir aquí.'); syncShortsMode(); return; }
    setStatus('');
    renderResults(items, append ? null : (data.channel || null), append);
    syncShortsMode();
  }
  function formatDuration(iso) {
    const match = String(iso || '').match(/^P(?:(\d+)D)?T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
    if (!match) return '';
    const days = Number(match[1]) || 0;
    const hours = Number(match[2]) || 0;
    const minutes = Number(match[3]) || 0;
    const seconds = Number(match[4]) || 0;
    const total = days * 86400 + hours * 3600 + minutes * 60 + seconds;
    if (!total) return '';
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = n => String(n).padStart(2, '0');
    return (h ? h + ':' + pad(m) : String(m)) + ':' + pad(s);
  }

  function renderChannel(channel) {
    const container = $('youtube-results');
    if (!container || !channel || !channel.id) return;
    const card = document.createElement('a');
    card.className = 'youtube-channel-card';
    card.href = 'https://www.youtube.com/channel/' + encodeURIComponent(channel.id);
    card.target = '_blank';
    card.rel = 'noopener noreferrer';
    const avatar = document.createElement('img');
    avatar.className = 'youtube-channel-avatar';
    avatar.alt = '';
    avatar.loading = 'lazy';
    if (channel.thumbnail) avatar.src = channel.thumbnail;
    const info = document.createElement('div');
    info.className = 'youtube-channel-info';
    const name = document.createElement('strong');
    name.textContent = channel.title || 'Canal';
    const sub = document.createElement('span');
    const parts = [];
    if (channel.subscribers) parts.push(channel.subscribers + ' suscriptores');
    if (channel.videoCount) parts.push(channel.videoCount + ' videos');
    sub.textContent = parts.join(' ï¿½ ') || 'Canal de YouTube';
    info.append(name, sub);
    const arrow = document.createElement('span');
    arrow.className = 'youtube-channel-arrow';
    arrow.textContent = '?';
    card.append(avatar, info, arrow);
    container.appendChild(card);
  }

  function renderResults(items, channel, append) {
    const container = youtube-results;
    if (!container) return;
    if (!append) { container.innerHTML = ''; renderChannel(channel); }
    items.forEach(item => {
      const videoId = item.id.videoId;
      const title = item.snippet && item.snippet.title ? item.snippet.title : 'Video';
      const channelName = item.snippet && item.snippet.channelTitle ? item.snippet.channelTitle : '';
      const thumb = item.snippet && item.snippet.thumbnails && (item.snippet.thumbnails.medium || item.snippet.thumbnails.default);
      const thumbUrl = thumb ? thumb.url : '';
      const duration = formatDuration(item.snippet && item.snippet.duration);
      const isLive = item.snippet && item.snippet.liveBroadcastContent === 'live';

      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'youtube-card';
      card.dataset.videoId = videoId;
      card.title = 'Reproducir: ' + title;

      const thumbWrap = document.createElement('span');
      thumbWrap.className = 'youtube-thumb-wrap';
      const img = document.createElement('img');
      img.className = 'youtube-thumb';
      img.alt = '';
      img.loading = 'lazy';
      if (thumbUrl) img.src = thumbUrl;
      thumbWrap.appendChild(img);
      if (duration) {
        const badge = document.createElement('span');
        badge.className = 'youtube-duration';
        badge.textContent = duration;
        thumbWrap.appendChild(badge);
      }
      if (isLive) { const live = document.createElement('span'); live.className = 'youtube-badge-live'; live.textContent = 'EN DIRECTO'; thumbWrap.appendChild(live); }

      const meta = document.createElement('div');
      meta.className = 'youtube-meta';
      const name = document.createElement('strong');
      name.textContent = title;
      const sub = document.createElement('span');
      sub.textContent = channelName;
      meta.append(name, sub);

      card.append(thumbWrap, meta);
      card.addEventListener('click', () => {
        playVideo(videoId, title, channelName);
      });
      container.appendChild(card);
    });
  }

  function destroyMediaElement(el) {
    if (!el) return;
    try { el.pause(); } catch (e) {}
    try { el.removeAttribute('src'); el.load(); } catch (e) {}
    try { el.remove(); } catch (e) {}
  }

  function stopFallbackVideo() {
    state.fallbackActive = false;
    destroyMediaElement(state.fallbackVideoEl);
    destroyMediaElement(state.fallbackAudioEl);
    state.fallbackVideoEl = null;
    state.fallbackAudioEl = null;
  }

  function workerProxyVideoUrl(mediaUrl) {
    return getWorkerBase() + '/youtube-video?url=' + encodeURIComponent(mediaUrl);
  }

  function parseVideoHeight(label) {
    const match = String(label || '').match(/(\d+)\s*p/i);
    return match ? Number(match[1]) : 0;
  }

  function pickInvidiousStreams(data) {
    if (!data || data.error) return null;
    const adaptive = (Array.isArray(data.adaptiveFormats) ? data.adaptiveFormats : [])
      .filter(f => f && f.url)
      .map(f => ({
        url: f.url,
        mimeType: String(f.type || f.mimeType || ''),
        bitrate: Number(f.bitrate) || 0,
        qualityLabel: String(f.qualityLabel || '')
      }));
    let videos = adaptive.filter(f => /^video\//i.test(f.mimeType));
    const avcVideos = videos.filter(f => /^video\/mp4/i.test(f.mimeType) && /avc1/i.test(f.mimeType));
    if (avcVideos.length) videos = avcVideos;
    const rankedVideos = videos
      .map(f => ({ f, height: parseVideoHeight(f.qualityLabel) }))
      .sort((a, b) => b.height - a.height || b.f.bitrate - a.f.bitrate);
    const cappedVideos = rankedVideos.filter(v => v.height > 0 && v.height <= 1080);
    const video = (cappedVideos[0] || rankedVideos[rankedVideos.length - 1] || {}).f;

    let audios = adaptive.filter(f => /^audio\//i.test(f.mimeType));
    const mp4Audios = audios.filter(f => /^audio\/mp4/i.test(f.mimeType));
    if (mp4Audios.length) audios = mp4Audios;
    audios.sort((a, b) => b.bitrate - a.bitrate);
    const audio = audios[0];

    if (video && audio) {
      return {
        ok: true,
        mode: 'split',
        video: {
          url: video.url,
          mimeType: video.mimeType,
          quality: video.qualityLabel,
          bitrate: video.bitrate
        },
        audio: {
          url: audio.url,
          mimeType: audio.mimeType,
          bitrate: audio.bitrate
        }
      };
    }

    const muxed = (Array.isArray(data.formatStreams) ? data.formatStreams : [])
      .filter(f => f && f.url && /^video\//i.test(String(f.type || f.mimeType || '')));
    muxed.sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
    if (muxed[0]) {
      return {
        ok: true,
        mode: 'single',
        url: muxed[0].url,
        mimeType: muxed[0].mimeType || muxed[0].type || '',
        quality: muxed[0].qualityLabel || muxed[0].quality || muxed[0].resolution || ''
      };
    }
    return null;
  }

  async function fetchInvidiousStream(videoId) {
    const instances = ['https://yt.chocolatemoo53.com', 'https://eu.yt.chocolatemoo53.com'];
    for (const base of instances) {
      try {
        const r = await fetch(base + '/api/v1/videos/' + encodeURIComponent(videoId), {
          method: 'GET',
          headers: { 'Accept': 'application/json' }
        });
        if (!r.ok) continue;
        const data = await r.json();
        const stream = pickInvidiousStreams(data);
        if (stream) {
          stream.source = 'invidious-' + new URL(base).hostname;
          return stream;
        }
      } catch (e) {}
    }
    return null;
  }

  function syncVolumeUi() { const s = document.getElementById('youtube-volume'); if (s) s.value = String(Math.max(0, Math.min(100, Number(state.volume)||0))); }

  function applyVolume(media) {
    const v = Math.max(0, Math.min(1, (Number(state.volume) || 0) / 100));
    const targets = media ? [media] : [state.fallbackVideoEl, state.fallbackAudioEl].filter(Boolean);
    targets.forEach(el => { try { el.volume = v; } catch (e) {} try { el.muted = (v === 0); } catch (e) {} });
    if (state.player && typeof state.player.setVolume === 'function') {
      try { state.player.setVolume(Math.round(v * 100)); if (v === 0 && state.player.mute) state.player.mute(); else if (state.player.unMute) state.player.unMute(); } catch (e) {}
    }
  }


  function attachSplitAudioSync(video, audio, videoId) {
    const active = () => state.currentVideoId === videoId && state.fallbackActive;
    let lastSeekAt = 0;
    const syncAudio = (force) => {
      if (!active()) return;
      const target = Number(video.currentTime) || 0;
      let duration = Number(audio.duration);
      if (!Number.isFinite(duration) || duration <= 0) duration = target;
      const clamped = Math.max(0, Math.min(target, Math.max(0, duration - 0.25)));
      const drift = Math.abs((Number(audio.currentTime) || 0) - target);
      const now = Date.now();
      if ((force && drift > 0.2) || (drift > 0.8 && (now - lastSeekAt) > 1200)) {
        lastSeekAt = now;
        try { audio.currentTime = clamped; } catch (e) {}
      }
    };
    const playAudio = () => {
      if (!active()) return;
      if (!audio.paused) return;
      try { audio.playbackRate = video.playbackRate; } catch (e) {}
      applyVolume(audio);
      let promise;
      try { promise = audio.play(); } catch (error) { promise = null; }
      if (promise && typeof promise.catch === 'function') {
        promise.catch(error => {
          if (!active()) return;
          if (error && error.name === 'NotAllowedError') {
            try { video.pause(); } catch (e) {}
            setStatus('Plan B listo (sin audio): pulsa play en el video para activar el sonido.', true);
          } else if (!error || error.name !== 'AbortError') {
            setStatus('Plan B: no se pudo reproducir el audio alternativo.', true);
          }
        });
      }
    };
    video.addEventListener('play', () => { if (!active()) return; try { audio.playbackRate = video.playbackRate; } catch (e) {} applyVolume(audio); syncAudio(true); playAudio(); });
    video.addEventListener('pause', () => { try { audio.pause(); } catch (e) {} });
    video.addEventListener('ended', () => { try { audio.pause(); } catch (e) {} });
    video.addEventListener('waiting', () => { /* no pausar audio para evitar cortes */ });
    video.addEventListener('seeking', () => { syncAudio(true); });
    video.addEventListener('seeked', () => { if (!active()) return; syncAudio(true); if (!video.paused && !video.ended) playAudio(); });
    video.addEventListener('timeupdate', () => { syncAudio(false); if (!video.paused && !video.ended && audio.paused) playAudio(); });
    video.addEventListener('ratechange', () => { try { audio.playbackRate = video.playbackRate; } catch (e) {} });
    video.addEventListener('volumechange', () => { const v = Math.round((Number(video.volume) || 0) * 100); state.volume = video.muted ? 0 : v; syncVolumeUi(); applyVolume(audio); });
    video.addEventListener('playing', () => { if (!active()) return; syncAudio(true); playAudio(); });
    audio.addEventListener('loadedmetadata', () => syncAudio(true));
    audio.addEventListener('stalled', () => { if (active() && !video.paused && audio.paused) { try { audio.load(); } catch (e) {} playAudio(); } });
    audio.addEventListener('waiting', () => { if (active()) syncAudio(true); });
    audio.addEventListener('error', () => { if (!active()) return; const mediaErr = audio.error ? ('code=' + audio.error.code) : 'desconocido'; setStatus('Plan B: audio alternativo fallï¿½ (' + mediaErr + ').', true); });
  }  async function attemptPlanB(videoId, reason) {
    if (!videoId || state.fallbackTriedFor === videoId) return;
    state.fallbackTriedFor = videoId;
    clearWatchdog();
    setStatus('Este video esta tardando/bloqueado. Intentando abrir por plan B (ruta alternativa)...');
    // diagnóstico solo manual (botón)
    try {
      let r = null;
      let data = null;
      let workerError = '';
      try {
        r = await fetch(getWorkerBase() + '/youtube-stream?id=' + encodeURIComponent(videoId), { method: 'GET' });
        const text = await r.text();
        try { data = JSON.parse(text); } catch (e) { data = null; }
        if (!r.ok || !data) {
          workerError = (data && data.error && data.error.message) ? data.error.message : ('HTTP ' + r.status);
        }
      } catch (error) {
        workerError = error && error.message ? error.message : 'Error de red';
        r = null;
        data = null;
      }
      const workerValid = Boolean(r && r.ok && data && (data.url || (data.video && data.video.url && data.audio && data.audio.url)));
      if (!workerValid) {
        const invidiousFallback = await fetchInvidiousStream(videoId);
        if (invidiousFallback) {
          data = invidiousFallback;
        } else {
          throw new Error((workerError || 'No se pudo obtener el stream alternativo.') + ' | invidious sin formatos');
        }
      }
      const isSplit = Boolean(data && data.video && data.video.url && data.audio && data.audio.url);
      if (!data || (!data.url && !isSplit)) {
        throw new Error('Respuesta de stream invï¿½lida.');
      }
      if (state.currentVideoId !== videoId) return; // user switched video

      // Stop iframe player to avoid double audio
      try { if (state.player && typeof state.player.stopVideo === 'function') state.player.stopVideo(); } catch (e) {}
      try { if (state.player && typeof state.player.destroy === 'function') state.player.destroy(); } catch (e) {}
      state.player = null;
      state.playerReady = false;

      stopFallbackVideo();
      const host = $('youtube-player-host');
      if (!host) throw new Error('No existe el contenedor del reproductor.');
      host.innerHTML = '';
      const video = document.createElement('video');
      video.id = 'youtube-fallback-video';
      video.className = 'youtube-fallback-video';
      video.controls = true;
      video.autoplay = true;
      video.playsInline = true;
      video.preload = 'auto';
      video.src = workerProxyVideoUrl(isSplit ? data.video.url : data.url);
      host.appendChild(video);
      let audio = null;
      const trackSel = document.getElementById('youtube-audio-track');
      if (isSplit) {
        audio = document.createElement('audio');
        audio.id = 'youtube-fallback-audio';
        audio.hidden = true;
        audio.style.display = 'none';
        audio.setAttribute('aria-hidden', 'true');
        audio.preload = 'auto';
        audio.src = workerProxyVideoUrl(data.audio.url);
        host.appendChild(audio);
        state.fallbackAudioEl = audio;
        const opts = Array.isArray(data.audioOptions) && data.audioOptions.length ? data.audioOptions : (data.audio ? [data.audio] : []);
        if (trackSel) {
          trackSel.innerHTML = '';
          opts.forEach((opt, i) => { const o = document.createElement('option'); o.value = String(i); o.textContent = opt.label || ('Pista ' + (i + 1)); trackSel.appendChild(o); });
          trackSel.hidden = opts.length <= 1;
          trackSel.onchange = () => {
            if (!state.fallbackActive || state.currentVideoId !== videoId) return;
            const chosen = opts[Number(trackSel.value) || 0];
            if (!chosen || !chosen.url || !state.fallbackAudioEl) return;
            const keepTime = Number(video.currentTime) || 0;
            const wasPlaying = !video.paused;
            try { state.fallbackAudioEl.pause(); } catch (e) {}
            state.fallbackAudioEl.src = workerProxyVideoUrl(chosen.url);
            state.fallbackAudioEl.load();
            try { state.fallbackAudioEl.currentTime = keepTime; } catch (e) {}
            applyVolume(state.fallbackAudioEl);
            if (wasPlaying) { try { const p = state.fallbackAudioEl.play(); if (p && p.catch) p.catch(() => {}); } catch (e) {} }
          };
        }
      } else if (trackSel) {
        trackSel.hidden = true; trackSel.innerHTML = '<option value="0">Audio: auto</option>'; trackSel.onchange = null;
      }
      state.fallbackVideoEl = video;
      state.fallbackActive = true;
      applyVolume(video);
      if (audio) applyVolume(audio);

      const sourceLabel = data.source || 'worker';
      const streamDetails = isSplit
        ? ('modo: split (video+audio)\nvideo: ' + (data.video.quality || '') + ' ' + (data.video.mimeType || '') + '\naudio: ' + (data.audio.mimeType || '') + ' (' + (Number(data.audio.bitrate) || 0) + ' bps)')
        : ('modo: single\ncalidad: ' + (data.quality || '') + '\ntipo: ' + (data.mimeType || ''));

      video.addEventListener('playing', () => {
        if (state.currentVideoId !== videoId) return;
        clearWatchdog();
        setStatus('Reproduciendo por plan B (ruta alternativa).');
        state.lastDiagText = buildDiagnosticText('plan-b-ok:' + sourceLabel) + '\nfuente_stream: ' + sourceLabel + '\n' + streamDetails;
      });
      video.addEventListener('waiting', () => {
        if (state.currentVideoId !== videoId || !state.fallbackActive) return;
        setStatus('Plan B: cargando video por ruta alternativa...');
      });
      video.addEventListener('error', () => {
        if (state.currentVideoId !== videoId) return;
        const mediaErr = video.error ? ('code=' + video.error.code) : 'desconocido';
        setStatus('Plan B no pudo reproducir este video. (bloqueo/red/formato)', true);
        showDiag(buildDiagnosticText('plan-b-video-error') + '\nmedia_error: ' + mediaErr + '\nfuente_stream: ' + sourceLabel + '\n' + streamDetails, true);
      });

      if (isSplit) attachSplitAudioSync(video, audio, videoId);

      // Try to start playback (click/tap gesture already happened)
      try { const p = video.play(); if (p && typeof p.catch === 'function') p.catch(() => {}); } catch (e) {}
    } catch (error) {
      console.error('Plan B YouTube error:', error);
      setStatus('No se pudo abrir por plan B. Motivo: ' + (error && error.message ? error.message : error), true);
      showDiag(buildDiagnosticText('plan-b-error') + '\n\nError plan B: ' + (error && error.message ? error.message : error), true);
    }
  }

  function playVideo(videoId, title, channel) {
    if (!videoId) return;
    stopFallbackVideo();
    state.currentVideoId = videoId;
    state.currentTitle = (title || 'Video') + (channel ? ' - ' + channel : '');
    state.lastErrorCode = null;
    state.lastPlayerState = null;
    state.fallbackTriedFor = '';
    clearWatchdog();
    showDiag('');
    setRetryVisible(false);
    const wrap = $('youtube-player-wrap');
    if (wrap) wrap.hidden = false;
    setNowTitle(state.currentTitle);
    setStatus('Cargando video.');
    armWatchdog(videoId);
    pushHistory({ id: videoId, title: title || 'Video', channel: channel || '', thumb: 'https://i.ytimg.com/vi/' + encodeURIComponent(videoId) + '/mqdefault.jpg' });

    if (state.apiLoadFailed) {
      state.apiLoadFailed = false;
      state.apiLoading = false;
    }

    if (state.playerReady && state.player && typeof state.player.loadVideoById === 'function') {
      try {
        state.player.loadVideoById(videoId);
        setStatus('');
        return;
      } catch (error) {
        console.error(error);
        state.playerReady = false;
        state.player = null;
      }
    }

    createOrLoadPlayer(videoId);
  }

  function loadYouTubeApi() {
    if (state.apiLoading || (window.YT && window.YT.Player)) return;
    state.apiLoading = true;

    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = function () {
      try {
        if (typeof previous === 'function') previous();
      } catch (e) {}
      state.apiLoading = false;
      const pending = state.pendingVideoId;
      state.pendingVideoId = null;
      if (pending) createPlayer(pending);
    };

    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    script.onerror = function () {
      state.apiLoading = false;
      state.apiLoadFailed = true;
      setStatus('No se pudo cargar el reproductor de YouTube (puede estar bloqueado en esta red). La pï¿½gina sigue funcionando.', true);
      state.lastDiagText = buildDiagnosticText('script-error');
    };
    document.head.appendChild(script);

    setTimeout(() => {
      if (!state.playerReady && !state.apiLoadFailed && state.pendingVideoId) {
        if (!window.YT || !window.YT.Player) {
          setStatus('El reproductor de YouTube estï¿½ tardando en cargar. Puede estar bloqueado en esta red.', true);
          state.lastDiagText = buildDiagnosticText('api-timeout');
        }
      }
    }, 8000);
  }

  function createPlayer(videoId) {
    const host = $('youtube-player-host');
    if (!host) return;
    host.innerHTML = '';
    const frame = document.createElement('div');
    frame.id = 'youtube-player-frame';
    host.appendChild(frame);

    try {
      state.player = new YT.Player('youtube-player-frame', {
        videoId: videoId,
        host: 'https://www.youtube-nocookie.com',
        playerVars: {
          autoplay: 1,
          rel: 0,
          modestbranding: 1,
          playsinline: 1,
          origin: window.location.origin
        },
        events: {
          onReady: function (event) {
            state.playerReady = true;
            setStatus('');
            applyVolume();
            try { event.target.playVideo(); } catch (e) {}
          },
          onError: function (event) {
            handlePlayerError(event && event.data);
          },
          onStateChange: function (event) {
            state.lastPlayerState = event ? event.data : null;
            // -1 unstarted, 0 ended, 1 playing, 2 paused, 3 buffering, 5 cued
            if (event && event.data === 1) {
              clearWatchdog();
              setStatus('');
              setRetryVisible(false);
            } else if (event && event.data === 3) {
              armWatchdog(state.currentVideoId);
            } else if (event && (event.data === -1 || event.data === 5)) {
              armWatchdog(state.currentVideoId);
            }
          }
        }
      });
    } catch (error) {
      console.error(error);
      state.playerReady = false;
      state.player = null;
      setStatus('No se pudo iniciar el reproductor de YouTube. Prueba con otro video.', true);
      state.lastDiagText = buildDiagnosticText('player-create-error:' + (error && error.message ? error.message : error));
    }
  }

  function handlePlayerError(code) {
    state.lastErrorCode = code;
    clearWatchdog();
    state.playerReady = Boolean(state.player);
    let message = 'Este video no se puede reproducir aquï¿½. Prueba con otro.';
    let cause = '';
    if (code === 2) { message = 'El video no es vï¿½lido (ID/parï¿½metro).'; cause = 'Solicitud invï¿½lida del reproductor.'; }
    else if (code === 5) { message = 'El reproductor no pudo reproducir este video.'; cause = 'Error interno del reproductor HTML5 (a veces formato/codec/red).'; }
    else if (code === 100) { message = 'Este video no estï¿½ disponible.'; cause = 'Video eliminado o privado.'; }
    else if (code === 101 || code === 150) { message = 'Este video no permite reproducciï¿½n embebida aquï¿½.'; cause = 'El dueï¿½o bloqueï¿½ la inserciï¿½n o hay restricciï¿½n de edad/regiï¿½n.'; }
    else { cause = 'Error desconocido del reproductor.'; }
    setStatus(message + ' Pulsa "Diagnï¿½stico" para ver detalles.', true);
    state.lastDiagText = buildDiagnosticText('player-error:' + code + '\ncausa_probable: ' + cause);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', safeInit);
  } else {
    safeInit();
  }
})();
