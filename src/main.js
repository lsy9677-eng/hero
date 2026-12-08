'use strict';
const { app, BrowserWindow, ipcMain, Tray, Menu, Notification, nativeImage, shell, globalShortcut, dialog, desktopCapturer, screen, session } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const https = require('https');
const { execFile, spawn } = require('child_process');

const { findAgy, listModels, getUsage, AgySession } = require('./agy');
const GuardRules = require('./guard');
const Sched = require('./automation');
const { startWebServer } = require('./webserver');

const IS_WIN = process.platform === 'win32';
const USER_DIR = app.getPath('userData');
const SETTINGS_FILE = path.join(USER_DIR, 'settings.json');
const LOG_FILE = path.join(USER_DIR, 'gemi.log');
const WEB_FILE = path.join(USER_DIR, 'phone.json');

function readJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { return fallback; }
}
function writeJson(p, obj) {
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(obj, null, 2), 'utf8');
  } catch (e) { log('writeJson fail', p, e.message); }
}
function nowIso() {
  const d = new Date(), p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function log(...a) {
  const line = `[${new Date().toISOString()}] ${a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')}\n`;
  try { fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true }); fs.appendFileSync(LOG_FILE, line, 'utf8'); } catch (e) {}
}

const APP_ROOT = path.resolve(__dirname, '..');
const AUMID = 'local.gemi.assistant';
const ICON_ICO = path.join(APP_ROOT, 'assets', 'gemi.ico');
const ICON_PNG = path.join(APP_ROOT, 'assets', 'gemi.png');
const VOICE_PS1 = path.join(APP_ROOT, 'tools', 'win_voice.ps1');

// 기본 설정: 비서 이름 제미, 호칭 선생님, 모델 Gemini 4 Neon (Medium)
function getSettings() {
  const s = readJson(SETTINGS_FILE, {});
  return {
    assistantName: s.assistantName || '제미',
    honorific: s.honorific || '선생님',
    model: s.model || 'gemini-4-neon-medium',
    agyExe: s.agyExe || '',
    dataDir: s.dataDir || path.join(app.getPath('documents'), '제미'),
    workDir: s.workDir || path.join(app.getPath('documents'), '제미', '작업실'),
    alwaysOnTop: s.alwaysOnTop !== undefined ? !!s.alwaysOnTop : true,
    autoStart: s.autoStart !== undefined ? !!s.autoStart : true,
    hotkey: s.hotkey || 'Alt+Q',
    theme: s.theme || 'kakao',
    phoneAlerts: !!s.phoneAlerts,
    ntfyTopic: s.ntfyTopic || '',
    discordWebhook: s.discordWebhook || '',
    permissions: GuardRules.normPolicy(s.permissions || {}),
  };
}
function saveSettings(patch) {
  const cur = readJson(SETTINGS_FILE, {});
  const next = { ...cur, ...patch };
  writeJson(SETTINGS_FILE, next);
  return getSettings();
}

let SET = getSettings();
let AGY_EXE = findAgy(SET.agyExe);
const DATA_DIR = SET.dataDir;
const WORK_DIR = SET.workDir;
const ATTACH_DIR = path.join(DATA_DIR, '첨부');
const CHAT_FILE = path.join(DATA_DIR, '대화.jsonl');
const STATE_FILE = path.join(DATA_DIR, '.상태.json');
const WORKERS_FILE = path.join(DATA_DIR, '.워커세션.json');
const PROJ_FILE = path.join(DATA_DIR, '프로젝트.json');
const AUTO_FILE = path.join(DATA_DIR, '고정업무.json');
const LATER_FILE = path.join(DATA_DIR, '나중에할일.json');
const PROMPT_TEMPLATE = path.join(__dirname, '..', 'prompts', 'gemi.md');

for (const d of [DATA_DIR, WORK_DIR, ATTACH_DIR]) {
  try { fs.mkdirSync(d, { recursive: true }); } catch (e) {}
}

// ---------------------------------------------------------------- 창·트레이·이벤트 브로드캐스트
let win = null, tray = null, unread = 0;
const webClients = new Set();
const webLog = [];
let webSeq = 0;
const webHandlers = new Map();

function send(ch, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(ch, payload);
  let data;
  try { data = `id: ${++webSeq}\ndata: ${JSON.stringify({ ch, payload })}\n\n`; } catch (e) { return; }
  webLog.push({ seq: webSeq, data });
  if (webLog.length > 500) webLog.splice(0, webLog.length - 500);
  for (const res of webClients) { try { res.write(data); } catch (e) {} }
}
function ipcHandle(ch, fn) { webHandlers.set(ch, { fn, invoke: true }); ipcMain.handle(ch, fn); }
function ipcOn(ch, fn) { webHandlers.set(ch, { fn, invoke: false }); ipcMain.on(ch, fn); }

function makeAppIcon(size = 32, badge = false) {
  const buf = Buffer.alloc(size * size * 4);
  const cx = (size - 1) / 2, cy = (size - 1) / 2, r = size * 0.45;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const dx = x - cx, dy = y - cy;
      if (dx * dx + dy * dy <= r * r) {
        // Gemini 블루-바이올렛 그라데이션 (BGRA)
        const t = x / size;
        buf[i] = Math.round(244 * (1 - t) + 210 * t);     // B
        buf[i + 1] = Math.round(133 * (1 - t) + 100 * t); // G
        buf[i + 2] = Math.round(66 * (1 - t) + 150 * t);  // R
        buf[i + 3] = 255;
      }
      if (badge && x > size * 0.58 && y < size * 0.42) {
        const bdx = x - size * 0.78, bdy = y - size * 0.22;
        if (bdx * bdx + bdy * bdy <= (size * 0.2) ** 2) {
          buf[i] = 0x30; buf[i + 1] = 0x3B; buf[i + 2] = 0xF0; buf[i + 3] = 255;
        }
      }
    }
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

function updateBadge() {
  if (!win || win.isDestroyed()) return;
  try {
    if (unread > 0) win.setOverlayIcon(makeAppIcon(16, true), `안 읽은 메시지 ${unread}`);
    else win.setOverlayIcon(null, '');
  } catch (e) {}
  if (tray) tray.setToolTip(unread ? `${SET.assistantName} · 안 읽은 메시지 ${unread}` : SET.assistantName);
}

function notifyIncoming(title, body) {
  const focused = win && !win.isDestroyed() && win.isFocused() && win.isVisible();
  if (focused) return;
  unread++;
  updateBadge();
  try { win.flashFrame(true); } catch (e) {}
  try {
    const n = new Notification({ title, body: String(body || '').slice(0, 140), icon: makeAppIcon(64, false) });
    n.on('click', () => { if (win) { win.show(); win.focus(); } });
    n.show();
  } catch (e) {}
}

// ---------------------------------------------------------------- 대화 저장
let msgSeq = 0;
function loadChat() {
  const out = [];
  try {
    for (const l of fs.readFileSync(CHAT_FILE, 'utf8').split('\n')) {
      if (!l.trim()) continue;
      try { const o = JSON.parse(l); out.push(o); if (o.n > msgSeq) msgSeq = o.n; } catch (e) {}
    }
  } catch (e) {}
  return out;
}
function saveMsg(m) {
  m.n = ++msgSeq;
  m.t = m.t || nowIso();
  try { fs.appendFileSync(CHAT_FILE, JSON.stringify(m) + '\n', 'utf8'); } catch (e) { log('saveMsg fail', e.message); }
  send('chat:append', m);
  return m;
}

