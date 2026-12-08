'use strict';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtTime = (t) => { const m = /T(\d{2}:\d{2})/.exec(t || ''); return m ? m[1] : ''; };

let chatLog = [];
let answeredSet = new Set();
let replyTarget = null;
let attachments = [];
let currentFileCtx = null;

// ---------------------------------------------------------------- 탭 전환
document.querySelectorAll('.tab').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    $('tab-' + btn.dataset.tab).classList.add('active');
    if (btn.dataset.tab === 'sessions') loadSessions();
    if (btn.dataset.tab === 'projects') loadProjectsAndLater();
    if (btn.dataset.tab === 'autos') loadAutos();
    if (btn.dataset.tab === 'perms') loadPerms();
    if (btn.dataset.tab === 'settings') loadSettingsUI();
  });
});

// ---------------------------------------------------------------- 채팅 렌더링
function renderAllChat() {
  answeredSet = new Set(chatLog.filter(m => m.kind === 'answer').map(m => m.ref));
  const box = $('messages');
  box.innerHTML = '';
  for (const m of chatLog) {
    const el = renderMsg(m);
    if (el) box.appendChild(el);
  }
  box.scrollTop = box.scrollHeight;
}

function renderMsg(m) {
  if (m.kind === 'answer' || m.hold) return null;
  const wrap = document.createElement('div');
  wrap.className = 'msg-row ' + (m.from === 'me' ? 'me' : m.from === 'sys' ? 'sys' : 'gemi');
  wrap.dataset.n = m.n;

  if (m.from === 'sys') {
    wrap.innerHTML = `<div class="sys-pill">${esc(m.text)}</div>`;
    return wrap;
  }

  if (m.kind === 'session' && m.card) {
    const c = m.card;
    const done = answeredSet.has(m.n);
    const card = document.createElement('div');
    card.className = 'report-card' + (c.security ? ' security' : '');
    const badges = [];
    if (c.tier === '급함') badges.push('<span class="badge urgent">급함</span>');
    if (c.security) badges.push('<span class="badge sec">보안 확인</span>');
    if (c.work) badges.push(`<span class="badge">${esc(c.work)}</span>`);
    if (c.kind) badges.push(`<span class="badge">${esc(c.kind)}</span>`);

    let html = `<div class="card-head"><div class="card-title">${esc(c.title || c.session || '보고')}</div><div class="badges">${badges.join('')}</div></div>`;
    for (const line of (Array.isArray(c.say) ? c.say : [])) {
      html += `<div class="say-line">${esc(line)}</div>`;
    }
    card.innerHTML = html;

    if (!done) {
      const act = document.createElement('div');
      act.className = 'card-actions';
      (c.replies || []).forEach((r, idx) => {
        const b = document.createElement('button');
        b.className = 'reply-btn' + (r.grant ? ' grant' : idx === 0 ? ' primary' : '');
        b.textContent = r.label || r.text || '확인';
        b.onclick = () => {
          if (r.open) return openFileModal(m.n, r.open);
          if (r.url) return window.gemi.openUrl(r.url);
          window.gemi.sessionReply({ n: m.n, sessionId: c.sessionId, session: c.session, title: c.title, text: r.text, label: r.label });
        };
        act.appendChild(b);
      });
      card.appendChild(act);
    }

    const foot = document.createElement('div');
    foot.className = 'card-foot';
    const left = document.createElement('div');
    left.className = 'row';
    if (!done) {
      const replyDirect = document.createElement('button');
      replyDirect.className = 'link-btn';
      replyDirect.textContent = '직접 답장';
      replyDirect.onclick = () => setQuote({ kind: 'session', n: m.n, sessionId: c.sessionId, session: c.session, title: c.title || c.session });
      const laterBtn = document.createElement('button');
      laterBtn.className = 'link-btn';
      laterBtn.textContent = '30분 뒤';
      laterBtn.onclick = () => window.gemi.sessionLater(m.n);
      left.append(replyDirect, laterBtn);
    } else {
      left.innerHTML = '<span style="color:var(--muted)">처리 완료</span>';
    }
    const right = document.createElement('div');
    right.className = 'row';
    if (c.raw && c.raw.answer) {
      const rawBtn = document.createElement('button');
      rawBtn.className = 'link-btn';
      rawBtn.textContent = '원문 보기';
      rawBtn.onclick = () => openTextModal(c.title || '원문', c.raw.answer);
      right.appendChild(rawBtn);
    }
    for (const fp of (c.files || []).slice(0, 2)) {
      const fb = document.createElement('button');
      fb.className = 'link-btn';
      fb.textContent = '📄 ' + fp.split(/[\\/]/).pop();
      fb.onclick = () => openFileModal(m.n, fp);
      right.appendChild(fb);
    }
    foot.append(left, right);
    card.appendChild(foot);
    wrap.appendChild(card);
    return wrap;
  }

  if (m.kind === 'autoask' && m.card) {
    const done = answeredSet.has(m.n);
    const card = document.createElement('div');
    card.className = 'report-card';
    card.innerHTML = `<div class="card-head"><div class="card-title">고정 업무 등록 확인</div><span class="badge">${esc(m.card.when)}</span></div>
      <div class="say-line"><b>${esc(m.card.title)}</b>\n${esc(m.card.prompt)}</div>`;
    if (!done) {
      const act = document.createElement('div');
      act.className = 'card-actions';
      const ok = document.createElement('button'); ok.className = 'reply-btn primary'; ok.textContent = '이대로 등록';
      ok.onclick = () => window.gemi.autoAsk(m.n, true);
      const no = document.createElement('button'); no.className = 'reply-btn'; no.textContent = '안 할래';
      no.onclick = () => window.gemi.autoAsk(m.n, false);
      act.append(ok, no);
      card.appendChild(act);
    }
    wrap.appendChild(card);
    return wrap;
  }

  let html = '';
  if (m.quote && m.quote.title) html += `<div class="quote-tag">${esc(m.quote.title)}</div>`;
  html += `<div class="bubble">${esc(m.text)}</div>`;
  if (m.files && m.files.length) {
    html += `<div class="row" style="margin-top:4px">${m.files.map(f => `<span class="attach-chip">📎 ${esc(f.name)}</span>`).join('')}</div>`;
  }
  html += `<div class="time">${fmtTime(m.t)}</div>`;
  wrap.innerHTML = html;
  return wrap;
}

