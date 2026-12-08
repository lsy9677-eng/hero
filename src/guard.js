'use strict';
// 제미(Gemi) 권한 지킴이 — Antigravity CLI PreToolUse 훅 & 분류기
// 일 종류별 3단계: auto(알아서 처리) / ask(내 확인 뒤 실행) / block(아예 금지)
const fs = require('fs');
const path = require('path');

const LEVELS = {
  auto: { name: '알아서 처리', color: 'green' },
  ask: { name: '내 확인 뒤 실행', color: 'yellow' },
  block: { name: '아예 금지', color: 'red' },
};

const CATS = [
  { id: 'research', name: '조사·검색', desc: '인터넷 검색, 자료 읽기', def: 'auto' },
  { id: 'docs', name: '정리·보고서', desc: '파일 정리, 문서·보고서 작성 및 수정', def: 'auto' },
  { id: 'send', name: '발송', desc: '메일·문자·메신저 전송, 댓글·답장 등록', def: 'ask' },
  { id: 'pay', name: '결제', desc: '결제·구매·송금·환불', def: 'ask' },
  { id: 'publish', name: '발행', desc: '글·페이지 공개, 배포, git push', def: 'ask' },
  { id: 'delete', name: '삭제', desc: '파일·자료·계정 삭제', def: 'ask' },
  { id: 'perm', name: '권한 변경', desc: '권한·공유·비밀번호·키·시스템 설정 변경', def: 'ask' },
];
const CAT_IDS = CATS.map(c => c.id);
const DEFAULTS = Object.fromEntries(CATS.map(c => [c.id, c.def]));

function normPolicy(p) {
  const out = { ...DEFAULTS };
  for (const id of CAT_IDS) if (p && LEVELS[p[id]]) out[id] = p[id];
  return out;
}

const B = '(?:^|[\\s;&|(`"\'])';
const RX = {
  delete: [
    new RegExp(B + '(?:rm|rmdir|rd|del|erase|unlink|shred|ri)(?:\\.exe)?\\s', 'i'),
    /Remove-Item|Clear-RecycleBin|\bgit\s+(?:clean|branch\s+-D|reset\s+--hard)|\bgit\s+push\b[^\n]*(?:--delete|\s:\S)/i,
    /\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA)|DELETE\s+FROM|TRUNCATE\s+TABLE)\b/i,
    /\bos\.(?:remove|unlink|rmdir)\s*\(|shutil\.rmtree|\bfs\.(?:rm|rmSync|unlink|unlinkSync|rmdir|rmdirSync)\s*\(|\brimraf\b/i,
  ],
  send: [
    /\b(?:sendmail|mailx|smtplib|nodemailer|Send-MailMessage)\b|\bmail\s+-s\b/i,
    /api\.resend\.com|sendgrid|mailgun|api\.telegram\.org|discord(?:app)?\.com\/api\/webhooks|hooks\.slack\.com|slack\.com\/api\/chat|kapi\.kakao\.com|solapi|aligo|coolsms|twilio/i,
    /\bgh\s+(?:issue|pr)\s+(?:comment|create|review)\b/i,
  ],
  pay: [
    /api\.stripe\.com|\bstripe\s+(?:charges|payment|refunds|payouts|transfers|checkout)|tosspayments|payapp\.kr|portone|api\.paypal\.com|kakaopay/i,
  ],
  publish: [
    /\bgit\s+push\b|\bgh\s+(?:release\s+create|pr\s+merge|repo\s+create)\b|\bnpm\s+publish\b|\bwrangler\s+(?:pages\s+)?(?:deploy|publish)\b|\bvercel\b(?:\s+--prod|\s+deploy)|\bnetlify\s+deploy\b|\bfirebase\s+deploy\b/i,
  ],
  perm: [
    new RegExp(B + '(?:chmod|chown|icacls|takeown|setfacl|sudo|runas|passwd|setx|netsh)\\s', 'i'),
    /\breg(?:\.exe)?\s+(?:add|delete|import)\b|Set-ItemProperty|New-ItemProperty|Set-ExecutionPolicy|Set-Acl|\bssh-keygen\b|\bgh\s+secret\b|\bgit\s+config\s+--global\b/i,
  ],
  docs: [new RegExp(B + '(?:mkdir|mv|cp|move|copy|ren|robocopy|xcopy)(?:\\.exe)?\\s', 'i')],
  research: [/\b(?:curl|wget|Invoke-WebRequest|Invoke-RestMethod|iwr|irm)\b[^\n]*https?:\/\/(?!127\.0\.0\.1|localhost)/i],
};

const MCP_RX = {
  pay: /pay|charge|purchase|checkout|refund|payout|transfer|billing|buy|order/i,
  delete: /delete|remove|trash|destroy|unpublish|archive|drop/i,
  send: /(?:^|_)(?:send|reply|post|comment|message|email|mail|dm|notify|invite|tweet)(?:_|$)/i,
  publish: /publish|deploy|push_files|create_or_update_file|merge_pull_request|release|upload/i,
  perm: /permission|share|grant|role|secret|password|token|api_key|collaborator|access/i,
};

