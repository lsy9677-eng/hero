'use strict';
(function () {
  let KEY = new URLSearchParams(location.search).get('key') || '';
  try { if (KEY) localStorage.setItem('gemi_key', KEY); else KEY = localStorage.getItem('gemi_key') || ''; } catch (e) {}
  const listeners = new Map();
  const on = (ch) => (cb) => {
    if (!listeners.has(ch)) listeners.set(ch, new Set());
    listeners.get(ch).add(cb);
    return () => listeners.get(ch).delete(cb);
  };
  const call = (ch, payload) => fetch('/api/' + encodeURIComponent(ch), {
    method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Gemi-Key': KEY },
    body: JSON.stringify({ payload }),
  }).then(r => { if (r.status === 401) { location.replace('/'); throw new Error('unauthorized'); } return r.json(); }).then(j => j.result);
  const fire = (ch, payload) => { call(ch, payload).catch(() => {}); };

  let es = null, lastId = null;
  function connect() {
    if (es) { try { es.close(); } catch (e) {} }
    es = new EventSource('/events?key=' + encodeURIComponent(KEY) + (lastId == null ? '' : '&since=' + lastId));
    es.onmessage = (ev) => {
      if (ev.lastEventId) lastId = Number(ev.lastEventId);
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.ch === 'web:resync') { location.reload(); return; }
      const set = listeners.get(m.ch);
      if (set) for (const cb of set) { try { cb(m.payload); } catch (e) {} }
    };
    es.onerror = () => { setTimeout(connect, 2000); };
  }
  connect();

  window.GEMI_WEB = true;
  window.GEMI_KEY = KEY;
  window.gemi = {
    history: () => call('chat:history'),
    state: () => call('app:state'),
    send: (text, replyTo, files) => fire('chat:send', { text, replyTo, files }),
    clearChat: () => call('chat:clear'),
    sessions: () => call('sessions:list'),
    sessionReply: (p) => fire('session:reply', p),
    sessionLater: (n) => fire('session:later', n),
    sessionNext: () => fire('session:next'),
    sessionStop: (sid) => fire('session:stop', sid),
    onSessions: on('sessions:update'),
    waiting: () => call('waiting:list'),
    waitingOpen: (n) => fire('waiting:open', n),
    pendingCount: () => call('pending:count'),
    batchStart: (k) => fire('batch:start', k),
    batchStop: () => fire('batch:stop'),
    onPending: on('pending:update'),
    onFocusCard: on('chat:focus'),
    projects: () => call('project:list'),
    projectRemove: (id) => fire('project:remove', id),
    onProjects: on('project:update'),
    later: () => call('later:list'),
    laterAdd: (c) => fire('later:add', c),
    laterToggle: (id) => fire('later:toggle', id),
    laterRemove: (id) => fire('later:remove', id),
    onLater: on('later:update'),
    autos: () => call('auto:list'),
    autoAdd: (j) => fire('auto:add', j),
    autoUpdate: (id, patch) => fire('auto:update', { id, patch }),
    autoRemove: (id) => fire('auto:remove', id),
    autoRun: (id) => fire('auto:run', id),
    autoAsk: (n, ok) => fire('auto:ask', { n, ok }),
    onAutos: on('auto:update'),
    permGet: () => call('perm:get'),
    permSet: (b) => call('perm:set', b),
    permReset: () => call('perm:reset'),
    pickFiles: () => Promise.resolve([]),
    pasteFile: (name, data) => call('file:paste', { name, data }),
    viewFile: (n, p) => call('file:view', { n, path: p }),
    saveFile: (n, p, content) => call('file:save', { n, path: p, content }),
    openFile: () => {},
    openUrl: (u) => window.open(u, '_blank'),
    openFolder: () => {},
    models: () => call('model:list'),
    usage: () => call('usage:get'),
    usageRefresh: () => fire('usage:refresh'),
    onUsage: on('usage:update'),
    settingsGet: () => call('settings:get'),
    settingsSave: (p) => call('settings:save', p),
    createShortcuts: () => Promise.resolve({ ok: false }),
    winVoice: () => {},
    phoneInfo: () => Promise.resolve(null),
    phoneAlerts: (p) => call('phone:alerts', p),
    phoneTest: () => fire('phone:test'),
    screens: () => call('screen:list'),
    uploadFile: async (file) => fetch('/upload', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'X-Gemi-Key': KEY, 'X-Gemi-File': encodeURIComponent(file.name || 'file'), 'Content-Type': 'application/octet-stream' },
      body: file,
    }).then(r => r.json()),
    restartAssistant: () => fire('gemi:restart'),
    markRead: () => {},
    onAppend: on('chat:append'),
    onDelta: on('gemi:delta'),
    onTyping: on('gemi:typing'),
    onStatus: on('gemi:status'),
    onPresence: on('gemi:presence'),
  };
})();
