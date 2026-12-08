'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const on = (ch) => (cb) => {
  const h = (e, payload) => cb(payload);
  ipcRenderer.on(ch, h);
  return () => ipcRenderer.removeListener(ch, h);
};

contextBridge.exposeInMainWorld('gemi', {
  history: () => ipcRenderer.invoke('chat:history'),
  state: () => ipcRenderer.invoke('app:state'),
  send: (text, replyTo, files) => ipcRenderer.send('chat:send', { text, replyTo, files }),
  clearChat: () => ipcRenderer.invoke('chat:clear'),

  // 워커 세션
  sessions: () => ipcRenderer.invoke('sessions:list'),
  sessionReply: (payload) => ipcRenderer.send('session:reply', payload),
  sessionLater: (n) => ipcRenderer.send('session:later', n),
  sessionNext: () => ipcRenderer.send('session:next'),
  sessionStop: (sid) => ipcRenderer.send('session:stop', sid),
  onSessions: on('sessions:update'),

  // 대기 카드 & 모아보기
  waiting: () => ipcRenderer.invoke('waiting:list'),
  waitingOpen: (n) => ipcRenderer.send('waiting:open', n),
  pendingCount: () => ipcRenderer.invoke('pending:count'),
  batchStart: (kind) => ipcRenderer.send('batch:start', kind),
  batchStop: () => ipcRenderer.send('batch:stop'),
  onPending: on('pending:update'),
  onFocusCard: on('chat:focus'),

  // 프로젝트 & 나중에 할 일
  projects: () => ipcRenderer.invoke('project:list'),
  projectRemove: (id) => ipcRenderer.send('project:remove', id),
  onProjects: on('project:update'),
  later: () => ipcRenderer.invoke('later:list'),
  laterAdd: (card) => ipcRenderer.send('later:add', card),
  laterToggle: (id) => ipcRenderer.send('later:toggle', id),
  laterRemove: (id) => ipcRenderer.send('later:remove', id),
  onLater: on('later:update'),

  // 고정 업무 (자동화)
  autos: () => ipcRenderer.invoke('auto:list'),
  autoAdd: (job) => ipcRenderer.send('auto:add', job),
  autoUpdate: (id, patch) => ipcRenderer.send('auto:update', { id, patch }),
  autoRemove: (id) => ipcRenderer.send('auto:remove', id),
  autoRun: (id) => ipcRenderer.send('auto:run', id),
  autoAsk: (n, ok) => ipcRenderer.send('auto:ask', { n, ok }),
  onAutos: on('auto:update'),

  // 권한 지킴이
  permGet: () => ipcRenderer.invoke('perm:get'),
  permSet: (b) => ipcRenderer.invoke('perm:set', b),
  permReset: () => ipcRenderer.invoke('perm:reset'),

  // 파일·링크
  pickFiles: () => ipcRenderer.invoke('file:pick'),
  pasteFile: (name, data) => ipcRenderer.invoke('file:paste', { name, data }),
  viewFile: (n, p) => ipcRenderer.invoke('file:view', { n, path: p }),
  saveFile: (n, p, content) => ipcRenderer.invoke('file:save', { n, path: p, content }),
  openFile: (p) => ipcRenderer.send('file:open', p),
  openUrl: (url) => ipcRenderer.send('url:open', url),
  openFolder: (which) => ipcRenderer.send('folder:open', which),

  // 모델·사용량·설정·휴대폰 접속
  models: () => ipcRenderer.invoke('model:list'),
  usage: () => ipcRenderer.invoke('usage:get'),
  usageRefresh: () => ipcRenderer.send('usage:refresh'),
  onUsage: on('usage:update'),
  settingsGet: () => ipcRenderer.invoke('settings:get'),
  settingsSave: (patch) => ipcRenderer.invoke('settings:save', patch),
  createShortcuts: () => ipcRenderer.invoke('shortcuts:create'),
  winVoice: () => ipcRenderer.send('voice:win'),
  phoneInfo: () => ipcRenderer.invoke('phone:info'),
  phoneAlerts: (patch) => ipcRenderer.invoke('phone:alerts', patch),
  phoneTest: () => ipcRenderer.send('phone:test'),
  screens: () => ipcRenderer.invoke('screen:list'),
  uploadFile: () => Promise.resolve(null),
  restartAssistant: () => ipcRenderer.send('gemi:restart'),

  // 실시간 이벤트
  markRead: () => ipcRenderer.send('win:focus-read'),
  onAppend: on('chat:append'),
  onDelta: on('gemi:delta'),
  onTyping: on('gemi:typing'),
  onStatus: on('gemi:status'),
  onPresence: on('gemi:presence'),
});