function classify(toolName, args, opts = {}) {
  const name = String(toolName || '');
  const inp = args || {};
  const hits = new Set();
  const cmd = String(inp.CommandLine || inp.command || '');
  const text = name === 'run_command' ? cmd : JSON.stringify(inp);

  if (name === 'run_command') {
    for (const id of ['delete', 'send', 'pay', 'publish', 'perm', 'docs', 'research']) {
      if (RX[id].some(r => r.test(cmd))) hits.add(id);
    }
  } else if (/^(write_file|edit_file)$/.test(name)) {
    const p = String(inp.Path || inp.file_path || '').replace(/\\/g, '/');
    if (/\/\.agents\/hooks\.json$|\/\.gemini\/|\/\.ssh\/|\/drivers\/etc\/hosts$/i.test(p)) hits.add('perm');
    else hits.add('docs');
  } else if (name === 'search_web') {
    hits.add('research');
  } else if (name === 'call_mcp_tool' || name.startsWith('mcp_')) {
    const tool = name === 'call_mcp_tool' ? String(inp.ToolName || '') : name;
    for (const id of ['pay', 'delete', 'send', 'publish', 'perm']) {
      if (MCP_RX[id].test(tool)) hits.add(id);
    }
  }

  if (opts.protect && opts.protect.length && !/^(read_file|search_web|list_resources|read_resource)$/.test(name)) {
    const low = text.toLowerCase().replace(/\\\\/g, '/').replace(/\\/g, '/');
    if (opts.protect.some(p => p && low.includes(String(p).toLowerCase().replace(/\\/g, '/')))) hits.add('_guard');
  }
  return [...hits];
}

function decide(policy, cats, grantOk = () => false) {
  const pol = normPolicy(policy);
  if (cats.includes('_guard')) return { act: 'block', cats: ['_guard'] };
  const blocked = cats.filter(c => pol[c] === 'block');
  if (blocked.length) return { act: 'block', cats: blocked };
  const ask = cats.filter(c => pol[c] === 'ask' && !grantOk(c));
  if (ask.length) return { act: 'ask', cats: ask };
  return { act: 'allow', cats };
}

const catName = (id) => id === '_guard' ? '권한 설정 파일 보호' : ((CATS.find(c => c.id === id) || {}).name || id);

function reasonText(d) {
  const names = d.cats.map(catName).join('·');
  if (d.act === 'block') {
    return `[권한 설정] 막힘: "${names}"은(는) 선생님이 "아예 금지"로 막아 둔 일입니다. 이 작업은 실행하지 말고 다른 방법으로 우회하지도 마세요. 금지되어 실행하지 못했다고 선생님께 보고하세요.`;
  }
  return `[권한 설정] 확인 필요: "${names}"은(는) 선생님이 "내 확인 뒤 실행"으로 정해 둔 일입니다. 지금은 실행하지 말고 즉시 멈추세요. 무엇을 하려는지 한두 줄로 정리해 보고하고 선생님의 허락을 기다리세요. 다른 방법으로 우회하지 마세요.`;
}

module.exports = { LEVELS, CATS, CAT_IDS, DEFAULTS, normPolicy, classify, decide, reasonText, catName };

// Antigravity CLI PreToolUse 훅 엔트리포인트
if (require.main === module) {
  const dir = __dirname;
  const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) { return d; } };
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', d => { raw += d; });
  process.stdin.on('end', () => {
    let ev;
    try { ev = JSON.parse(raw); } catch (e) { process.stdout.write(JSON.stringify({ decision: 'allow' })); process.exit(0); }
    const tc = ev.toolCall || {};
    const toolName = tc.name || ev.tool_name || '';
    const toolArgs = tc.args || ev.tool_input || {};
    const sid = ev.conversationId || ev.session_id || '';
    const conf = readJson('policy.json', {});
    const cats = classify(toolName, toolArgs, { protect: conf.protect || [] });
    if (!cats.length) {
      process.stdout.write(JSON.stringify({ decision: 'allow' }));
      process.exit(0);
    }
    const now = Date.now();
    const grants = readJson('grants.json', []);
    const grantOk = (c) => Array.isArray(grants) && grants.some(g => g && g.sid === sid && g.until > now && Array.isArray(g.cats) && g.cats.includes(c));
    const d = decide(conf.policy || {}, cats, grantOk);
    if (d.act === 'allow') {
      process.stdout.write(JSON.stringify({ decision: 'allow' }));
      process.exit(0);
    }
    const what = toolName === 'run_command' ? String(toolArgs.CommandLine || '') : `${toolName} ${JSON.stringify(toolArgs)}`;
    try {
      fs.appendFileSync(path.join(dir, 'pending.jsonl'), JSON.stringify({
        t: now, sid, act: d.act, cats: d.cats, tool: toolName, what: what.slice(0, 300),
      }) + '\n');
    } catch (e) {}
    process.stdout.write(JSON.stringify({ decision: 'deny', reason: reasonText(d) }));
    process.exit(0);
  });
}