function setQuote(q) {
  replyTarget = q;
  if (!q) { $('quoteBar').classList.add('hidden'); return; }
  $('quoteLabel').textContent = `답장 대상: ${q.title}`;
  $('quoteBar').classList.remove('hidden');
  $('inputBox').focus();
}
$('quoteClose').onclick = () => setQuote(null);

function renderAttachments() {
  const bar = $('attachBar');
  if (!attachments.length) { bar.classList.add('hidden'); bar.innerHTML = ''; return; }
  bar.classList.remove('hidden');
  bar.innerHTML = '';
  attachments.forEach((f, i) => {
    const chip = document.createElement('span');
    chip.className = 'attach-chip';
    chip.innerHTML = `📎 ${esc(f.name)} <button class="link-btn" style="margin-left:4px">✕</button>`;
    chip.querySelector('button').onclick = () => { attachments.splice(i, 1); renderAttachments(); };
    bar.appendChild(chip);
  });
}

$('attachBtn').onclick = async () => {
  if (window.GEMI_WEB) { $('webFileInput').click(); return; }
  const picked = await window.gemi.pickFiles();
  if (picked && picked.length) { attachments.push(...picked); renderAttachments(); }
};
$('webFileInput').onchange = async () => {
  for (const f of Array.from($('webFileInput').files || [])) {
    const res = await window.gemi.uploadFile(f);
    if (res && res.path) attachments.push(res);
  }
  $('webFileInput').value = '';
  renderAttachments();
};
$('voiceBtn').onclick = () => {
  $('inputBox').focus();
  window.gemi.winVoice();
};

