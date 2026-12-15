const YOUTUBE_API_KEY_STORAGE = 'youtube_api_key_v1';

function getYouTubeApiKey() {
  try {
    return String(localStorage.getItem(YOUTUBE_API_KEY_STORAGE) || '').trim();
  } catch (error) {
    return '';
  }
}

function setYouTubeApiKey(value) {
  const clean = String(value || '').trim();
  try {
    if (clean) localStorage.setItem(YOUTUBE_API_KEY_STORAGE, clean);
    else localStorage.removeItem(YOUTUBE_API_KEY_STORAGE);
  } catch (error) {}
  return clean;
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
    lastQuery: ''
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

  function showYouTubeView() {
    const tracks = $('tracks');
    const yt = $('youtube-view');
    const title = $('playlist-title');
    const searchRow = document.querySelector('.search-row');
    const homeBtn = $('home-btn');
    const ytBtn = $('youtube-btn');
    const layout = $('app-screen');
    if (tracks) tracks.hidden = true;
    if (yt) yt.hidden = false;
    if (title) title.textContent = 'YouTube';
    if (searchRow) searchRow.style.display = 'none';
    if (homeBtn) homeBtn.classList.remove('active');
    if (ytBtn) ytBtn.classList.add('active');
    if (layout) layout.classList.add('youtube-mode');
    document.body.classList.add('youtube-mode');
    document.querySelectorAll('.playlist-card.active').forEach(card => card.classList.remove('active'));
  }

  function hideYouTubeView() {
    const tracks = $('tracks');
    const yt = $('youtube-view');
    const searchRow = document.querySelector('.search-row');
    const ytBtn = $('youtube-btn');
    const layout = $('app-screen');
    if (yt) yt.hidden = true;
    if (tracks) tracks.hidden = false;
    if (searchRow) searchRow.style.display = '';
    if (ytBtn) ytBtn.classList.remove('active');
    if (layout) layout.classList.remove('youtube-mode');
    document.body.classList.remove('youtube-mode');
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

  function init() {
    const btn = $('youtube-btn');
    const searchBtn = $('youtube-search-btn');
    const input = $('youtube-search-input');
    const homeBtn = $('home-btn');
    const playlists = $('playlists');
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
    const apiKey = getYouTubeApiKey();
    if (!apiKey) {
      const entered = window.prompt('Pega tu clave de API de YouTube (se guardará solo en este navegador):', '');
      if (entered === null) return;
      const saved = setYouTubeApiKey(entered);
      if (!saved) {
        setStatus('Falta la clave de API de YouTube para poder buscar.', true);
        return;
      }
    }
    const key = getYouTubeApiKey();
    state.lastQuery = query;
    setStatus('Buscando en YouTube…');
    renderResults([]);

    const url = 'https://www.googleapis.com/youtube/v3/search'
      + '?part=snippet&type=video&maxResults=12&videoEmbeddable=true&videoSyndicated=true&safeSearch=moderate'
      + '&q=' + encodeURIComponent(query)
      + '&key=' + encodeURIComponent(key);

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

  function playVideo(videoId, title, channel) {
    if (!videoId) return;
    const wrap = $('youtube-player-wrap');
    if (wrap) wrap.hidden = false;
    setNowTitle((title || 'Video') + (channel ? ' — ' + channel : ''));
    setStatus('Cargando video…');

    if (state.apiLoadFailed) {
      setStatus('No se pudo cargar el reproductor de YouTube en esta red/PC. La página sigue funcionando.', true);
      return;
    }

    if (state.playerReady && state.player && typeof state.player.loadVideoById === 'function') {
      try {
        state.player.loadVideoById(videoId);
        setStatus('');
        return;
      } catch (error) {
        console.error(error);
        // fall through to recreate
      }
    }

    if (window.YT && window.YT.Player) {
      createPlayer(videoId);
      return;
    }

    state.pendingVideoId = videoId;
    loadYouTubeApi();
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
    };
    document.head.appendChild(script);

    // Safety timeout in case script is blocked silently
    setTimeout(() => {
      if (!state.playerReady && !state.apiLoadFailed && state.pendingVideoId) {
        // still waiting; don't hard-fail, but inform
        if (!window.YT || !window.YT.Player) {
          setStatus('El reproductor de YouTube está tardando en cargar. Puede estar bloqueado en esta red.', true);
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
            // -1 unstarted, 0 ended, 1 playing, 2 paused, 3 buffering, 5 cued
            if (event && event.data === 1) setStatus('');
          }
        }
      });
    } catch (error) {
      console.error(error);
      state.playerReady = false;
      state.player = null;
      setStatus('No se pudo iniciar el reproductor de YouTube. Prueba con otro video.', true);
    }
  }

  function handlePlayerError(code) {
    state.playerReady = Boolean(state.player);
    let message = 'Este video no se puede reproducir aquí. Prueba con otro.';
    if (code === 2) message = 'El video no es válido. Prueba con otro.';
    else if (code === 5) message = 'El reproductor no pudo reproducir este video. Prueba con otro.';
    else if (code === 100) message = 'Este video no está disponible. Prueba con otro.';
    else if (code === 101 || code === 150) message = 'Este video no permite reproducción aquí (restringido o bloqueado para insertar). Prueba con otro.';
    setStatus(message, true);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', safeInit);
  } else {
    safeInit();
  }
})();
