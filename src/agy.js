'use strict';
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const IS_WIN = process.platform === 'win32';

function findAgy(customExe) {
  const cands = [
    process.env.GEMI_AGY_EXE,
    customExe,
    IS_WIN ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'agy', 'bin', 'agy.exe') : null,
    IS_WIN ? path.join(os.homedir(), '.local', 'bin', 'agy.exe') : path.join(os.homedir(), '.local', 'bin', 'agy'),
    !IS_WIN ? '/opt/homebrew/bin/agy' : null,
    !IS_WIN ? '/usr/local/bin/agy' : null,
  ].filter(Boolean);
  for (const p of cands) {
    try { if (fs.existsSync(p)) return p; } catch (e) {}
  }
  return IS_WIN ? 'agy.exe' : 'agy';
}

function cleanEnv() {
  const env = { ...process.env, PYTHONIOENCODING: 'utf-8' };
  for (const k of Object.keys(env)) {
    if (k.startsWith('ELECTRON_')) delete env[k];
  }
  return env;
}

function execAgy(exe, args, timeout = 20000) {
  return new Promise((resolve) => {
    execFile(exe, args, { env: cleanEnv(), timeout, windowsHide: true, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }, (err, out, errOut) => {
      resolve({ ok: !err, code: err ? (err.code || 1) : 0, out: String(out || ''), err: String(errOut || '') });
    });
  });
}

async function listModels(exe) {
  const r = await execAgy(exe, ['models'], 20000);
  if (!r.ok) return [];
  const models = [];
  for (const line of r.out.split(/\r?\n/)) {
    const m = /^([a-z0-9._-]+)\t+(.+)$/i.exec(line.trim());
    if (m) models.push({ id: m[1].trim(), name: m[2].trim() });
  }
  // Gemini 모델을 위쪽으로 정렬
  models.sort((a, b) => {
    const ag = /^gemini/i.test(a.id) ? 0 : 1;
    const bg = /^gemini/i.test(b.id) ? 0 : 1;
    return ag - bg;
  });
  return models;
}

async function getUsage(exe) {
  const r = await execAgy(exe, ['usage'], 20000);
  if (!r.ok) return { ok: false, error: r.err || '사용량을 불러오지 못했어요' };
  const rows = [];
  for (const line of r.out.split(/\r?\n/)) {
    const parts = line.split('\t').map(s => s.trim()).filter(Boolean);
    if (parts.length >= 3 && /%$/.test(parts[2])) {
      rows.push({ group: parts[0], label: parts[1], left: parseInt(parts[2], 10), resetAt: parts[3] || null });
    }
  }
  const gem5 = rows.find(x => /gemini/i.test(x.group) && /five hour/i.test(x.label)) || null;
  const gemW = rows.find(x => /gemini/i.test(x.group) && /weekly/i.test(x.label)) || null;
  return { ok: true, session: gem5, weekly: gemW, all: rows };
}

function killTree(proc) {
  if (!proc || proc.exitCode !== null) return;
  try {
    if (IS_WIN) require('child_process').execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    else process.kill(-proc.pid, 'SIGKILL');
  } catch (e) {
    try { proc.kill('SIGKILL'); } catch (e2) {}
  }
}

class AgySession {
  constructor({ exe, cwd, model, conversationId, log, onInit, onDelta, onTool, onResult, onExit }) {
    this.exe = exe;
    this.cwd = cwd;
    this.model = model || '';
    this.conversationId = conversationId || null;
    this.log = log || (() => {});
    this.onInit = onInit || (() => {});
    this.onDelta = onDelta || (() => {});
    this.onTool = onTool || (() => {});
    this.onResult = onResult || (() => {});
    this.onExit = onExit || (() => {});
    this.proc = null;
    this.buf = '';
    this.turnText = '';
    this.toolsUsed = 0;
    this.touchedFiles = new Set();
  }

  alive() {
    return !!(this.proc && this.proc.exitCode === null);
  }

  start() {
    if (this.alive()) return;
    const args = [
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--dangerously-skip-permissions',
      '--disable-slash-commands',
    ];
    if (this.model) args.push('--model', this.model);
    if (this.conversationId) args.push('--conversation', this.conversationId);

    this.buf = '';
    this.proc = spawn(this.exe, args, {
      cwd: this.cwd,
      env: cleanEnv(),
      windowsHide: true,
      detached: !IS_WIN,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stderr.setEncoding('utf8');
    this.proc.stdout.on('data', (d) => this._onData(d));
    this.proc.stderr.on('data', (d) => {
      const s = d.trim();
      if (s) this.log('agy stderr', s.slice(0, 300));
    });
    this.proc.on('exit', (code) => {
      this.proc = null;
      this.onExit(code);
    });
    this.proc.on('error', (err) => {
      this.log('agy spawn error', err.message);
      this.onResult({ status: 'ERROR', response: '', error: err.message, tools: this.toolsUsed, files: [...this.touchedFiles] });
    });
  }

  sendTurn(text) {
    if (!this.alive()) this.start();
    this.turnText = '';
    this.toolsUsed = 0;
    this.touchedFiles.clear();
    const payload = JSON.stringify({ event: 'user', message: { content: String(text || '') } }) + '\n';
    this.proc.stdin.write(payload);
  }

  stop() {
    if (this.proc) killTree(this.proc);
    this.proc = null;
  }

  _onData(chunk) {
    this.buf += chunk;
    let idx;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx).trim();
      this.buf = this.buf.slice(idx + 1);
      if (!line) continue;
      let ev;
      try { ev = JSON.parse(line); } catch (e) { continue; }
      this._onEvent(ev);
    }
  }

  _onEvent(ev) {
    if (ev.event === 'init') {
      if (ev.conversation_id) this.conversationId = ev.conversation_id;
      this.onInit(ev);
      return;
    }
    if (ev.event === 'step_update' && ev.step_update) {
      const su = ev.step_update;
      if (su.conversation_id && !this.conversationId) this.conversationId = su.conversation_id;
      if (su.step_type === 'agent_response' && typeof su.text_delta === 'string') {
        this.turnText += su.text_delta;
        this.onDelta(this.turnText);
      } else if (su.step_type === 'tool') {
        if (su.state === 'DONE') this.toolsUsed++;
        const info = su.tool_info || {};
        const params = info.parameters || {};
        if (params.Path && /^(write_file|edit_file)$/.test(su.tool_name || '')) {
          this.touchedFiles.add(String(params.Path));
        }
        this.onTool(su);
      }
      return;
    }
    if (ev.event === 'result' && ev.result) {
      const r = ev.result;
      if (r.conversation_id) this.conversationId = r.conversation_id;
      this.onResult({
        conversationId: this.conversationId,
        status: r.status || 'SUCCESS',
        response: (r.response != null && r.response !== '') ? r.response : this.turnText,
        error: r.error || null,
        usage: r.usage || null,
        tools: this.toolsUsed,
        files: [...this.touchedFiles],
      });
    }
  }
}

module.exports = { findAgy, listModels, getUsage, killTree, AgySession };