function sendInput() {
  const text = $('inputBox').value.trim();
  if (!text && !attachments.length) return;
  window.gemi.send(text, replyTarget, attachments);
  $('inputBox').value = '';
  $('inputBox').style.height = 'auto';
  attachments = [];
  renderAttachments();
  setQuote(null);
}
$('sendBtn').onclick = sendInput;
$('inputBox').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendInput(); }
});
$('inputBox').addEventListener('input', () => {
  $('inputBox').style.height = 'auto';
  $('inputBox').style.height = Math.min($('inputBox').scrollHeight, 110) + 'px';
});
$('inputBox').addEventListener('paste', async (e) => {
  const items = (e.clipboardData && e.clipboardData.items) || [];
  for (const it of items) {
    if (it.type.startsWith('image/')) {
      const f = it.getAsFile();
      const reader = new FileReader();
      reader.onload = async () => {
        const b64 = String(reader.result).split(',')[1];
        const saved = await window.gemi.pasteFile('clipboard.png', b64);
        if (saved && saved.path) { attachments.push(saved); renderAttachments(); }
      };
      reader.readAsDataURL(f);
    }
  }
});

// ---------------------------------------------------------------- 대기 카드 & 모아보기
function renderPending(p) {
  const pill = $('pendingPill');
  const bar = $('batchBar');
  if (!p || !p.count) {
    pill.classList.add('hidden');
    bar.classList.add('hidden');
    return;
  }
  pill.classList.remove('hidden');
  pill.textContent = `대기 ${p.count}`;
  if (p.count >= 2 || p.batch) {
    bar.classList.remove('hidden');
    bar.innerHTML = '';
    for (const [k, info] of Object.entries(p.groups || {})) {
      if (!info.n) continue;
      const chip = document.createElement('button');
      const active = p.batch && p.batch.kind === k;
      chip.className = 'batch-chip' + (active ? ' active' : '');
      chip.textContent = `${k} ${info.n}`;
      chip.onclick = () => active ? window.gemi.batchStop() : window.gemi.batchStart(k);
      bar.appendChild(chip);
    }
  } else {
    bar.classList.add('hidden');
  }
}
$('pendingPill').onclick = () => window.gemi.sessionNext();

// ---------------------------------------------------------------- 세션 / 프로젝트 / 고정업무 / 권한 / 설정
async function loadSessions() {
  const list = await window.gemi.sessions();
  const box = $('sessionsList');
  if (!list || !list.length) { box.innerHTML = '<div class="hint">아직 띄운 워커 세션이 없습니다. 채팅에서 일을 시켜보세요!</div>'; return; }
  box.innerHTML = '';
  for (const s of list) {
    const el = document.createElement('div');
    el.className = 'item-card';
    const stText = s.status === 'busy' ? '작업 중' : s.status === 'idle' ? '대기 중' : '쉬는 중';
    el.innerHTML = `<div class="card-head"><b>${esc(s.title)}</b><span class="badge">${stText}</span></div>
      <div class="hint">${esc(s.cwd || '')}</div>
      <div class="row">
        <button class="btn sm primary" data-act="reply">지시 보내기</button>
        ${s.status !== 'sleep' ? '<button class="btn sm danger" data-act="stop">중지</button>' : ''}
      </div>`;
    el.querySelector('[data-act="reply"]').onclick = () => {
      document.querySelector('.tab[data-tab="chat"]').click();
      setQuote({ kind: 'session', sessionId: s.id, session: s.id, title: s.title });
    };
    const stopBtn = el.querySelector('[data-act="stop"]');
    if (stopBtn) stopBtn.onclick = () => window.gemi.sessionStop(s.id);
    box.appendChild(el);
  }
}

