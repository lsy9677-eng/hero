'use strict';
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

function scheduleText(s) {
  if (!s) return '';
  if (s.type === 'interval') {
    const m = Math.max(5, Number(s.minutes) || 60);
    return m % 60 === 0 ? `${m / 60}시간마다` : `${m}분마다`;
  }
  const names = ['일', '월', '화', '수', '목', '금', '토'];
  const days = Array.isArray(s.days) && s.days.length ? s.days.slice().sort().map(d => names[d]).join('·') : null;
  const when = days ? (s.days.length === 5 && s.days.join() === '1,2,3,4,5' ? '평일' : days + '요일') : '매일';
  return `${when} ${s.time || '09:00'}`;
}

function nextRunAt(job, from = new Date()) {
  if (!job || job.enabled === false) return null;
  const s = job.schedule || {};
  if (s.type === 'interval') {
    const m = Math.max(5, Number(s.minutes) || 60);
    const last = job.lastRun ? new Date(job.lastRun) : null;
    return new Date((last ? last.getTime() : from.getTime()) + m * 60000);
  }
  const [h, mi] = String(s.time || '09:00').split(':').map(Number);
  const days = Array.isArray(s.days) && s.days.length ? s.days : [0, 1, 2, 3, 4, 5, 6];
  for (let i = 0; i < 8; i++) {
    const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + i, h || 0, mi || 0, 0, 0);
    if (d <= from) continue;
    if (days.includes(d.getDay())) return d;
  }
  return null;
}

function isDue(job, now = new Date()) {
  if (!job || job.enabled === false) return false;
  const s = job.schedule || {};
  if (s.type === 'interval') {
    const m = Math.max(5, Number(s.minutes) || 60);
    if (!job.lastRun) return true;
    return now.getTime() - new Date(job.lastRun).getTime() >= m * 60000;
  }
  const days = Array.isArray(s.days) && s.days.length ? s.days : [0, 1, 2, 3, 4, 5, 6];
  if (!days.includes(now.getDay())) return false;
  const time = String(s.time || '09:00');
  if (hm(now) < time) return false;
  if (job.lastRun && ymd(new Date(job.lastRun)) === ymd(now)) return false;
  const [h, mi] = time.split(':').map(Number);
  const planned = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h || 0, mi || 0, 0, 0);
  return now.getTime() - planned.getTime() <= 6 * 3600 * 1000;
}

function normalize(job) {
  const s = job.schedule || {};
  const schedule = s.type === 'interval'
    ? { type: 'interval', minutes: Math.max(5, Number(s.minutes) || 60) }
    : {
        type: 'daily',
        time: /^\d{1,2}:\d{2}$/.test(s.time || '') ? s.time.padStart(5, '0') : '09:00',
        days: Array.isArray(s.days) ? s.days.filter(d => d >= 0 && d <= 6) : [],
      };
  return {
    id: job.id || 'a' + Date.now().toString(36),
    title: String(job.title || '이름 없는 고정 업무').slice(0, 60),
    prompt: String(job.prompt || '').trim(),
    cwd: job.cwd || null,
    schedule,
    enabled: job.enabled !== false,
    lastRun: job.lastRun || null,
    lastStatus: job.lastStatus || null,
    runs: Number(job.runs) || 0,
  };
}

module.exports = { scheduleText, nextRunAt, isDue, normalize, ymd, hm };
