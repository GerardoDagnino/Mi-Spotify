(() => {
  'use strict';

  const state = { ready: false, busy: false, messages: [] };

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

  function isActive() {
    const v = $('ai-view');
    return Boolean(v && !v.hidden);
  }

  function escapeHtml(s) {
    return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  function renderMessages() {
    const box = $('ai-messages');
    if (!box) return;
    box.innerHTML = '';
    const items = state.messages.length ? state.messages : [{ role: 'assistant', text: 'Hola, soy tu asistente IA. En que te ayudo?' }];
    items.forEach(m => {
      const row = document.createElement('div');
      row.className = 'ai-msg ' + (m.role === 'user' ? 'ai-msg-user' : 'ai-msg-bot');
      const bubble = document.createElement('div');
      bubble.className = 'ai-msg-bubble';
      bubble.textContent = m.text;
      row.appendChild(bubble);
      box.appendChild(row);
    });
    box.scrollTop = box.scrollHeight;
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
    if (tracks) { tracks.hidden = true; tracks.style.display = 'none'; }
    if (yt) yt.hidden = true;
    if (ai) ai.hidden = false;
    if (title) { title.textContent = 'Modo IA'; title.style.display = ''; }
    if (searchRow) searchRow.style.display = 'none';
    if (homeBtn) homeBtn.classList.remove('active');
    if (ytBtn) ytBtn.classList.remove('active');
    if (aiBtn) aiBtn.classList.add('active');
    if (layout) { layout.classList.remove('youtube-mode'); layout.classList.add('ai-mode'); }
    document.body.classList.remove('youtube-mode');
    document.body.classList.add('ai-mode');
    if (playerBar) playerBar.style.display = 'none';
    document.querySelectorAll('.playlist-card.active').forEach(card => card.classList.remove('active'));
    renderMessages();
    const input = $('ai-input');
    if (input) try { input.focus(); } catch (e) {}
  }

  function hideAIView() {
    const ai = $('ai-view');
    const aiBtn = $('ai-btn');
    const layout = $('app-screen');
    const tracks = $('tracks');
    const searchRow = document.querySelector('.search-row');
    const playerBar = $('player-bar');
    if (ai) ai.hidden = true;
    if (aiBtn) aiBtn.classList.remove('active');
    if (layout) layout.classList.remove('ai-mode');
    document.body.classList.remove('ai-mode');
    if (tracks) { tracks.style.display = ''; tracks.hidden = false; }
    if (searchRow) searchRow.style.display = '';
    if (playerBar) playerBar.style.display = '';
  }

  async function ask() {
    if (state.busy) return;
    const input = $('ai-input');
    const btn = $('ai-send-btn');
    const prompt = input ? String(input.value || '').trim() : '';
    if (!prompt) { setStatus('Escribe un mensaje.', true); return; }

    state.messages.push({ role: 'user', text: prompt });
    if (input) input.value = '';
    renderMessages();

    state.busy = true;
    if (btn) { btn.disabled = true; btn.textContent = 'Pensando...'; }
    setStatus('Pensando...');

    try {
      // send short history for context
      const history = state.messages.slice(-10).map(m => ({ role: m.role === 'user' ? 'user' : 'model', text: m.text }));
      const r = await fetch(getWorkerBase() + '/ai-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, messages: history })
      });
      const text = await r.text();
      let data = null;
      try { data = JSON.parse(text); } catch (e) { data = null; }
      if (!r.ok || !data || data.error) {
        const msg = (data && data.error && data.error.message) ? data.error.message : ('Error HTTP ' + r.status);
        throw new Error(msg);
      }
      state.messages.push({ role: 'assistant', text: data.answer || 'Sin respuesta.' });
      setStatus('');
      renderMessages();
    } catch (error) {
      console.error('AI chat error:', error);
      setStatus((error && error.message) ? error.message : 'No se pudo obtener respuesta.', true);
      // remove last user message? keep it so user sees what they asked
    } finally {
      state.busy = false;
      if (btn) { btn.disabled = false; btn.textContent = 'Enviar'; }
    }
  }

  function clearChat() {
    state.messages = [];
    setStatus('');
    renderMessages();
  }

  function init() {
    if (state.ready) return;
    const aiBtn = $('ai-btn');
    const sendBtn = $('ai-send-btn');
    const input = $('ai-input');
    const clearBtn = $('ai-clear-btn');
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
    if (clearBtn) clearBtn.addEventListener('click', clearChat);
    if (input) {
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          ask();
        }
      });
    }

    state.ready = true;
    renderMessages();
  }

  window.showAIView = showAIView;
  window.hideAIView = hideAIView;

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