async function loadProjectsAndLater() {
  const projs = await window.gemi.projects();
  const pBox = $('projectsList');
  if (!projs || !projs.length) pBox.innerHTML = '<div class="hint">진행 중인 프로젝트가 없습니다.</div>';
  else {
    pBox.innerHTML = '';
    for (const p of projs) {
      const el = document.createElement('div');
      el.className = 'item-card';
      const stepsHtml = (p.steps || []).map(st => `<div style="font-size:12px">${st.status === 'done' ? '✅' : st.status === 'doing' ? '▶️' : '⬜'} ${esc(st.text)}</div>`).join('');
      el.innerHTML = `<div class="card-head"><b>${esc(p.title)}</b><span class="badge">${esc(p.status)}</span></div>
        <div class="hint">${esc(p.goal)}</div>${stepsHtml}
        <div style="margin-top:8px"><button class="btn sm danger">삭제</button></div>`;
      el.querySelector('button').onclick = () => window.gemi.projectRemove(p.id);
      pBox.appendChild(el);
    }
  }
  const laters = await window.gemi.later();
  const lBox = $('laterList');
  lBox.innerHTML = '';
  for (const it of (laters || [])) {
    const el = document.createElement('div');
    el.className = 'item-card row';
    el.style.justifyContent = 'space-between';
    el.innerHTML = `<label class="check-row" style="margin:0"><input type="checkbox" ${it.done ? 'checked' : ''}><span style="${it.done ? 'text-decoration:line-through;color:var(--muted)' : ''}">${esc(it.title)}</span></label><button class="icon-btn">✕</button>`;
    el.querySelector('input').onchange = () => window.gemi.laterToggle(it.id);
    el.querySelector('button').onclick = () => window.gemi.laterRemove(it.id);
    lBox.appendChild(el);
  }
}
$('laterAddBtn').onclick = () => {
  const v = $('laterInput').value.trim();
  if (!v) return;
  window.gemi.laterAdd({ title: v });
  $('laterInput').value = '';
};

$('autoType').onchange = () => {
  const isInt = $('autoType').value === 'interval';
  $('autoTime').classList.toggle('hidden', isInt);
  $('autoMins').classList.toggle('hidden', !isInt);
};
$('autoAddBtn').onclick = () => {
  const title = $('autoTitle').value.trim(), prompt = $('autoPrompt').value.trim();
  if (!title || !prompt) return;
  const tp = $('autoType').value;
  const schedule = tp === 'interval'
    ? { type: 'interval', minutes: Number($('autoMins').value) || 60 }
    : { type: 'daily', time: $('autoTime').value || '09:00', days: tp === 'weekday' ? [1, 2, 3, 4, 5] : [] };
  window.gemi.autoAdd({ title, prompt, schedule });
  $('autoTitle').value = ''; $('autoPrompt').value = '';
};
async function loadAutos() {
  const list = await window.gemi.autos();
  const box = $('autosList');
  if (!list || !list.length) { box.innerHTML = '<div class="hint">등록된 고정 업무가 없습니다.</div>'; return; }
  box.innerHTML = '';
  for (const j of list) {
    const el = document.createElement('div');
    el.className = 'item-card';
    el.innerHTML = `<div class="card-head"><b>${esc(j.title)}</b><span class="badge">${esc(j.when)}</span></div>
      <div class="hint">${esc(j.prompt)}</div>
      <div class="row">
        <button class="btn sm primary" data-a="run">지금 실행</button>
        <button class="btn sm" data-a="tog">${j.enabled ? '일시정지' : '다시 켜기'}</button>
        <button class="btn sm danger" data-a="del">삭제</button>
      </div>`;
    el.querySelector('[data-a="run"]').onclick = () => window.gemi.autoRun(j.id);
    el.querySelector('[data-a="tog"]').onclick = () => window.gemi.autoUpdate(j.id, { enabled: !j.enabled });
    el.querySelector('[data-a="del"]').onclick = () => window.gemi.autoRemove(j.id);
    box.appendChild(el);
  }
}