// ---------------------------------------------------------------- 권한 지킴이 (Antigravity PreToolUse 훅)
const Guard = {
  dir: path.join(USER_DIR, 'guard'),
  GRANT_MS: 15 * 60 * 1000,
  policy() { return GuardRules.normPolicy(getSettings().permissions || {}); },
  install() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const guardDest = path.join(this.dir, 'guard.js');
      fs.writeFileSync(guardDest, fs.readFileSync(path.join(__dirname, 'guard.js'), 'utf8'), 'utf8');
      writeJson(path.join(this.dir, 'policy.json'), {
        policy: this.policy(),
        protect: [this.dir, SETTINGS_FILE, path.join(WORK_DIR, '.agents', 'hooks.json')],
        updated: nowIso(),
      });
      // WORK_DIR/.agents/hooks.json 에 PreToolUse 훅 등록
      const hooksPath = path.join(WORK_DIR, '.agents', 'hooks.json');
      const existing = readJson(hooksPath, {});
      const cmd = `node "${guardDest.replace(/\\/g, '/')}"`;
      existing['gemi-guard'] = {
        enabled: true,
        PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: cmd, timeout: 15 }] }],
      };
      writeJson(hooksPath, existing);
    } catch (e) { log('권한 지킴이 설치 실패', e.message); }
  },
  set(cat, level) {
    if (!GuardRules.CAT_IDS.includes(cat) || !GuardRules.LEVELS[level]) return this.policy();
    const next = { ...this.policy(), [cat]: level };
    SET = saveSettings({ permissions: next });
    this.install();
    return next;
  },
  reset() {
    SET = saveSettings({ permissions: { ...GuardRules.DEFAULTS } });
    this.install();
    return this.policy();
  },
  readPending() {
    try {
      return fs.readFileSync(path.join(this.dir, 'pending.jsonl'), 'utf8')
        .split('\n').slice(-200).filter(Boolean)
        .map(l => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean);
    } catch (e) { return []; }
  },
  takeFor(sid) {
    if (!sid) return null;
    const stFile = path.join(this.dir, 'state.json');
    const st = readJson(stFile, {});
    const since = Math.max(st[sid] || 0, Date.now() - 3 * 3600 * 1000);
    const hits = this.readPending().filter(x => x.sid === sid && x.t > since && (x.act === 'ask' || x.act === 'block'));
    if (!hits.length) return null;
    st[sid] = Date.now();
    writeJson(stFile, st);
    const act = hits.some(x => x.act === 'ask') ? 'ask' : 'block';
    const cats = [...new Set(hits.filter(x => x.act === act).flatMap(x => x.cats || []))];
    return { act, cats, names: cats.map(GuardRules.catName), what: hits[hits.length - 1].what || '' };
  },
  grant(sid, cats) {
    const f = path.join(this.dir, 'grants.json');
    const now = Date.now();
    const list = (readJson(f, []) || []).filter(g => g && g.until > now);
    list.push({ sid, cats: cats.filter(c => GuardRules.CAT_IDS.includes(c)), until: now + this.GRANT_MS, at: nowIso() });
    writeJson(f, list);
    log('권한 임시 허락(15분)', sid, cats.join(','));
  },
  view() {
    return {
      cats: GuardRules.CATS,
      levels: GuardRules.LEVELS,
      policy: this.policy(),
      defaults: GuardRules.DEFAULTS,
      recent: this.readPending().slice(-10).reverse().map(x => ({
        t: x.t, act: x.act, names: (x.cats || []).map(GuardRules.catName), what: String(x.what || '').slice(0, 120),
      })),
    };
  },
};
Guard.install();

