'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.md': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.pdf': 'application/pdf',
};
const typeOf = (p) => TYPES[path.extname(p).toLowerCase()] || 'application/octet-stream';

function cookieOf(req, name) {
  const m = new RegExp('(?:^|;\\s*)' + name + '=([^;]+)').exec(req.headers.cookie || '');
  return m ? decodeURIComponent(m[1]) : null;
}

function startWebServer({ port, token, log, handlers, clients, backlog, screenApi, rendererDir, iconPath, cardFile, saveAttachment, appName }) {
  const nm = () => String((appName && appName()) || '제미');
  const escH = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  const MOBILE_HEAD = [
    '<meta name="apple-mobile-web-app-capable" content="yes">',
    '<meta name="mobile-web-app-capable" content="yes">',
    '<meta name="theme-color" content="#4285F4">',
    '<link rel="apple-touch-icon" href="icon.png">',
  ].join('\n');

  const NEED_KEY = () => `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escH(nm())}</title><script>try{var k=localStorage.getItem('gemi_key');if(k&&location.search.indexOf('key=')<0)location.replace('/?key='+encodeURIComponent(k));}catch(e){}</script>
<body style="font:16px sans-serif;padding:24px;background:#E8F0FE"><p>${escH(nm())} 접속 코드가 필요합니다.</p><p style="font-size:13px;color:#475569">PC 제미 앱 → 설정 → 휴대폰 접속 QR로 열어주세요.</p>
<form action="/" method="get"><input name="key" autocomplete="off" style="width:100%;font-size:16px;padding:10px;box-sizing:border-box;border:1px solid #99a;border-radius:8px" placeholder="접속 코드"><button style="margin-top:10px;font-size:16px;padding:10px 18px;border:0;border-radius:8px;background:#4285F4;color:#fff">열기</button></form></body></html>`;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://local');
    const send = (code, body, type = 'text/plain; charset=utf-8', extra = {}) => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', ...extra });
      res.end(body);
    };
    try {
      if (req.method === 'GET' && ['/app.js', '/style.css', '/web-bridge.js'].includes(url.pathname)) {
        return send(200, fs.readFileSync(path.join(rendererDir, url.pathname.slice(1))), typeOf(url.pathname));
      }
      if (req.method === 'GET' && url.pathname === '/icon.png' && iconPath && fs.existsSync(iconPath)) {
        return send(200, fs.readFileSync(iconPath), 'image/png', { 'Cache-Control': 'max-age=86400' });
      }

      const key = url.searchParams.get('key') || req.headers['x-gemi-key'] || cookieOf(req, 'gemi_key');
      if (key !== token) return send(401, NEED_KEY(), TYPES['.html']);

      if (req.method === 'GET' && url.pathname === '/manifest.json') {
        return send(200, JSON.stringify({
          name: nm(),
          short_name: nm(),
          start_url: `/?key=${encodeURIComponent(token)}`,
          display: 'standalone',
          background_color: '#BACEE0',
          theme_color: '#4285F4',
          icons: [{ src: 'icon.png', sizes: '64x64', type: 'image/png' }],
        }), TYPES['.json']);
      }

      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        let html = fs.readFileSync(path.join(rendererDir, 'index.html'), 'utf8');
        const head = MOBILE_HEAD + `\n<link rel="manifest" href="manifest.json?key=${encodeURIComponent(token)}">`;
        html = html.replace('<meta charset="utf-8">', '<meta charset="utf-8">\n' + head)
          .replace('<script src="app.js"></script>', '<script src="web-bridge.js"></script>\n<script src="app.js"></script>');
        return send(200, html, TYPES['.html'], {
          'Set-Cookie': `gemi_key=${encodeURIComponent(token)}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax`,
        });
      }

      // PC 화면 실시간 보기 (MJPEG 스트림 — 창을 닫으면 즉시 캡처 중지)
      if (req.method === 'GET' && url.pathname === '/screen') {
        if (!screenApi) return send(503, '화면 보기를 사용할 수 없습니다.');
        const id = url.searchParams.get('id') || '';
        const w = Math.min(Math.max(Number(url.searchParams.get('w')) || 1100, 320), 2560);
        const fps = Math.min(Math.max(Number(url.searchParams.get('fps')) || 2, 1), 5);
        const B = 'gemiframe';
        res.writeHead(200, {
          'Content-Type': `multipart/x-mixed-replace; boundary=${B}`,
          'Cache-Control': 'no-store, no-cache',
          Pragma: 'no-cache',
          Connection: 'close',
        });
        let alive = true, last = null, lastSent = 0, held = false;
        const stop = () => { alive = false; };
        req.on('close', stop); req.on('error', stop); res.on('error', stop);
        (async () => {
          try {
            const err = await screenApi.hold({ w, fps, id });
            held = true;
            if (err) { alive = false; log('화면 보기 실패', err); }
          } catch (e) { alive = false; log('화면 보기 실패', e.message); }
          while (alive) {
            const t0 = Date.now();
            const buf = screenApi.frame();
            const same = buf && last && buf.equals(last);
            if (buf && (!same || Date.now() - lastSent > 10000)) {
              last = buf; lastSent = Date.now();
              try {
                res.write(`--${B}\r\nContent-Type: image/jpeg\r\nContent-Length: ${buf.length}\r\n\r\n`);
                res.write(buf); res.write('\r\n');
              } catch (e) { break; }
            }
            const rest = Math.round(1000 / fps) - (Date.now() - t0);
            await new Promise(r => setTimeout(r, rest > 0 ? rest : 30));
          }
          if (held) { try { screenApi.release(); } catch (e) {} }
          try { res.end(); } catch (e) {}
        })();
        return;
      }

      if (req.method === 'GET' && url.pathname === '/file') {
        const fp = cardFile(Number(url.searchParams.get('n')), url.searchParams.get('p'));
        if (!fp) return send(404, '파일을 찾지 못했습니다');
        res.writeHead(200, {
          'Content-Type': typeOf(fp),
          'Content-Length': fs.statSync(fp).size,
          'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(path.basename(fp))}`,
          'Cache-Control': 'no-store',
        });
        return fs.createReadStream(fp).pipe(res);
      }

      if (req.method === 'POST' && url.pathname === '/upload') {
        const name = decodeURIComponent(String(req.headers['x-gemi-file'] || 'file'));
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 50 * 1024 * 1024) return send(413, JSON.stringify({ error: '50MB 이하만 올릴 수 있어요' }), TYPES['.json']);
          chunks.push(chunk);
        }
        const slot = saveAttachment(name, Buffer.concat(chunks));
        return send(200, JSON.stringify(slot), TYPES['.json']);
      }

      if (req.method === 'GET' && url.pathname === '/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.write(': hello\n\n');
        const buf = backlog || [];
        const newest = buf.length ? buf[buf.length - 1].seq : 0;
        const oldest = buf.length ? buf[0].seq : 0;
        const raw = req.headers['last-event-id'] != null ? req.headers['last-event-id'] : url.searchParams.get('since');
        if (raw == null || raw === '') {
          res.write(`id: ${newest}\ndata: ${JSON.stringify({ ch: 'web:hello', payload: { seq: newest } })}\n\n`);
        } else {
          const since = Number(raw) || 0;
          if (since > newest || (buf.length && since < oldest - 1)) {
            res.write(`data: ${JSON.stringify({ ch: 'web:resync', payload: {} })}\n\n`);
          } else {
            for (const e of buf) if (e.seq > since) res.write(e.data);
          }
        }
        clients.add(res);
        const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch (e) {} }, 25000);
        req.on('close', () => { clearInterval(ping); clients.delete(res); });
        return;
      }

      if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
        const ch = decodeURIComponent(url.pathname.slice(5));
        const h = handlers.get(ch);
        if (!h) return send(404, JSON.stringify({ error: 'no channel' }), TYPES['.json']);
        let body = '';
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 2e6) return send(413, 'too large');
        }
        let payload;
        try { payload = body ? JSON.parse(body).payload : undefined; } catch (e) { return send(400, 'bad json'); }
        const result = await h.fn({ web: true }, payload);
        return send(200, JSON.stringify({ result: h.invoke ? result : null }), TYPES['.json']);
      }
      send(404, 'not found');
    } catch (e) {
      log('웹 요청 오류', req.url, e.message);
      try { send(500, 'error'); } catch (e2) {}
    }
  });
  server.on('error', (e) => log('로컬 웹서버 오류', e.message));
  server.listen(port, '127.0.0.1', () => log('로컬 웹서버 시작', port));
  return server;
}

module.exports = { startWebServer };