async function loadPerms() {
  const v = await window.gemi.permGet();
  const box = $('permsList');
  box.innerHTML = '';
  for (const c of v.cats) {
    const cur = v.policy[c.id];
    const el = document.createElement('div');
    el.className = 'item-card';
    el.innerHTML = `<div><b>${esc(c.name)}</b> <span class="hint">${esc(c.desc)}</span></div>
      <div class="seg">
        <button class="${cur === 'auto' ? 'active auto' : ''}" data-lv="auto">알아서 처리</button>
        <button class="${cur === 'ask' ? 'active ask' : ''}" data-lv="ask">내 확인 뒤 실행</button>
        <button class="${cur === 'block' ? 'active block' : ''}" data-lv="block">아예 금지</button>
      </div>`;
    el.querySelectorAll('button').forEach(b => {
      b.onclick = async () => { await window.gemi.permSet({ cat: c.id, level: b.dataset.lv }); loadPerms(); };
    });
    box.appendChild(el);
  }
  const rBox = $('permsRecent');
  rBox.innerHTML = (v.recent && v.recent.length)
    ? v.recent.map(r => `<div class="item-card"><div class="card-head"><b>${esc(r.names.join('·'))}</b><span class="badge">${r.act === 'block' ? '차단됨' : '확인 요청'}</span></div><div class="hint">${esc(r.what)}</div></div>`).join('')
    : '<div class="hint">최근 차단·확인 기록이 없습니다.</div>';
}
$('permResetBtn').onclick = async () => { await window.gemi.permReset(); loadPerms(); };

async function loadSettingsUI() {
  const s = await window.gemi.settingsGet();
  $('setName').value = s.assistantName || '제미';
  $('setHonor').value = s.honorific || '선생님';
  $('setTheme').value = s.theme || 'kakao';
  $('setHotkey').value = s.hotkey || 'Alt+Q';
  $('setTop').checked = !!s.alwaysOnTop;
  $('setAutoStart').checked = !!s.autoStart;
  $('hotkeyInfo').innerHTML = `현재 활성 단축키: <b>${esc(s.activeHotkey || s.hotkey || 'Alt+Q')}</b>`;
  const al = await window.gemi.phoneAlerts();
  if (al) {
    $('setPhoneAlerts').checked = !!al.on;
    $('setDiscordWebhook').value = al.discordWebhook || '';
    $('ntfyTopicInfo').innerHTML = `ntfy 앱 구독 주제: <code>${esc(al.topic)}</code>`;
  }
  const m = await window.gemi.models();
  const sel = $('setModel');
  sel.innerHTML = '';
  const list = (m && m.models && m.models.length) ? m.models : [{ id: s.model, name: s.model }];
  for (const item of list) {
    const opt = document.createElement('option');
    opt.value = item.id; opt.textContent = item.name;
    if (item.id === s.model) opt.selected = true;
    sel.appendChild(opt);
  }
}
$('setSaveBtn').onclick = async () => {
  const saved = await window.gemi.settingsSave({
    assistantName: $('setName').value.trim() || '제미',
    honorific: $('setHonor').value.trim() || '선생님',
    model: $('setModel').value,
    theme: $('setTheme').value,
    hotkey: $('setHotkey').value,
    alwaysOnTop: $('setTop').checked,
    autoStart: $('setAutoStart').checked,
  });
  $('botName').textContent = saved.assistantName;
  document.body.dataset.theme = saved.theme;
  $('hotkeyInfo').innerHTML = `현재 활성 단축키: <b>${esc(saved.activeHotkey || saved.hotkey || 'Alt+Q')}</b>`;
  alert('설정이 저장되었습니다.');
};
$('makeShortcutBtn').onclick = async () => {
  const r = await window.gemi.createShortcuts();
  if (r && r.desktop) alert('바탕화면과 시작 메뉴에 제미 바로가기를 만들었습니다.');
  else alert('바로가기 생성에 실패했습니다.');
};
$('restartBtn').onclick = () => window.gemi.restartAssistant();
$('clearChatBtn').onclick = async () => {
  if (!confirm('대화 기록을 초기화하고 제미 세션을 새로 시작할까요?')) return;
  await window.gemi.clearChat();
  chatLog = [];
  renderAllChat();
};
$('openWorkBtn').onclick = () => window.gemi.openFolder('work');
$('openDataBtn').onclick = () => window.gemi.openFolder('data');
$('phoneBtn').onclick = async () => {
  const info = await window.gemi.phoneInfo();
  if (!info) return;
  const box = $('phoneBox');
  box.classList.remove('hidden');
  if (info.mobileUrl) {
    box.innerHTML = `<img src="${info.qr}" alt="QR"><div style="margin-top:6px;color:#16A34A;font-weight:700">Tailscale 연결 완료! 폰 카메라로 QR을 찍으세요.</div><div style="margin-top:4px"><code>${esc(info.mobileUrl)}</code></div>`;
  } else {
    box.innerHTML = `<div style="padding:8px;background:var(--panel-bg);border-radius:8px;text-align:left;line-height:1.5">
      <b>Tailscale이 아직 ${info.tailscaleInstalled ? '로그인되지 않았습니다' : '설치되지 않았습니다'}.</b><br>
      1) PC와 휴대폰에 <b>Tailscale</b>을 설치하고 같은 계정으로 로그인하세요.<br>
      2) 로그인 후 이 버튼을 다시 누르면 휴대폰 전용 QR 코드가 자동으로 만들어집니다.<br>
      <span style="color:var(--muted)">(PC 로컬 테스트 주소: <code>${esc(info.localUrl)}</code>)</span>
    </div>`;
  }
};
$('tsDownloadBtn').onclick = () => window.gemi.openUrl('https://tailscale.com/download');
$('alertSaveBtn').onclick = async () => {
  const r = await window.gemi.phoneAlerts({ on: $('setPhoneAlerts').checked, discordWebhook: $('setDiscordWebhook').value });
  if (r) { $('ntfyTopicInfo').innerHTML = `ntfy 앱 구독 주제: <code>${esc(r.topic)}</code>`; alert('휴대폰 알림 설정이 저장되었습니다.'); }
};
$('alertTestBtn').onclick = () => { window.gemi.phoneTest(); alert('테스트 알림을 보냈습니다.'); };