// ---------------------------------------------------------------- 응답 블록 파서
function parseCard(raw) {
  const s = String(raw || '').trim();
  try { return JSON.parse(s); } catch (e) {}
  const fixed = s.replace(/\\(?!["\\/bfnrt]|u[0-9a-fA-F]{4})/g, '\\\\');
  return JSON.parse(fixed);
}

function splitReply(text) {
  const parts = [];
  const re = /```(session|newsession|tosession|automation|autoask|projectstep|projectask|projectdone|project|later)\s*\n([\s\S]*?)```/g;
  let last = 0, m;
  const pushText = (s) => {
    for (const chunk of s.split(/\n\s*\n/)) {
      const c = chunk.trim();
      if (c) parts.push({ kind: 'text', text: c });
    }
  };
  while ((m = re.exec(text))) {
    pushText(text.slice(last, m.index));
    try { parts.push({ kind: m[1], card: parseCard(m[2]) }); }
    catch (e) { log('블록 파싱 실패', m[1], e.message); pushText(m[0]); }
    last = re.lastIndex;
  }
  pushText(text.slice(last));
  return parts;
}

function renderSystemPrompt() {
  let s = fs.readFileSync(PROMPT_TEMPLATE, 'utf8');
  return s.split('{{NAME}}').join(SET.assistantName)
    .split('{{HONOR}}').join(SET.honorific)
    .split('{{DATA_DIR}}').join(DATA_DIR);
}

function toolStatusLabel(su) {
  const n = su.tool_name || '';
  if (n === 'search_web') return '웹에서 찾아보는 중…';
  if (n === 'read_file') return '자료를 읽는 중…';
  if (n === 'write_file' || n === 'edit_file') return '문서를 정리하는 중…';
  if (n === 'run_command') return '명령을 실행하는 중…';
  return '확인하는 중…';
}

// ---------------------------------------------------------------- 카드 배지 & 대기열 (한 번에 한 장)
const TIERS = ['급함', '보통'], WORKS = ['업무', '개인'], KINDS = ['고르기', '검토'];
const BADGE_GROUPS = ['급한 것', '보안 확인', '업무 고르기', '업무 검토', '개인'];
const PERSONAL_RE = /휴대폰|핸드폰|건강|병원|운동|쇼핑|여행|가족|개인/;
const SNOOZE_MS = 30 * 60 * 1000;
const sinceOf = (m) => String(m.since || m.t || '');

function cardBadge(c) {
  c = c || {};
  const tier = TIERS.includes(c.tier) ? c.tier : (c.now ? '급함' : '보통');
  const work = WORKS.includes(c.work) ? c.work : (PERSONAL_RE.test(String(c.title || '')) ? '개인' : '업무');
  const kind = KINDS.includes(c.kind) ? c.kind : ((Array.isArray(c.replies) && c.replies.some(r => r && (r.open || r.url))) ? '검토' : '고르기');
  return { tier, work, kind, security: c.security === true, group: work === '개인' ? '개인' : '업무 ' + kind };
}
const inGroup = (b, g) => g === '급한 것' ? b.tier === '급함' : g === '보안 확인' ? b.security : b.group === g;

function openSessionCards(hist = loadChat()) {
  const answered = new Set(hist.filter(m => m.kind === 'answer').map(m => m.ref));
  return hist.filter(m => m.kind === 'session' && m.card && !answered.has(m.n));
}

const Batch = {
  kind: null, since: '', fresh: false,
  start(kind) { this.kind = kind; this.since = nowIso(); this.fresh = true; },
  stop() { this.kind = null; this.fresh = false; },
  list(pend) {
    const now = Date.now(), rank = (m) => cardBadge(m.card).tier === '급함' ? 0 : 1;
    return pend.filter(m => inGroup(cardBadge(m.card), this.kind) && !(m.snoozeUntil > now && sinceOf(m) >= this.since))
      .sort((a, b) => rank(a) - rank(b) || sinceOf(b).localeCompare(sinceOf(a)) || b.n - a.n);
  },
};

function queueCard(m) {
  saveMsg({ from: 'sys', kind: 'answer', ref: m.n, choice: 'queued' });
  return saveMsg({ from: 'gemi', kind: 'session', card: m.card, hold: true, since: sinceOf(m), snoozeUntil: m.snoozeUntil || 0 });
}
function showCard(m) {
  saveMsg({ from: 'sys', kind: 'answer', ref: m.n, choice: 'moved' });
  return saveMsg({ from: 'gemi', kind: 'session', card: m.card, since: sinceOf(m), requeued: true });
}
function supersedeOlderCards(sessionKey) {
  if (!sessionKey) return;
  for (const m of openSessionCards()) {
    if (m.card.session === sessionKey || m.card.sessionId === sessionKey) {
      saveMsg({ from: 'sys', kind: 'answer', ref: m.n, choice: 'stale', label: 'superseded' });
    }
  }
}
function pendPayload(pend, current) {
  const groups = {};
  for (const g of BADGE_GROUPS) groups[g] = { n: 0, urgent: 0 };
  for (const m of pend) {
    const b = cardBadge(m.card);
    for (const g of BADGE_GROUPS) if (inGroup(b, g)) { groups[g].n++; if (b.tier === '급함') groups[g].urgent++; }
  }
  let batch = null;
  if (Batch.kind) { const left = Batch.list(pend); batch = { kind: Batch.kind, left: left.length }; }
  return { count: pend.length, current, groups, batch };
}
function queueSummary() {
  const pend = openSessionCards();
  const cur = pend.find(m => !m.hold);
  return pendPayload(pend, cur ? cur.n : null);
}
function syncCardQueue({ afterAnswer = false, force = false } = {}) {
  const pend = openSessionCards().sort((a, b) => sinceOf(b).localeCompare(sinceOf(a)) || b.n - a.n);
  const nowMs = Date.now();
  const ready = pend.filter(m => force || !m.snoozeUntil || m.snoozeUntil <= nowMs);
  const shown = pend.filter(m => !m.hold);
  let current = null;

  if (Batch.kind) {
    const list = Batch.list(pend);
    const top = list[0] || null;
    if (Batch.fresh) {
      Batch.fresh = false;
      for (const m of shown) if (m !== top) queueCard(m);
      current = top && top.hold ? showCard(top) : top;
    } else {
      current = shown.find(m => list.includes(m)) || null;
      for (const m of shown) if (m !== current) queueCard(m);
      if (!current && top) current = showCard(top);
    }
    if (current) {
      send('chat:focus', { n: current.n });
      send('pending:update', pendPayload(openSessionCards(), current.n));
      return current;
    }
    const k = Batch.kind;
    Batch.stop();
    saveMsg({ from: 'sys', kind: 'notice', text: `${k} 카드를 모두 처리했습니다.` });
    return syncCardQueue({ afterAnswer: true });
  }

  if (shown.length && force && ready.length > 1) {
    for (const m of shown) queueCard(m);
    const nextOne = ready.find(m => !shown.some(x => x.n === m.n)) || ready[0];
    current = nextOne ? showCard(nextOne) : null;
    if (current) send('chat:focus', { n: current.n });
  } else if (shown.length) {
    current = shown[0];
    for (const m of shown.slice(1)) queueCard(m);
    if (force) send('chat:focus', { n: current.n });
  } else if (ready[0]) {
    current = showCard(ready[0]);
  }
  send('pending:update', pendPayload(openSessionCards(), current ? current.n : null));
  if (afterAnswer && !current) {
    saveMsg({ from: 'sys', kind: 'notice', text: pend.length ? `지금 답장할 카드가 없습니다. 미룬 ${pend.length}건은 30분 뒤에 다시 올릴게요.` : '답장을 기다리는 보고가 더 없습니다.' });
  }
  return current;
}

// ---------------------------------------------------------------- 제미 (메인 비서)
const Gemi = {
  sess: null, busy: false, queue: [], current: null, primed: false, restarts: 0,

  start() {
    const st = readJson(STATE_FILE, {});
    this.primed = !!st.conversationId;
    this.sess = new AgySession({
      exe: AGY_EXE,
      cwd: WORK_DIR,
      model: SET.model,
      conversationId: st.conversationId || null,
      log,
      onInit: (ev) => {
        if (ev.conversation_id) writeJson(STATE_FILE, { ...readJson(STATE_FILE, {}), conversationId: ev.conversation_id });
        send('gemi:presence', { on: true });
      },
      onDelta: (t) => {
        if (this.current && !this.current.hidden) send('gemi:delta', { text: t });
      },
      onTool: (su) => {
        if (this.current && !this.current.hidden) send('gemi:status', { text: toolStatusLabel(su) });
      },
      onResult: (r) => this.finishTurn(r),
      onExit: (code) => {
        send('gemi:presence', { on: false });
        if (app.isQuitting) return;
        const inflight = this.busy ? this.current : null;
        this.busy = false; this.current = null;
        send('gemi:typing', { on: false });
        this.restarts++;
        if (this.restarts <= 3) {
          if (inflight) this.queue.unshift(inflight);
          setTimeout(() => { this.start(); this.pump(); }, 2000);
        } else {
          send('gemi:status', { text: `${SET.assistantName}가 여러 번 멈췄습니다. 설정에서 재시작을 눌러주세요.`, error: true });
        }
      },
    });
    this.sess.start();
    send('gemi:presence', { on: true });
  },

  restart(fresh = false) {
    if (this.sess) this.sess.stop();
    if (fresh) {
      const st = readJson(STATE_FILE, {});
      delete st.conversationId;
      writeJson(STATE_FILE, st);
    }
    this.busy = false; this.current = null; this.restarts = 0;
    this.start();
    this.pump();
  },

  send(text, { hidden = false, meta = null } = {}) {
    this.queue.push({ text, hidden, meta });
    this.pump();
  },

  pump() {
    if (this.busy || !this.queue.length) return;
    if (!this.sess || !this.sess.alive()) this.start();
    const item = this.queue.shift();
    this.busy = true;
    this.current = item;
    if (!item.hidden) send('gemi:typing', { on: true });
    let content = item.text;
    if (!this.primed) {
      this.primed = true;
      content = `[시스템 지시 - 앞으로 모든 대화에서 반드시 따르세요]\n${renderSystemPrompt()}\n\n---\n\n${content}`;
    }
    this.sess.sendTurn(content);
  },

  finishTurn(res) {
    const cur = this.current;
    this.busy = false;
    this.current = null;
    send('gemi:typing', { on: false });
    send('gemi:status', { text: '' });
    this.restarts = 0;

    if (res.conversationId) {
      writeJson(STATE_FILE, { ...readJson(STATE_FILE, {}), conversationId: res.conversationId });
    }
    if (res.status !== 'SUCCESS' && res.error) {
      saveMsg({ from: 'sys', kind: 'notice', text: `${SET.assistantName} 응답 오류: ${String(res.error).slice(0, 200)}` });
      this.pump();
      return;
    }

    const text = String(res.response || '').trim();
    if (text && text !== '[조용]') {
      const parts = splitReply(text);
      const visible = [];
      for (const p of parts) {
        if (p.kind === 'text') {
          saveMsg({ from: 'gemi', kind: 'text', text: p.text });
          visible.push(p.text);
        } else if (p.kind === 'session') {
          const card = enrichCard(p.card, cur);
          supersedeOlderCards(card.sessionId || card.session);
          const shownNow = openSessionCards().filter(m => !m.hold);
          const hold = shownNow.length > 0 && !card.now;
          saveMsg({ from: 'gemi', kind: 'session', card, ...(hold ? { hold: true } : {}) });
          if (!hold) visible.push(`${card.title || card.session}: ${(card.say || []).join(' ')}`);
          setTimeout(() => syncCardQueue(), 0);
        } else if (p.kind === 'newsession') {
          Workers.start(p.card || {});
        } else if (p.kind === 'tosession') {
          Workers.forward(p.card || {});
        } else if (p.kind === 'project') {
          Projects.start(p.card || {});
        } else if (p.kind === 'projectstep') {
          Projects.step(p.card || {});
        } else if (p.kind === 'projectask' || p.kind === 'projectdone') {
          const pj = p.kind === 'projectask' ? Projects.ask(p.card || {}) : Projects.finish(p.card || {});
          const card = enrichCard({ ...(p.card || {}), project: (pj && pj.title) || p.card.project, sessionId: (pj && pj.sessionId) || null }, cur);
          const hold = openSessionCards().some(m => !m.hold);
          saveMsg({ from: 'gemi', kind: 'session', card, ...(hold ? { hold: true } : {}) });
          if (!hold) visible.push(card.title || '프로젝트 보고');
          setTimeout(() => syncCardQueue(), 0);
        } else if (p.kind === 'autoask') {
          saveMsg({ from: 'gemi', kind: 'autoask', card: Auto.describe(p.card || {}) });
        } else if (p.kind === 'automation') {
          Auto.add(p.card || {});
        } else if (p.kind === 'later') {
          Later.add(p.card || {});
        }
      }
      if (visible.length) {
        notifyIncoming(SET.assistantName, visible.join(' / '));
        pushPhone(SET.assistantName, visible.join(' / '));
      }
    }

    // 제미 본인이 권한 지킴이에 걸려 멈춘 경우 승인 카드 띄우기
    const g = Guard.takeFor(this.sess && this.sess.conversationId);
    if (g && g.act === 'ask') {
      const card = {
        session: SET.assistantName,
        title: SET.assistantName,
        sessionId: this.sess.conversationId,
        gemiSelf: true,
        tier: '급함', work: '업무', kind: '고르기', security: true,
        say: [`${SET.honorific}, ${SET.assistantName}가 ${g.names.join('·')} 직전에 멈췄어요.`, g.what ? `하려던 것: ${g.what.slice(0, 160)}` : '', '허락하시면 바로 실행할게요.'].filter(Boolean),
        replies: [
          { label: '허락, 실행해', text: `허락했어. 아까 멈춘 그 일(${g.names.join('·')}) 그대로 실행해줘.`, grant: g.cats },
          { label: '하지 마', text: '하지 마. 그 일은 멈춰줘.' },
        ],
        guard: g,
      };
      const hold = openSessionCards().some(m => !m.hold);
      saveMsg({ from: 'gemi', kind: 'session', card, ...(hold ? { hold: true } : {}) });
      notifyIncoming('권한 확인 필요', `${g.names.join('·')} 허락이 필요해요`);
      pushPhone('권한 확인 필요', `${g.names.join('·')} 허락이 필요해요`);
      setTimeout(() => syncCardQueue(), 0);
    }

    this.pump();
  },
};

function enrichCard(card, cur) {
  const ev = cur && cur.meta && cur.meta.workerEvent;
  if (ev) {
    card.sessionId = ev.sessionId;
    card.session = card.session || ev.title;
    card.title = card.title || ev.title;
    card.raw = { ask: String(ev.ask || '').slice(0, 4000), answer: String(ev.answer || '').slice(0, 12000), tools: ev.tools || 0 };
    card.files = ev.files || [];
    card.urls = ev.urls || [];
  }
  const g = Guard.takeFor(card.sessionId);
  if (g) {
    card.guard = g;
    card.security = true;
    if (g.act === 'ask') {
      const rest = (Array.isArray(card.replies) ? card.replies : []).filter(r => !(r && r.grant));
      card.replies = [{ label: '허락, 실행해', text: `허락했어. 아까 멈춘 그 일(${g.names.join('·')}) 그대로 실행해줘.`, grant: g.cats }, ...rest];
    }
  }
  return card;
}

// ---------------------------------------------------------------- 병렬 워커 세션 (Workers)
const Workers = {
  list: readJson(WORKERS_FILE, []),
  procs: new Map(), // id -> { sess, busy, lastActive }

  save() { this.list = this.list.slice(-40); writeJson(WORKERS_FILE, this.list); send('sessions:update', this.payload()); },
  get(key) {
    if (!key) return null;
    const k = String(key).toLowerCase();
    return this.list.find(w => w.id === key || w.conversationId === key || w.title.toLowerCase() === k) || null;
  },
  payload() {
    return this.list.slice().reverse().map(w => {
      const r = this.procs.get(w.id);
      return {
        id: w.id,
        sessionId: w.conversationId || w.id,
        title: w.title,
        cwd: w.cwd,
        status: r && r.busy ? 'busy' : (r && r.sess.alive() ? 'idle' : 'sleep'),
        updatedAt: w.updatedAt || w.createdAt,
      };
    });
  },
  start({ title, prompt, cwd }) {
    const p = String(prompt || '').trim();
    if (p.length < 4) return null;
    let dir = WORK_DIR;
    try { if (cwd && fs.statSync(cwd).isDirectory()) dir = cwd; } catch (e) {}
    const w = {
      id: 'w' + crypto.randomBytes(4).toString('hex'),
      conversationId: null,
      title: String(title || p.slice(0, 28)).slice(0, 60),
      cwd: dir,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    this.list.push(w);
    this.save();
    const wrapped = [
      `[비서 ${SET.assistantName}가 ${SET.honorific} 요청으로 띄운 작업 세션입니다]`,
      `- 삭제, 외부 발송, 결제, 배포, 권한 변경처럼 되돌리기 어려운 일은 실행 직전에 멈추고 무엇을 하려는지 적어 ${SET.honorific} 확인을 요청하세요.`,
      `- 결과 파일을 만들었으면 절대경로를 답에 적어주세요.`,
      `- 웹 링크가 있으면 https:// 주소를 답에 적어주세요.`,
      '',
      `${SET.honorific} 요청:\n${p}`,
    ].join('\n');
    saveMsg({ from: 'sys', kind: 'notice', text: `새 워커 세션 "${w.title}"에 일을 맡겼습니다.` });
    this.send(w.id, wrapped, p);
    return w;
  },
  send(id, text, displayAsk) {
    const w = this.get(id);
    if (!w) return false;
    let rec = this.procs.get(w.id);
    if (!rec || !rec.sess.alive()) {
      const sess = new AgySession({
        exe: AGY_EXE,
        cwd: w.cwd || WORK_DIR,
        model: SET.model,
        conversationId: w.conversationId || null,
        log,
        onInit: (ev) => { if (ev.conversation_id) { w.conversationId = ev.conversation_id; this.save(); } },
        onResult: (res) => {
          rec.busy = false; rec.lastActive = Date.now();
          if (res.conversationId) w.conversationId = res.conversationId;
          w.updatedAt = nowIso();
          this.save();
          const ans = String(res.response || res.error || '').trim();
          const urls = [...new Set((ans.match(/https?:\/\/[^\s)<>"'`]+/g) || []))].slice(0, 5);
          const ev = {
            sessionId: w.conversationId || w.id,
            workerId: w.id,
            title: w.title,
            ask: rec.lastAsk || text,
            answer: ans,
            tools: res.tools || 0,
            files: (res.files || []).filter(fp => { try { return fs.existsSync(fp); } catch (e) { return false; } }),
            urls,
          };
          const pj = Projects.bySession(w.id);
          if (pj && pj.status !== 'waiting') {
            Gemi.send([
              '[프로젝트진행]',
              `프로젝트: ${pj.title}`,
              `목표: ${pj.goal}`,
              `세션ID: ${w.id}`,
              `단계: ${(pj.steps || []).map((s, i) => `${i + 1}.[${s.status}] ${s.text}`).join(' / ')}`,
              `---워커 결과---\n${ans.slice(0, 8000)}`,
              `---파일---\n${ev.files.join('\n') || '(없음)'}`,
            ].join('\n'), { hidden: true, meta: { workerEvent: ev, project: pj.id } });
          } else {
            Gemi.send([
              '[세션완료]',
              `세션ID: ${w.id}`,
              `업무 제목: ${w.title}`,
              `도구 사용: ${ev.tools}회`,
              `---요청---\n${String(ev.ask).slice(0, 2000)}`,
              `---워커 답---\n${ans.slice(0, 9000)}`,
              `---웹 주소---\n${ev.urls.join('\n') || '(없음)'}`,
              `---결과 파일---\n${ev.files.join('\n') || '(없음)'}`,
            ].join('\n'), { hidden: true, meta: { workerEvent: ev } });
          }
        },
        onExit: () => {
          if (this.procs.get(w.id) === rec) this.procs.delete(w.id);
          send('sessions:update', this.payload());
        },
      });
      rec = { sess, busy: false, lastActive: Date.now(), lastAsk: '' };
      this.procs.set(w.id, rec);
    }
    rec.busy = true;
    rec.lastActive = Date.now();
    rec.lastAsk = displayAsk || text;
    w.updatedAt = nowIso();
    this.save();
    rec.sess.sendTurn(text);
    return true;
  },
  forward({ session, text }) {
    const w = this.get(session);
    if (!w || !text) { saveMsg({ from: 'sys', kind: 'notice', text: '전달할 워커 세션을 찾지 못했습니다.' }); return; }
    this.send(w.id, `${SET.honorific} 답장입니다.\n\n${text}`, text);
    saveMsg({ from: 'sys', kind: 'notice', text: `"${w.title}" 세션에 전달했습니다.` });
  },
  stop(id) {
    const r = this.procs.get(id);
    if (r) { r.sess.stop(); this.procs.delete(id); }
    send('sessions:update', this.payload());
  },
  killAll() { for (const r of this.procs.values()) r.sess.stop(); this.procs.clear(); },
};

// ---------------------------------------------------------------- 프로젝트
const Projects = {
  list: readJson(PROJ_FILE, []),
  save() { writeJson(PROJ_FILE, this.list); send('project:update', this.list); },
  find(key) {
    const k = String(key || '').trim().toLowerCase();
    return this.list.find(p => p.id === key || p.title.toLowerCase() === k || p.title.toLowerCase().includes(k)) || null;
  },
  bySession(wid) { return this.list.find(p => p.workerId === wid && p.status !== 'done') || null; },
  start(card) {
    const title = String((card && card.title) || '').trim();
    const goal = String((card && card.goal) || '').trim();
    if (!title || goal.length < 3) return null;
    const steps = (Array.isArray(card.steps) ? card.steps : []).map(t => ({ text: String(t).slice(0, 200), status: 'todo' }));
    if (steps.length) steps[0].status = 'doing';
    const p = { id: crypto.randomUUID(), title: title.slice(0, 60), goal: goal.slice(0, 500), steps, log: [], status: 'running', workerId: null, createdAt: nowIso(), updatedAt: nowIso() };
    const first = String(card.first || (steps[0] && steps[0].text) || goal);
    const w = Workers.start({ title: p.title, prompt: `[프로젝트: ${p.title}]\n목표: ${p.goal}\n\n이번 단계 할 일:\n${first}`, cwd: card.cwd });
    if (w) p.workerId = w.id;
    p.log.push({ at: nowIso(), text: '시작: ' + first.slice(0, 120) });
    this.list.push(p);
    this.save();
    saveMsg({ from: 'sys', kind: 'notice', text: `프로젝트 "${p.title}"을(를) 시작했습니다.` });
    return p;
  },
  step(card) {
    const p = this.find(card && card.project);
    if (!p) return;
    if (card.done) {
      const cur = (p.steps || []).find(s => s.status === 'doing');
      if (cur) cur.status = 'done';
      p.log.push({ at: nowIso(), text: String(card.done).slice(0, 180) });
    }
    const next = (p.steps || []).find(s => s.status === 'todo');
    if (next) next.status = 'doing';
    p.status = 'running'; p.updatedAt = nowIso();
    this.save();
    if (p.workerId && card.text) Workers.send(p.workerId, String(card.text), String(card.text));
  },
  ask(card) {
    const p = this.find(card && card.project);
    if (p) { p.status = 'waiting'; p.updatedAt = nowIso(); this.save(); }
    return p;
  },
  finish(card) {
    const p = this.find(card && card.project);
    if (!p) return null;
    p.status = 'done';
    for (const s of p.steps || []) s.status = 'done';
    p.log.push({ at: nowIso(), text: '목표 달성 완료' });
    p.updatedAt = nowIso();
    this.save();
    return p;
  },
  remove(id) { this.list = this.list.filter(p => p.id !== id); this.save(); },
};

// ---------------------------------------------------------------- 고정 업무 (자동화)
const Auto = {
  list: (readJson(AUTO_FILE, []) || []).map(Sched.normalize),
  save() { writeJson(AUTO_FILE, this.list); send('auto:update', this.payload()); },
  payload() {
    return this.list.map(j => {
      const next = Sched.nextRunAt(j);
      return { ...j, when: Sched.scheduleText(j.schedule), next: next ? next.toISOString() : null };
    });
  },
  find(id) { return this.list.find(j => j.id === id) || null; },
  describe(card) {
    const j = Sched.normalize(card || {});
    return { id: card.id || null, title: j.title, prompt: j.prompt, schedule: j.schedule, when: Sched.scheduleText(j.schedule) };
  },
  add(job) {
    const j = Sched.normalize(job || {});
    if (j.prompt.length < 3) return null;
    this.list.push(j);
    this.save();
    saveMsg({ from: 'sys', kind: 'notice', text: `고정 업무 "${j.title}"을(를) ${Sched.scheduleText(j.schedule)}에 실행하도록 등록했습니다.` });
    return j;
  },
  update(id, patch) {
    const j = this.find(id);
    if (!j) return null;
    Object.assign(j, Sched.normalize({ ...j, ...patch, id: j.id }));
    this.save();
    return j;
  },
  remove(id) { this.list = this.list.filter(j => j.id !== id); this.save(); },
  run(id, byHand) {
    const j = this.find(id);
    if (!j) return null;
    j.lastRun = new Date().toISOString();
    j.runs = (j.runs || 0) + 1;
    j.lastStatus = byHand ? '직접 실행' : '자동 실행';
    this.save();
    return Workers.start({ title: j.title, prompt: `[고정 업무]\n${j.prompt}`, cwd: j.cwd || undefined });
  },
  tick() {
    const now = new Date();
    for (const j of this.list) {
      try { if (Sched.isDue(j, now)) this.run(j.id, false); } catch (e) {}
    }
  },
};

// ---------------------------------------------------------------- 나중에 할 일
const Later = {
  list: readJson(LATER_FILE, []),
  save() { writeJson(LATER_FILE, this.list); send('later:update', this.list); },
  add(card) {
    const title = String((card && card.title) || '').trim();
    if (!title) return null;
    const it = { id: crypto.randomUUID(), title: title.slice(0, 80), note: String((card && card.note) || '').slice(0, 400), done: false, at: nowIso() };
    this.list.push(it); this.save(); return it;
  },
  toggle(id) { const it = this.list.find(x => x.id === id); if (it) { it.done = !it.done; this.save(); } },
  remove(id) { this.list = this.list.filter(x => x.id !== id); this.save(); },
};

// ---------------------------------------------------------------- 파일·첨부·휴대폰 웹 브리지
const TEXT_EXT = /\.(md|markdown|txt|csv|tsv|json|log|ya?ml|js|mjs|ts|py|ps1|sh|css|html|sql|xml)$/i;
const IMG_EXT = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;

function saveAttachment(name, buf) {
  fs.mkdirSync(ATTACH_DIR, { recursive: true });
  const safe = String(name || 'file').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80) || 'file';
  const fp = path.join(ATTACH_DIR, `${Date.now()}_${safe}`);
  fs.writeFileSync(fp, buf);
  return { name: safe, path: fp };
}
function cardFile(n, p) {
  const m = loadChat().find(x => x.n === n);
  if (!m) return null;
  const list = [...((m.card && m.card.files) || []), ...((m.files || []).map(f => f.path))];
  const hit = list.find(x => String(x || '').toLowerCase() === String(p || '').toLowerCase());
  return hit && fs.existsSync(hit) ? hit : null;
}

function webConfig() {
  const c = readJson(WEB_FILE, {});
  let changed = false;
  if (!c.token) { c.token = crypto.randomBytes(16).toString('hex'); changed = true; }
  if (!c.port) { c.port = 47930; changed = true; }
  if (changed) writeJson(WEB_FILE, c);
  return c;
}

function getLanIp() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list || []) {
      if (ni.family === 'IPv4' && !ni.internal) return ni.address;
    }
  }
  return '127.0.0.1';
}

// ---------------------------------------------------------------- IPC 등록
ipcHandle('chat:history', () => loadChat().slice(-400));
ipcHandle('chat:clear', () => {
  try { fs.writeFileSync(CHAT_FILE, '', 'utf8'); } catch (e) {}
  msgSeq = 0;
  Gemi.restart(true);
  return { ok: true };
});
ipcHandle('app:state', () => ({
  name: SET.assistantName,
  honor: SET.honorific,
  model: SET.model,
  theme: SET.theme,
  dataDir: DATA_DIR,
  workDir: WORK_DIR,
  gemiOn: !!(Gemi.sess && Gemi.sess.alive()),
  busy: Gemi.busy,
}));

ipcOn('chat:send', (e, { text, replyTo, files }) => {
  const att = (Array.isArray(files) ? files : []).filter(f => f && f.path && fs.existsSync(f.path)).slice(0, 5);
  const t = String(text || '').trim() || (att.length ? '이 파일 확인해줘' : '');
  if (!t) return;
  const attNote = att.length ? `\n\n[${SET.honorific}이 첨부한 파일]\n${att.map(f => f.path).join('\n')}` : '';

  if (replyTo && replyTo.kind === 'session') {
    relayCardReply({ n: replyTo.n, sessionId: replyTo.sessionId, session: replyTo.session, title: replyTo.title, text: t, label: null, files: att });
    return;
  }
  saveMsg({ from: 'me', kind: 'text', text: t, ...(att.length ? { files: att } : {}) });
  Gemi.send(t + attNote);
});

function relayCardReply({ n, sessionId, session, title, text, label, files }) {
  const t = String(text || '').trim();
  if (!t) return;
  const att = (Array.isArray(files) ? files : []).filter(f => f && f.path && fs.existsSync(f.path));
  const attNote = att.length ? `\n\n[첨부 파일]\n${att.map(f => f.path).join('\n')}` : '';
  saveMsg({ from: 'me', kind: 'text', text: t, quote: { n, title: `→ ${title || session}` }, ...(att.length ? { files: att } : {}) });

  const cardMsg = n ? loadChat().find(x => x.n === n && x.kind === 'session') : null;
  if (n) saveMsg({ from: 'me', kind: 'answer', ref: n, choice: 'reply', label: label || t.slice(0, 30) });

  const c = cardMsg && cardMsg.card;
  const grantBtn = c && Array.isArray(c.replies) && c.replies.find(r => r && Array.isArray(r.grant) && r.text === t);
  const sid = sessionId || (c && c.sessionId) || null;
  if (grantBtn && sid) Guard.grant(sid, grantBtn.grant);

  if (c && c.gemiSelf) {
    Gemi.send(`${SET.honorific} 답장입니다.\n\n${t}${attNote}`);
  } else {
    const w = Workers.get(sid) || Workers.get(session);
    if (w) {
      const pj = Projects.bySession(w.id);
      if (pj && pj.status === 'waiting') { pj.status = 'running'; Projects.save(); }
      Workers.send(w.id, `${SET.honorific} 답장입니다.\n\n${t}${attNote}`, t);
      saveMsg({ from: 'sys', kind: 'notice', text: `"${w.title}" 세션에 전달했습니다.` });
    } else {
      Gemi.send(`[세션답장: ${title || session}]\n${t}${attNote}`);
    }
  }
  syncCardQueue({ afterAnswer: true });
}

ipcOn('session:reply', (e, payload) => relayCardReply(payload || {}));
ipcOn('session:later', (e, n) => {
  const m = openSessionCards().find(x => x.n === n);
  if (!m) return;
  saveMsg({ from: 'me', kind: 'answer', ref: n, choice: 'later' });
  saveMsg({ from: 'gemi', kind: 'session', card: m.card, hold: true, since: nowIso(), snoozeUntil: Date.now() + SNOOZE_MS });
  syncCardQueue({ afterAnswer: true });
});
ipcOn('session:next', () => syncCardQueue({ force: true }));
ipcOn('session:stop', (e, sid) => Workers.stop(sid));
ipcHandle('sessions:list', () => Workers.payload());

ipcHandle('waiting:list', () => openSessionCards().map(m => ({
  n: m.n, title: m.card.title || m.card.session || '', first: (m.card.say || [])[0] || '', shown: !m.hold, ...cardBadge(m.card),
})));
ipcOn('waiting:open', (e, n) => {
  const pend = openSessionCards();
  const m = pend.find(x => x.n === n);
  if (!m) return;
  if (m.hold) {
    for (const o of pend.filter(x => !x.hold)) queueCard(o);
    const shown = showCard(m);
    send('chat:focus', { n: shown.n });
  } else {
    send('chat:focus', { n: m.n });
  }
  send('pending:update', queueSummary());
});
ipcHandle('pending:count', () => queueSummary());
ipcOn('batch:start', (e, kind) => { if (BADGE_GROUPS.includes(kind)) { Batch.start(kind); syncCardQueue({ force: true }); } });
ipcOn('batch:stop', () => { Batch.stop(); syncCardQueue(); });

ipcHandle('project:list', () => Projects.list);
ipcOn('project:remove', (e, id) => Projects.remove(id));
ipcHandle('later:list', () => Later.list);
ipcOn('later:add', (e, card) => Later.add(card));
ipcOn('later:toggle', (e, id) => Later.toggle(id));
ipcOn('later:remove', (e, id) => Later.remove(id));

ipcHandle('auto:list', () => Auto.payload());
ipcOn('auto:add', (e, job) => Auto.add(job));
ipcOn('auto:update', (e, { id, patch }) => Auto.update(id, patch));
ipcOn('auto:remove', (e, id) => Auto.remove(id));
ipcOn('auto:run', (e, id) => Auto.run(id, true));
ipcOn('auto:ask', (e, { n, ok }) => {
  const m = loadChat().find(x => x.n === n && x.kind === 'autoask');
  if (!m) return;
  if (ok) Auto.add(m.card);
  saveMsg({ from: 'me', kind: 'answer', ref: n, choice: ok ? 'auto-add' : 'auto-skip' });
});

ipcHandle('perm:get', () => Guard.view());
ipcHandle('perm:set', (e, b) => {
  if (e && e.web) return { error: '권한 설정은 PC 앱에서 변경해주세요.' };
  Guard.set(String((b || {}).cat || ''), String((b || {}).level || ''));
  return Guard.view();
});
ipcHandle('perm:reset', (e) => {
  if (e && e.web) return { error: '권한 설정은 PC 앱에서 변경해주세요.' };
  Guard.reset();
  return Guard.view();
});

ipcHandle('file:pick', async (e) => {
  if (e && e.web) return [];
  const r = await dialog.showOpenDialog(win, { title: `${SET.assistantName}에게 보낼 파일`, properties: ['openFile', 'multiSelections'] });
  return (r.filePaths || []).map(p => ({ name: path.basename(p), path: p }));
});
ipcHandle('file:paste', (e, { name, data } = {}) => {
  const buf = Buffer.from(String(data || ''), 'base64');
  if (!buf.length) return { error: '빈 파일입니다' };
  return saveAttachment(name || 'paste.png', buf);
});
ipcHandle('file:view', (e, { n, path: p }) => {
  const fp = cardFile(n, p) || (p && fs.existsSync(p) ? p : null);
  if (!fp) return { error: '파일을 찾지 못했습니다.' };
  const name = path.basename(fp);
  const url = `/file?n=${n}&p=${encodeURIComponent(fp)}&key=${encodeURIComponent(webConfig().token)}`;
  if (IMG_EXT.test(fp)) return { kind: 'image', name, path: fp, url: (e && e.web) ? url : `file:///${fp.replace(/\\/g, '/')}` };
  const st = fs.statSync(fp);
  if (!TEXT_EXT.test(fp) || st.size > 2 * 1024 * 1024) {
    if (e && e.web) return { kind: 'link', name, path: fp, url };
    shell.openPath(fp);
    return { kind: 'external', name, path: fp };
  }
  return { kind: /\.(md|markdown)$/i.test(fp) ? 'md' : 'text', name, path: fp, content: fs.readFileSync(fp, 'utf8') };
});
ipcHandle('file:save', (e, { n, path: p, content }) => {
  const fp = cardFile(n, p);
  if (!fp || !TEXT_EXT.test(fp)) return { error: '수정할 수 없는 파일입니다.' };
  fs.copyFileSync(fp, fp + '.bak');
  fs.writeFileSync(fp, String(content || ''), 'utf8');
  return { ok: true };
});
ipcOn('file:open', (e, p) => { if (p && fs.existsSync(p)) shell.openPath(p); });
ipcOn('url:open', (e, url) => { if (/^https?:\/\//i.test(String(url || ''))) shell.openExternal(url); });
ipcOn('folder:open', (e, which) => shell.openPath(which === 'work' ? WORK_DIR : DATA_DIR));

ipcHandle('model:list', async () => ({ current: SET.model, models: await listModels(AGY_EXE) }));
let lastUsage = null;
async function refreshUsage() {
  lastUsage = await getUsage(AGY_EXE);
  send('usage:update', lastUsage);
  return lastUsage;
}
ipcHandle('usage:get', async () => lastUsage || refreshUsage());
ipcOn('usage:refresh', () => { refreshUsage(); });

ipcHandle('settings:get', () => ({ ...SET, activeHotkey: activeHotkey || SET.hotkey }));
ipcHandle('settings:save', (e, patch) => {
  if (e && e.web) return { error: 'PC 앱에서 변경해주세요.' };
  const prevModel = SET.model;
  const prevName = SET.assistantName;
  const prevHonor = SET.honorific;
  const prevHotkey = SET.hotkey;
  SET = saveSettings(patch || {});
  if (SET.agyExe) AGY_EXE = findAgy(SET.agyExe);
  applyAutoStart(SET.autoStart);
  if (prevHotkey !== SET.hotkey) registerHotkey(SET.hotkey);
  if (win && !win.isDestroyed()) {
    win.setTitle(SET.assistantName);
    win.setAlwaysOnTop(SET.alwaysOnTop, 'floating');
  }
  if (tray) createTrayMenu();
  if (prevModel !== SET.model || prevName !== SET.assistantName || prevHonor !== SET.honorific) {
    Gemi.restart(false);
  }
  return { ...SET, activeHotkey: activeHotkey || SET.hotkey };
});
ipcHandle('shortcuts:create', (e) => (e && e.web) ? { error: 'PC 앱에서 실행해주세요.' } : ensureShortcuts());
ipcOn('voice:win', () => {
  if (!IS_WIN) {
    send('gemi:status', { text: '음성 입력은 키보드 받아쓰기 단축키를 사용하세요.' });
    setTimeout(() => send('gemi:status', { text: '' }), 4000);
    return;
  }
  if (!fs.existsSync(VOICE_PS1)) {
    send('gemi:status', { text: '윈도우 음성 입력은 Win + H 를 누르세요.' });
    setTimeout(() => send('gemi:status', { text: '' }), 4000);
    return;
  }
  try {
    const psExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const p = spawn(psExe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', VOICE_PS1], {
      windowsHide: true, detached: true, stdio: 'ignore',
    });
    p.on('error', (err) => log('음성 입력 실행 실패', err.message));
    p.unref();
    send('gemi:status', { text: '음성 입력(Win+H)을 켰습니다. 말씀하세요…' });
    setTimeout(() => send('gemi:status', { text: '' }), 4000);
  } catch (err) { log('음성 입력 오류', err.message); }
});
ipcOn('gemi:restart', () => Gemi.restart(false));
ipcOn('win:focus-read', () => { unread = 0; updateBadge(); try { win.flashFrame(false); } catch (e) {} });

// ---------------------------------------------------------------- 휴대폰 알림 (ntfy / 디스코드) & Tailscale & PC 화면 보기
const PHONE_PORT = 8831;
function findTailscale() {
  const cands = [
    IS_WIN ? 'C:\\Program Files\\Tailscale\\tailscale.exe' : '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
    '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale',
  ];
  return cands.find(p => { try { return fs.existsSync(p); } catch (e) { return false; } }) || '';
}
function tsRun(args) {
  const exe = findTailscale();
  if (!exe) return Promise.resolve({ ok: false, out: '', err: 'not found' });
  return new Promise((resolve) => execFile(exe, args, { windowsHide: true, timeout: 10000, maxBuffer: 4 * 1024 * 1024 },
    (err, out, errOut) => resolve({ ok: !err, out: String(out || ''), err: String(errOut || (err && err.message) || '') })));
}
async function tailscaleStatus() {
  const exe = findTailscale();
  if (!exe) return { installed: false, host: null, https: false };
  const r = await tsRun(['status', '--json']);
  if (!r.ok) return { installed: true, host: null, https: false };
  try {
    const j = JSON.parse(r.out);
    const host = String((j.Self && j.Self.DNSName) || '').replace(/\.$/, '') || ((j.Self && j.Self.TailscaleIPs) || [])[0] || null;
    const httpsOn = !!(j.CertDomains && j.CertDomains.length);
    return { installed: true, host, https: httpsOn };
  } catch (e) { return { installed: true, host: null, https: false }; }
}
async function ensureTailscaleServe(localPort) {
  const ts = await tailscaleStatus();
  if (!ts.host) return ts;
  const st = await tsRun(['serve', 'status', '--json']);
  let web = {};
  try { web = JSON.parse(st.out).Web || {}; } catch (e) {}
  const has = (port) => Object.keys(web).some(k => k.endsWith(':' + port));
  const target = `http://127.0.0.1:${localPort}`;
  if (!has(PHONE_PORT)) await tsRun(['serve', '--bg', `--http=${PHONE_PORT}`, target]);
  if (!has(443) && ts.https) await tsRun(['serve', '--bg', '--https=443', target]);
  return ts;
}

function ensureNtfyTopic() {
  if (!SET.ntfyTopic) {
    SET = saveSettings({ ntfyTopic: 'gemi-' + crypto.randomBytes(5).toString('hex') });
  }
  return SET.ntfyTopic;
}
function postHttps(urlStr, body, headers = {}) {
  return new Promise((resolve) => {
    try {
      const u = new URL(urlStr);
      const data = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
      const req = https.request({
        hostname: u.hostname, path: u.pathname + u.search, method: 'POST', port: u.port || 443,
        headers: { 'Content-Length': data.length, ...headers },
      }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.on('error', () => resolve(0));
      req.end(data);
    } catch (e) { resolve(0); }
  });
}
let lastPush = 0;
async function pushPhone(title, preview, { force = false } = {}) {
  if (!SET.phoneAlerts && !force) return;
  if (!force && Date.now() - lastPush < 15000) return;
  lastPush = Date.now();
  const clean = (x) => String(x || '').replace(/\s+/g, ' ').trim();
  const text = `${clean(title).slice(0, 60)}: ${clean(preview).slice(0, 140)}`;
  if (SET.discordWebhook && /^https:\/\/discord(app)?\.com\/api\/webhooks\//i.test(SET.discordWebhook)) {
    await postHttps(SET.discordWebhook, { content: `**${SET.assistantName}**\n${text}` }, { 'Content-Type': 'application/json' });
    return;
  }
  const topic = ensureNtfyTopic();
  await postHttps(`https://ntfy.sh/${encodeURIComponent(topic)}`, text, {
    'Content-Type': 'text/plain; charset=utf-8',
    Title: '=?UTF-8?B?' + Buffer.from(SET.assistantName, 'utf8').toString('base64') + '?=',
    Tags: 'speech_balloon',
  });
}

// PC 화면 실시간 캡처 (폰이 /screen 을 열 때만 동작)
const CAP = { win: null, frame: null, cfg: null, err: null, viewers: 0 };
async function screenList() {
  const src = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } });
  const disp = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  return src.map((s, i) => {
    const d = disp.find(x => String(x.id) === String(s.display_id));
    return { id: s.id, name: `화면 ${i + 1}` + (d && d.id === primary.id ? ' (주 화면)' : ''), w: d ? d.size.width : 0, h: d ? d.size.height : 0 };
  });
}
async function capStart(cfg) {
  const same = CAP.cfg && CAP.cfg.w === cfg.w && CAP.cfg.fps === cfg.fps && (CAP.cfg.id || '') === (cfg.id || '');
  if (CAP.win && !CAP.win.isDestroyed() && same) return;
  capStop();
  CAP.cfg = cfg; CAP.err = null;
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } });
  const src = (cfg.id && sources.find(s => s.id === cfg.id))
    || sources.find(s => String(s.display_id) === String(screen.getPrimaryDisplay().id)) || sources[0];
  if (!src) { CAP.err = '화면을 찾지 못했습니다.'; return; }
  const ses = session.fromPartition('gemi-screencap');
  ses.setDisplayMediaRequestHandler((req, cb) => cb({ video: src }), { useSystemPicker: false });
  CAP.win = new BrowserWindow({
    show: false, width: 200, height: 120, skipTaskbar: true,
    webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false, session: ses },
  });
  CAP.win.on('closed', () => { CAP.win = null; });
  await CAP.win.loadFile(path.join(APP_ROOT, 'renderer', 'capture.html'), {
    query: { w: String(cfg.w), fps: String(cfg.fps) },
  });
}
function capStop() {
  if (CAP.win && !CAP.win.isDestroyed()) { try { CAP.win.destroy(); } catch (e) {} }
  CAP.win = null; CAP.frame = null; CAP.cfg = null;
}
ipcMain.on('cap:frame', (e, b64) => { try { CAP.frame = Buffer.from(b64, 'base64'); } catch (err) {} });
ipcMain.on('cap:error', (e, msg) => { CAP.err = String(msg || '캡처 실패'); });
const screenApi = {
  hold: async (cfg) => { CAP.viewers++; await capStart(cfg); return CAP.err; },
  release: () => { CAP.viewers = Math.max(0, CAP.viewers - 1); if (!CAP.viewers) capStop(); },
  frame: () => CAP.frame,
};
ipcHandle('screen:list', async () => { try { return await screenList(); } catch (e) { return []; } });
ipcHandle('phone:alerts', (e, patch) => {
  if (patch && typeof patch === 'object') {
    const upd = {};
    if (typeof patch.on === 'boolean') upd.phoneAlerts = patch.on;
    if (typeof patch.discordWebhook === 'string') upd.discordWebhook = patch.discordWebhook.trim();
    SET = saveSettings(upd);
  }
  return { on: !!SET.phoneAlerts, topic: ensureNtfyTopic(), discordWebhook: SET.discordWebhook || '' };
});
ipcOn('phone:test', () => pushPhone('알림 테스트', `${SET.assistantName} 휴대폰 알림이 정상 작동합니다!`, { force: true }));

