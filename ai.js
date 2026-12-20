(() => {
  'use strict';

  const state = { ready: false, busy: false };

  function $(id) { return document.getElementById(id); }
  function getWorkerBase() {
    try {
      return String(localStorage.getItem('spotify_proxy') || 'https://flat-poetry-5513.gerardoangecala.workers.dev').trim().replace(/\/+$/, '');
    } catch (e) {
      return 'https://flat-poetry-5513.gerardoangecala.workers.dev';
    }
  }

  function setStatus(message, isError) {
    const el = $('ai-status');
    if (!el) return;
    el.textContent = message || '';
    el.hidden = !message;
    el.classList.toggle('error', Boolean(isError));
  }

  function setAnswer(text) {
    const el = $('ai-answer');
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
  }

  function isActive() {
    const v = $('ai-view');
    return Boolean(v && !v.hidden);
  }

  function showAIView() {
    const tracks = $('tracks');
    const yt = $('youtube-view');
    const ai = $('ai-view');
    const title = $('playlist-title');
    const searchRow = document.querySelector('.search-row');
    const homeBtn = $('home-btn');
    const ytBtn = $('youtube-btn');
    const aiBtn = $('ai-btn');
    const layout = $('app-screen');
    const playerBar = $('player-bar');
    if (tracks) tracks.hidden = true;
    if (yt) yt.hidden = true;
    if (ai) ai.hidden = false;
    if (title) { title.textContent = 'Modo IA'; title.style.display = ''; }
    if (searchRow) searchRow.style.display = 'none';
    if (homeBtn) homeBtn.classList.remove('active');
    if (ytBtn) ytBtn.classList.remove('active');
    if (aiBtn) aiBtn.classList.add('active');
    if (layout) layout.classList.remove('youtube-mode');
    document.body.classList.remove('youtube-mode');
    if (playerBar) playerBar.style.display = 'none';
    document.querySelectorAll('.playlist-card.active').forEach(card => card.classList.remove('active'));
  }

  function hideAIView() {
    const ai = $('ai-view');
    const aiBtn = $('ai-btn');
    if (ai) ai.hidden = true;
    if (aiBtn) aiBtn.classList.remove('active');
  }

  async function ask() {
    if (state.busy) return;
    const input = $('ai-input');
    const btn = $('ai-send-btn');
    const prompt = input ? String(input.value || '').trim() : '';
    if (!prompt) { setStatus('Escribe una pregunta.', true); return; }

    state.busy = true;
    if (btn) { btn.disabled = true; btn.textContent = 'Pensando...'; }
    setStatus('Consultando a Gemini...');
    setAnswer('');

    try {
      const r = await fetch(getWorkerBase() + '/ai-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt })
      });
      const text = await r.text();
      let data = null;
      try { data = JSON.parse(text); } catch (e) { data = null; }
      if (!r.ok || !data || data.error) {
        const msg = (data && data.error && data.error.message) ? data.error.message : ('Error HTTP ' + r.status);
        throw new Error(msg);
      }
      setStatus('');
      setAnswer(data.answer || 'Sin respuesta.');
    } catch (error) {
      console.error('AI chat error:', error);
      setStatus((error && error.message) ? error.message : 'No se pudo obtener respuesta.', true);
    } finally {
      state.busy = false;
      if (btn) { btn.disabled = false; btn.textContent = 'Preguntar'; }
    }
  }

  function init() {
    if (state.ready) return;
    const aiBtn = $('ai-btn');
    const sendBtn = $('ai-send-btn');
    const input = $('ai-input');
    if (!aiBtn) return;

    aiBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (typeof window.hideYouTubeView === 'function') window.hideYouTubeView();
      showAIView();
    });

    const homeBtn = $('home-btn');
    const ytBtn = $('youtube-btn');
    if (homeBtn) homeBtn.addEventListener('click', () => { hideAIView(); }, true);
    if (ytBtn) ytBtn.addEventListener('click', () => { hideAIView(); }, true);

    document.addEventListener('click', (e) => {
      const card = e.target && e.target.closest ? e.target.closest('.playlist-card') : null;
      if (card && isActive()) {
        hideAIView();
        const tracks = $('tracks');
        const searchRow = document.querySelector('.search-row');
        const playerBar = $('player-bar');
        const aiBtn2 = $('ai-btn');
        if (tracks) tracks.hidden = false;
        if (searchRow) searchRow.style.display = '';
        if (playerBar) playerBar.style.display = '';
        if (aiBtn2) aiBtn2.classList.remove('active');
      }
    }, true);

    if (sendBtn) sendBtn.addEventListener('click', ask);
    if (input) {
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          ask();
        }
      });
    }

    state.ready = true;
  }

  window.showAIView = showAIView;
  window.hideAIView = hideAIView;

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