$('screenBtn').onclick = async () => {
  const screens = await window.gemi.screens();
  const id = screens && screens[0] ? screens[0].id : '';
  currentFileCtx = null;
  $('fileModalTitle').textContent = 'PC 화면 실시간 보기';
  $('fileSaveBtn').classList.add('hidden');
  $('fileOpenExtBtn').classList.add('hidden');
  const selHtml = (screens && screens.length > 1)
    ? `<select id="screenPick" style="margin-bottom:8px;width:100%">${screens.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}</select>`
    : '';
  const srcFor = (sid) => `/screen?id=${encodeURIComponent(sid)}&w=1080&fps=2&key=${encodeURIComponent(window.GEMI_KEY || '')}`;
  $('fileModalBody').innerHTML = `${selHtml}<img id="screenImg" src="${srcFor(id)}" style="width:100%;border-radius:8px" alt="PC 화면 로딩 중…">`;
  const pick = $('screenPick');
  if (pick) pick.onchange = () => { $('screenImg').src = srcFor(pick.value); };
  $('fileModal').classList.remove('hidden');
};
const _origClose = $('fileCloseBtn').onclick;
$('fileCloseBtn').onclick = () => {
  const img = $('screenImg');
  if (img) img.src = '';
  _origClose();
};

// ---------------------------------------------------------------- 파일 보기/수정 모달
function openTextModal(title, text) {
  currentFileCtx = null;
  $('fileModalTitle').textContent = title;
  $('fileSaveBtn').classList.add('hidden');
  $('fileOpenExtBtn').classList.add('hidden');
  $('fileModalBody').innerHTML = `<pre style="white-space:pre-wrap;font-size:12px;margin:0">${esc(text)}</pre>`;
  $('fileModal').classList.remove('hidden');
}
async function openFileModal(n, fp) {
  const r = await window.gemi.viewFile(n, fp);
  if (!r || r.error) { alert((r && r.error) || '열지 못했습니다.'); return; }
  if (r.kind === 'external') return;
  currentFileCtx = { n, path: r.path };
  $('fileModalTitle').textContent = r.name;
  $('fileOpenExtBtn').classList.remove('hidden');
  if (r.kind === 'image') {
    $('fileSaveBtn').classList.add('hidden');
    $('fileModalBody').innerHTML = `<img src="${r.url}">`;
  } else {
    $('fileSaveBtn').classList.remove('hidden');
    $('fileModalBody').innerHTML = `<textarea id="fileEditor"></textarea>`;
    $('fileEditor').value = r.content || '';
  }
  $('fileModal').classList.remove('hidden');
}
$('fileCloseBtn').onclick = () => $('fileModal').classList.add('hidden');
$('fileOpenExtBtn').onclick = () => { if (currentFileCtx) window.gemi.openFile(currentFileCtx.path); };
$('fileSaveBtn').onclick = async () => {
  if (!currentFileCtx) return;
  const r = await window.gemi.saveFile(currentFileCtx.n, currentFileCtx.path, $('fileEditor').value);
  if (r && r.ok) alert('저장되었습니다 (백업 .bak 생성됨).');
  else alert((r && r.error) || '저장 실패');
};