ipcHandle('phone:info', async (e) => {
  if (e && e.web) return null;
  const c = webConfig();
  const ts = await ensureTailscaleServe(c.port);
  const localUrl = `http://127.0.0.1:${c.port}/?key=${c.token}`;
  let mobileUrl = null;
  if (ts.host) {
    mobileUrl = ts.https ? `https://${ts.host}/?key=${c.token}` : `http://${ts.host}:${PHONE_PORT}/?key=${c.token}`;
  }
  const qrTarget = mobileUrl || localUrl;
  const qr = await require('qrcode').toDataURL(qrTarget, { margin: 1, width: 220 });
  return {
    tailscaleInstalled: ts.installed,
    tailscaleHost: ts.host,
    https: ts.https,
    mobileUrl,
    localUrl,
    port: c.port,
    token: c.token,
    qr,
  };
});

let activeHotkey = null;
function applyAutoStart(on) {
  if (!IS_WIN) return;
  try {
    app.setLoginItemSettings({
      openAtLogin: !!on,
      path: process.execPath,
      args: [APP_ROOT],
    });
    log('윈도우 자동 실행 설정', !!on);
  } catch (e) { log('자동 실행 설정 실패', e.message); }
}

function ensureShortcuts() {
  if (!IS_WIN) return { ok: false };
  const opts = {
    target: process.execPath,
    args: `"${APP_ROOT}"`,
    cwd: APP_ROOT,
    icon: fs.existsSync(ICON_ICO) ? ICON_ICO : process.execPath,
    iconIndex: 0,
    appUserModelId: AUMID,
    description: `${SET.assistantName} - Gemini Pro 개인 AI 비서`,
  };
  const desk = path.join(app.getPath('desktop'), `${SET.assistantName}.lnk`);
  const menu = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', `${SET.assistantName}.lnk`);
  const out = { ok: true, desktop: false, startMenu: false };
  for (const [k, p] of [['desktop', desk], ['startMenu', menu]]) {
    try { out[k] = shell.writeShortcutLink(p, fs.existsSync(p) ? 'replace' : 'create', opts); }
    catch (e) { log('바로가기 생성 실패', k, e.message); out[k] = false; }
  }
  log('바로가기 생성', out);
  return out;
}

