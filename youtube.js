const YT_DEFAULT_PROXY = 'https://flat-poetry-5513.gerardoangecala.workers.dev';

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
    fallbackVideoEl: null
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

  function showDiag(text) {
    const el = $('youtube-diag');
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
  }

  function setRetryVisible(visible) {
    // Reintento automático/UI de reintento: no se usa en YouTube (el botón de reintentar es solo de Spotify).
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
      setStatus('El video esta tardando en cargar. Ejecutando diagnostico.', true);
      runDiagnostic('timeout-sin-reproducir').catch(error => {
        showDiag(buildDiagnosticText('timeout-sin-reproducir') + '\n\nError ejecutando diagnostico: ' + (error && error.message ? error.message : error));
      });
    }, 12000);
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
          alert('No se pudo iniciar YouTube en esta página.');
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
      '2': '2 (ID/parámetro inválido)',
      '5': '5 (error del reproductor HTML5)',
      '100': '100 (video no disponible/privado/eliminado)',
      '101': '101 (no permite inserción/restricción)',
      '150': '150 (no permite inserción/restricción)'
    };
    const key = String(value);
    return map[key] ? map[key] : (key === 'null' ? 'ninguno' : key);
  }

  function buildDiagnosticText(reason, networkResults) {
    const lines = [];
    const videoId = state.currentVideoId || '(ninguno)';
    const title = state.currentTitle || '(ninguno)';
    lines.push('=== DIAGNÓSTICO DE YOUTUBE (este video) ===');
    lines.push('');
    lines.push('Video probado');
    lines.push('- Título: ' + title);
    lines.push('- ID del video: ' + videoId);
    lines.push('- Enlace: ' + (state.currentVideoId ? 'https://www.youtube.com/watch?v=' + encodeURIComponent(state.currentVideoId) : '(ninguno)'));
    lines.push('- Motivo del diagnóstico: ' + (reason || 'manual'));
    lines.push('');
    lines.push('Estado del reproductor');
    lines.push('- Reproductor de YouTube cargado en la página: ' + (window.YT && window.YT.Player ? 'SÍ' : 'NO'));
    lines.push('- Reproductor listo: ' + (state.playerReady ? 'SÍ' : 'NO'));
    lines.push('- Estado del video: ' + playerStateLabel(state.lastPlayerState));
    lines.push('- Error del reproductor: ' + playerErrorLabel(state.lastErrorCode));
    lines.push('- API de YouTube cargando: ' + (state.apiLoading ? 'SÍ' : 'NO'));
    lines.push('- Falló la carga de la API: ' + (state.apiLoadFailed ? 'SÍ' : 'NO'));
    lines.push('');
    lines.push('Conexión / página');
    lines.push('- Navegador en línea: ' + (navigator.onLine ? 'SÍ' : 'NO'));
    lines.push('- Página: ' + window.location.href);
    lines.push('');
    lines.push('Pruebas de red (para este intento)');
    if (networkResults && networkResults.length) {
      networkResults.forEach(r => lines.push('- ' + r.name + ': ' + r.result));
    } else {
      lines.push('- (aún no se ejecutaron)');
    }
    lines.push('');
    lines.push('Resultado probable');
    lines.push(getProbableCause(networkResults));
    lines.push('');
    lines.push('Detalle técnico (por si hace falta)');
    lines.push('- user_agent: ' + navigator.userAgent);
    return lines.join('\n');
  }

  function getProbableCause(networkResults) {
    const err = String(state.lastErrorCode);
    if (err === '101' || err === '150') return '- Este video NO permite reproducción embebida (restricción del dueño/edad/región). No es falla de tu página.';
    if (err === '100') return '- Este video no está disponible (privado/eliminado).';
    if (err === '2') return '- ID/parámetro inválido para este video.';
    if (err === '5') return '- Error del reproductor HTML5. Puede ser red/codec o bloqueo parcial.';
    if (!networkResults || !networkResults.length) return '- Ejecuta el diagnóstico para ver las pruebas de red.';
    const find = (needle) => networkResults.find(r => r.name.toLowerCase().indexOf(needle) !== -1);
    const yt = find('youtube.com');
    const nocookie = find('youtube-nocookie');
    const thumb = find('miniatura');
    const gstatic = find('gstatic/ytimg');
    const gv = find('servidor de video');
    const blocked = (r) => r && /NO FUNCIONA|BLOQUEADO|TIMEOUT/i.test(r.result);
    const ok = (r) => r && /FUNCIONA/i.test(r.result);
    if (blocked(yt) || blocked(nocookie) || blocked(thumb)) {
      return '- La red/PC del trabajo está bloqueando dominios de YouTube. El buscador puede funcionar (usa el Worker), pero el video no. Pide desbloquear youtube.com, youtube-nocookie.com y i.ytimg.com.';
    }
    if (blocked(gv)) {
      return '- Los dominios de YouTube cargan, pero el servidor de video (googlevideo.com) parece bloqueado/lento. Por eso algunos videos cargan y otros se quedan en espera. Esto depende de la red/PC del trabajo (no de la página).';
    }
    if (ok(yt) && ok(nocookie) && ok(thumb) && ok(gv) && state.lastPlayerState !== 1) {
      return '- La red básica responde, pero el video no arrancó. Puede ser bloqueo intermitente de servidores de video (*.googlevideo.com), restricción temporal o política de la PC/red. Prueba el enlace del video en youtube.com en la misma PC para confirmar.';
    }
    return '- No se detectó una sola causa clara. Revisa las pruebas de red de arriba y prueba el enlace en youtube.com en la misma PC.';
  }

  async function runDiagnostic(reason) {
    const baseReason = reason || 'manual';
    showDiag(buildDiagnosticText(baseReason) + '\n\nProbando red... espera un momento.');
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
    showDiag(buildDiagnosticText(baseReason, results));
    setStatus('Diagnóstico listo. Copia el texto y envíamelo.', true);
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

  // Sin reintento automático/botón de reintento en YouTube: se usa Diagnóstico para ver la causa.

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

    btn.addEventListener('click', () => {
      try {
        showYouTubeView();
        if (!state.ready) {
          state.ready = true;
          setStatus('Busca un video para reproducir.');
        }
      } catch (error) {
        console.error(error);
        setStatus('No se pudo abrir YouTube. La página sigue funcionando.', true);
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
    if (diagnoseBtn) diagnoseBtn.addEventListener('click', () => {
      runDiagnostic().catch(error => {
        showDiag(buildDiagnosticText('manual-error') + '\n\nError ejecutando diagnóstico: ' + (error && error.message ? error.message : error));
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

  async function runSearch() {
    const input = $('youtube-search-input');
    if (!input) return;
    const query = input.value.trim();
    if (!query) {
      setStatus('Escribe algo para buscar videos.');
      return;
    }
    state.lastQuery = query;
    setStatus('Buscando en YouTube…');
    renderResults([]);

    const workerBase = getWorkerBase();
    const url = workerBase + '/youtube-search?q=' + encodeURIComponent(query);

    let response;
    try {
      response = await fetch(url);
    } catch (error) {
      setStatus('No se pudo conectar con YouTube. Revisa la conexión o las restricciones de la red.', true);
      return;
    }

    let data;
    try {
      data = await response.json();
    } catch (error) {
      setStatus('Respuesta inválida de YouTube.', true);
      return;
    }

    if (!response.ok) {
      const reason = data && data.error && data.error.message ? data.error.message : 'error desconocido';
      setStatus('YouTube no permitió la búsqueda: ' + reason, true);
      return;
    }

    const items = (data.items || []).filter(item => item.id && item.id.videoId);
    if (!items.length) {
      setStatus('No se encontraron videos disponibles para reproducir aquí.');
      return;
    }
    setStatus('');
    renderResults(items);
  }

  function renderResults(items) {
    const container = $('youtube-results');
    if (!container) return;
    container.innerHTML = '';
    items.forEach(item => {
      const videoId = item.id.videoId;
      const title = item.snippet && item.snippet.title ? item.snippet.title : 'Video';
      const channel = item.snippet && item.snippet.channelTitle ? item.snippet.channelTitle : '';
      const thumb = item.snippet && item.snippet.thumbnails && (item.snippet.thumbnails.medium || item.snippet.thumbnails.default);
      const thumbUrl = thumb ? thumb.url : '';

      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'youtube-card';
      card.dataset.videoId = videoId;
      card.title = 'Reproducir: ' + title;

      const img = document.createElement('img');
      img.className = 'youtube-thumb';
      img.alt = '';
      img.loading = 'lazy';
      if (thumbUrl) img.src = thumbUrl;

      const meta = document.createElement('div');
      meta.className = 'youtube-meta';
      const name = document.createElement('strong');
      name.textContent = title;
      const sub = document.createElement('span');
      sub.textContent = channel;
      meta.append(name, sub);

      card.append(img, meta);
      card.addEventListener('click', () => {
        playVideo(videoId, title, channel);
      });
      container.appendChild(card);
    });
  }

  function stopFallbackVideo() {
    state.fallbackActive = false;
    if (state.fallbackVideoEl) {
      try { state.fallbackVideoEl.pause(); } catch (e) {}
      try { state.fallbackVideoEl.removeAttribute('src'); state.fallbackVideoEl.load(); } catch (e) {}
      try { state.fallbackVideoEl.remove(); } catch (e) {}
      state.fallbackVideoEl = null;
    }
  }

  function workerProxyVideoUrl(mediaUrl) {
    return getWorkerBase() + '/youtube-video?url=' + encodeURIComponent(mediaUrl);
  }

  async function attemptPlanB(videoId, reason) {
    if (!videoId || state.fallbackTriedFor === videoId) return;
    state.fallbackTriedFor = videoId;
    clearWatchdog();
    setStatus('Este video esta tardando/bloqueado. Intentando abrir por plan B (ruta alternativa)...');
    showDiag(buildDiagnosticText('plan-b:' + (reason || 'auto')) + '\n\nPlan B: buscando stream alternativo por el worker...');
    try {
      const r = await fetch(getWorkerBase() + '/youtube-stream?id=' + encodeURIComponent(videoId), { method: 'GET' });
      const text = await r.text();
      let data = null;
      try { data = JSON.parse(text); } catch (e) { data = null; }
      if (!r.ok || !data || !data.url) {
        const msg = (data && data.error && data.error.message) ? data.error.message : ('HTTP ' + r.status);
        throw new Error(msg);
      }
      if (state.currentVideoId !== videoId) return; // user switched video

      // Stop iframe player to avoid double audio
      try { if (state.player && typeof state.player.stopVideo === 'function') state.player.stopVideo(); } catch (e) {}
      try { if (state.player && typeof state.player.destroy === 'function') state.player.destroy(); } catch (e) {}
      state.player = null;
      state.playerReady = false;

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
      video.src = workerProxyVideoUrl(data.url);
      host.appendChild(video);
      state.fallbackVideoEl = video;
      state.fallbackActive = true;

      video.addEventListener('playing', () => {
        if (state.currentVideoId !== videoId) return;
        clearWatchdog();
        setStatus('Reproduciendo por plan B (ruta alternativa).');
        showDiag(buildDiagnosticText('plan-b-ok:' + (data.source || 'worker')) + '\nfuente_stream: ' + (data.source || '') + '\ncalidad: ' + (data.quality || '') + '\ntipo: ' + (data.mimeType || ''));
      });
      video.addEventListener('waiting', () => {
        if (state.currentVideoId !== videoId || !state.fallbackActive) return;
        setStatus('Plan B: cargando video por ruta alternativa...');
      });
      video.addEventListener('error', () => {
        if (state.currentVideoId !== videoId) return;
        const mediaErr = video.error ? ('code=' + video.error.code) : 'desconocido';
        setStatus('Plan B no pudo reproducir este video. (bloqueo/red/formato)', true);
        showDiag(buildDiagnosticText('plan-b-video-error') + '\nmedia_error: ' + mediaErr + '\nfuente_stream: ' + (data.source || ''));
      });

      // Try to start playback (click/tap gesture already happened)
      try { const p = video.play(); if (p && typeof p.catch === 'function') p.catch(() => {}); } catch (e) {}
    } catch (error) {
      console.error('Plan B YouTube error:', error);
      setStatus('No se pudo abrir por plan B. Motivo: ' + (error && error.message ? error.message : error), true);
      showDiag(buildDiagnosticText('plan-b-error') + '\n\nError plan B: ' + (error && error.message ? error.message : error));
      runDiagnostic('plan-b-error').catch(() => {});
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
      setStatus('No se pudo cargar el reproductor de YouTube (puede estar bloqueado en esta red). La página sigue funcionando.', true);
      showDiag(buildDiagnosticText('script-error'));
    };
    document.head.appendChild(script);

    setTimeout(() => {
      if (!state.playerReady && !state.apiLoadFailed && state.pendingVideoId) {
        if (!window.YT || !window.YT.Player) {
          setStatus('El reproductor de YouTube está tardando en cargar. Puede estar bloqueado en esta red.', true);
          showDiag(buildDiagnosticText('api-timeout'));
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
      showDiag(buildDiagnosticText('player-create-error:' + (error && error.message ? error.message : error)));
    }
  }

  function handlePlayerError(code) {
    state.lastErrorCode = code;
    clearWatchdog();
    state.playerReady = Boolean(state.player);
    let message = 'Este video no se puede reproducir aquí. Prueba con otro.';
    let cause = '';
    if (code === 2) { message = 'El video no es válido (ID/parámetro).'; cause = 'Solicitud inválida del reproductor.'; }
    else if (code === 5) { message = 'El reproductor no pudo reproducir este video.'; cause = 'Error interno del reproductor HTML5 (a veces formato/codec/red).'; }
    else if (code === 100) { message = 'Este video no está disponible.'; cause = 'Video eliminado o privado.'; }
    else if (code === 101 || code === 150) { message = 'Este video no permite reproducción embebida aquí.'; cause = 'El dueño bloqueó la inserción o hay restricción de edad/región.'; }
    else { cause = 'Error desconocido del reproductor.'; }
    setStatus(message + ' Pulsa "Diagnóstico" para ver detalles.', true);
    showDiag(buildDiagnosticText('player-error:' + code + '\ncausa_probable: ' + cause));
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', safeInit);
  } else {
    safeInit();
  }
})();