// ---------------------------------------------------------------- 사용량 표시 & 실시간 이벤트
function renderUsage(u) {
  const pill = $('usagePill');
  if (!u || !u.ok) { pill.textContent = '사용량 확인'; return; }
  const s = u.session ? `5h ${u.session.left}%` : '';
  const w = u.weekly ? `주간 ${u.weekly.left}%` : '';
  pill.textContent = [s, w].filter(Boolean).join(' · ') || 'Gemini Pro';
}
$('usagePill').onclick = () => { $('usagePill').textContent = '갱신 중…'; window.gemi.usageRefresh(); };

async function boot() {
  if (window.GEMI_WEB) {
    $('screenBtn').classList.remove('hidden');
    $('voiceBtn').classList.add('hidden');
  }
  const st = await window.gemi.state();
  $('botName').textContent = st.name || '제미';
  document.title = st.name || '제미';
  document.body.dataset.theme = st.theme || 'kakao';
  chatLog = await window.gemi.history();
  renderAllChat();
  renderPending(await window.gemi.pendingCount());
  renderUsage(await window.gemi.usage());

  window.gemi.onAppend((m) => {
    chatLog.push(m);
    if (m.kind === 'answer') { renderAllChat(); return; }
    const el = renderMsg(m);
    if (el) { $('messages').appendChild(el); $('messages').scrollTop = $('messages').scrollHeight; }
  });
  window.gemi.onTyping(({ on }) => {
    $('streamingBox').classList.toggle('hidden', !on);
    if (!on) $('streamText').textContent = '';
    $('messages').scrollTop = $('messages').scrollHeight;
  });
  window.gemi.onDelta(({ text }) => {
    $('streamingBox').classList.remove('hidden');
    $('streamText').textContent = text;
    $('messages').scrollTop = $('messages').scrollHeight;
  });
  window.gemi.onStatus(({ text }) => {
    $('statusText').textContent = text || 'Gemini Pro 비서 대기 중';
  });
  window.gemi.onPresence(({ on }) => $('presenceDot').classList.toggle('on', !!on));
  window.gemi.onPending(renderPending);
  window.gemi.onUsage(renderUsage);
  window.gemi.onSessions(() => { if ($('tab-sessions').classList.contains('active')) loadSessions(); });
  window.gemi.onProjects(() => { if ($('tab-projects').classList.contains('active')) loadProjectsAndLater(); });
  window.gemi.onLater(() => { if ($('tab-projects').classList.contains('active')) loadProjectsAndLater(); });
  window.gemi.onAutos(() => { if ($('tab-autos').classList.contains('active')) loadAutos(); });
  window.gemi.onFocusCard(({ n }) => {
    const target = document.querySelector(`.msg-row[data-n="${n}"]`);
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  window.addEventListener('focus', () => window.gemi.markRead());
}

boot();