function registerHotkey(preferred) {
  try { globalShortcut.unregisterAll(); } catch (e) {}
  activeHotkey = null;
  const cands = [...new Set([preferred, 'Alt+Q', 'Alt+Shift+Q', 'Control+Alt+Q', 'Alt+Space'].filter(Boolean))];
  for (const k of cands) {
    try {
      if (globalShortcut.register(k, toggleWindow)) { activeHotkey = k; break; }
    } catch (e) {}
  }
  log('단축키 등록', activeHotkey || '실패');
  if (tray) createTrayMenu();
  return activeHotkey;
}

// ---------------------------------------------------------------- 창 생성 및 앱 시작
function createWindow() {
  const icon = fs.existsSync(ICON_PNG) ? nativeImage.createFromPath(ICON_PNG) : makeAppIcon(64, false);
  win = new BrowserWindow({
    width: 450,
    height: 780,
    minWidth: 380,
    minHeight: 540,
    title: SET.assistantName,
    backgroundColor: '#BACEE0',
    icon,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.on('close', (e) => {
    if (!app.isQuitting) { e.preventDefault(); win.hide(); }
  });
  win.on('focus', () => { unread = 0; updateBadge(); win.flashFrame(false); });
  if (SET.alwaysOnTop) win.setAlwaysOnTop(true, 'floating');
}

function toggleWindow() {
  if (!win || win.isDestroyed()) return;
  if (win.isVisible() && win.isFocused() && !win.isMinimized()) {
    win.hide();
  } else {
    if (win.isMinimized()) win.restore();
    win.setAlwaysOnTop(true, 'floating');
    win.show();
    win.focus();
    if (!SET.alwaysOnTop) setTimeout(() => { if (win && !win.isDestroyed()) win.setAlwaysOnTop(false); }, 150);
  }
}

function createTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `열기·숨기기 (${activeHotkey || '단축키 없음'})`, click: toggleWindow },
    { label: '항상 위에 두기', type: 'checkbox', checked: SET.alwaysOnTop, click: (it) => { SET = saveSettings({ alwaysOnTop: it.checked }); win.setAlwaysOnTop(it.checked, 'floating'); createTrayMenu(); } },
    { label: '윈도우 시작 시 자동 실행', type: 'checkbox', checked: SET.autoStart, click: (it) => { SET = saveSettings({ autoStart: it.checked }); applyAutoStart(it.checked); createTrayMenu(); } },
    { type: 'separator' },
    { label: '바탕화면 바로가기 만들기', click: () => ensureShortcuts() },
    { label: '작업 폴더 열기', click: () => shell.openPath(WORK_DIR) },
    { label: '대화 저장 폴더 열기', click: () => shell.openPath(DATA_DIR) },
    { type: 'separator' },
    { label: '종료', click: () => { app.isQuitting = true; app.quit(); } },
  ]));
}

