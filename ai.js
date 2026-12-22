(() => {
  'use strict';

  const STORAGE_KEY = 'mi_spotify_ai_chats_v1';
  const state = { ready: false, busy: false, chats: [], activeId: null };

  function $(id) { return document.getElementById(id); }
  function getWorkerBase() {
    try {
      return String(localStorage.getItem('spotify_proxy') || 'https://flat-poetry-5513.gerardoangecala.workers.dev').trim().replace(/\/+$/, '');
    } catch (e) {
      return 'https://flat-poetry-5513.gerardoangecala.workers.dev';
    }
  }

  function uid() { return 'c_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8); }
  function now() { return Date.now(); }

  function loadChats() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      state.chats = Array.isArray(arr) ? arr.filter(c => c && c.id) : [];
    } catch (e) {
      state.chats = [];
    }
    if (!state.chats.length) createChat('Nuevo chat', false);
    if (!state.activeId || !state.chats.find(c => c.id === state.activeId)) {
      state.activeId = state.chats[0].id;
    }
  }

  function saveChats() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state.chats.slice(0, 30))); } catch (e) {}
  }

  function activeChat() {
    return state.chats.find(c => c.id === state.activeId) || state.chats[0] || null;
  }

  function createChat(name, shouldRender) {
    const chat = { id: uid(), name: name || 'Nuevo chat', createdAt: now(), updatedAt: now(), messages: [] };
    state.chats.unshift(chat);
    state.activeId = chat.id;
    saveChats();
    if (shouldRender) { renderChatList(); renderMessages(); setStatus(''); }
    return chat;
  }

  function deleteChat(id) {
    const idx = state.chats.findIndex(c => c.id === id);
    if (idx === -1) return;
    state.chats.splice(idx, 1);
    if (!state.chats.length) createChat('Nuevo chat', false);
    if (state.activeId === id) state.activeId = state.chats[0].id;
    saveChats();
    renderChatList();
    renderMessages();
    setStatus('');
  }

  function renameActiveFromFirstMessage() {
    const chat = activeChat();
    if (!chat || chat.name !== 'Nuevo chat') return;
    const first = (chat.messages || []).find(m => m.role === 'user');
    if (!first) return;
    chat.name = String(first.text || 'Nuevo chat').trim().slice(0, 32) || 'Nuevo chat';
    chat.updatedAt = now();
    saveChats();
    renderChatList();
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

  function renderMessages() {
    const box = $('ai-messages');
    if (!box) return;
    box.innerHTML = '';
    const chat = activeChat();
    const items = (chat && chat.messages && chat.messages.length) ? chat.messages : [{ role: 'assistant', text: 'Hola, soy tu asistente IA. ¿En qué te ayudo?' }];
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

  function renderChatList() {
    const list = $('ai-chat-list');
    if (!list) return;
    list.innerHTML = '';
    state.chats.forEach(chat => {
      const item = document.createElement('div');
      item.className = 'ai-chat-item' + (chat.id === state.activeId ? ' active' : '');
      item.title = chat.name || 'Chat';

      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'ai-chat-open';
      open.textContent = chat.name || 'Chat';
      open.addEventListener('click', (e) => {
        e.preventDefault(); e.stopPropagation();
        state.activeId = chat.id;
        saveChats();
        renderChatList();
        renderMessages();
        setStatus('');
      });

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'ai-chat-delete';
      del.title = 'Eliminar chat';
      del.setAttribute('aria-label', 'Eliminar chat');
      del.textContent = '×';
      del.addEventListener('click', (e) => {
        e.preventDefault(); e.stopPropagation();
        deleteChat(chat.id);
      });

      item.append(open, del);
      list.appendChild(item);
    });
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
    const spotifySidebar = $('spotify-sidebar');
    const aiSidebar = $('ai-sidebar');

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
    if (spotifySidebar) spotifySidebar.hidden = true;
    if (aiSidebar) aiSidebar.hidden = false;
    document.querySelectorAll('.playlist-card.active').forEach(card => card.classList.remove('active'));
    renderChatList();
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
    const spotifySidebar = $('spotify-sidebar');
    const aiSidebar = $('ai-sidebar');
    if (ai) ai.hidden = true;
    if (aiBtn) aiBtn.classList.remove('active');
    if (layout) layout.classList.remove('ai-mode');
    document.body.classList.remove('ai-mode');
    if (tracks) { tracks.style.display = ''; tracks.hidden = false; }
    if (searchRow) searchRow.style.display = '';
    if (playerBar) playerBar.style.display = '';
    if (spotifySidebar) spotifySidebar.hidden = false;
    if (aiSidebar) aiSidebar.hidden = true;
  }

  async function ask() {
    if (state.busy) return;
    const input = $('ai-input');
    const btn = $('ai-send-btn');
    const chat = activeChat();
    if (!chat) return;
    const prompt = input ? String(input.value || '').trim() : '';
    if (!prompt) { setStatus('Escribe un mensaje.', true); return; }

    chat.messages.push({ role: 'user', text: prompt });
    chat.updatedAt = now();
    renameActiveFromFirstMessage();
    if (input) input.value = '';
    saveChats();
    renderChatList();
    renderMessages();

    state.busy = true;
    if (btn) { btn.disabled = true; btn.textContent = 'Pensando...'; }
    setStatus('Pensando...');

    try {
      const history = chat.messages.slice(-10).map(m => ({ role: m.role === 'user' ? 'user' : 'model', text: m.text }));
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
      chat.messages.push({ role: 'assistant', text: data.answer || 'Sin respuesta.' });
      chat.updatedAt = now();
      saveChats();
      setStatus('');
      renderChatList();
      renderMessages();
    } catch (error) {
      console.error('AI chat error:', error);
      setStatus((error && error.message) ? error.message : 'No se pudo obtener respuesta.', true);
    } finally {
      state.busy = false;
      if (btn) { btn.disabled = false; btn.textContent = 'Enviar'; }
    }
  }

  function clearChat() {
    const chat = activeChat();
    if (!chat) return;
    chat.messages = [];
    chat.updatedAt = now();
    saveChats();
    setStatus('');
    renderMessages();
  }

  function init() {
    if (state.ready) return;
    const aiBtn = $('ai-btn');
    const sendBtn = $('ai-send-btn');
    const input = $('ai-input');
    const clearBtn = $('ai-clear-btn');
    const newChatBtn = $('ai-new-chat-btn');
    if (!aiBtn) return;

    loadChats();
    renderChatList();
    renderMessages();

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
    if (newChatBtn) newChatBtn.addEventListener('click', () => { createChat('Nuevo chat', true); const i=$('ai-input'); if(i) try{i.focus();}catch(e){} });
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