function createTray() {
  const img = fs.existsSync(ICON_PNG) ? nativeImage.createFromPath(ICON_PNG).resize({ width: 16, height: 16 }) : makeAppIcon(16, false);
  tray = new Tray(img);
  tray.setToolTip(SET.assistantName);
  createTrayMenu();
  tray.on('click', toggleWindow);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
  app.whenReady().then(() => {
    app.setAppUserModelId(AUMID);
    createWindow();
    createTray();
    registerHotkey(SET.hotkey);
    applyAutoStart(SET.autoStart);
    ensureShortcuts();
    const c = webConfig();
    startWebServer({
      port: c.port, token: c.token, log, handlers: webHandlers, clients: webClients, backlog: webLog,
      screenApi, rendererDir: path.join(APP_ROOT, 'renderer'), iconPath: ICON_PNG, cardFile, saveAttachment, appName: () => SET.assistantName,
    });
    ensureTailscaleServe(c.port).catch(() => {});
    setInterval(() => ensureTailscaleServe(c.port).catch(() => {}), 5 * 60 * 1000);
    Gemi.start();
    refreshUsage();
    setInterval(() => refreshUsage(), 10 * 60 * 1000);
    setInterval(() => Auto.tick(), 30 * 1000);
    if (!loadChat().length) {
      saveMsg({ from: 'gemi', kind: 'text', text: `${SET.honorific}, 안녕하세요! Gemini Pro 기반 개인 비서 ${SET.assistantName}(Gemi)예요.\n편하게 일을 시켜주시면 새 워커 세션이나 프로젝트로 정리해서 보고드릴게요.` });
    }
  });
  app.on('will-quit', () => { try { globalShortcut.unregisterAll(); } catch (e) {} });
  app.on('before-quit', () => {
    app.isQuitting = true;
    Workers.killAll();
    if (Gemi.sess) Gemi.sess.stop();
  });
}
