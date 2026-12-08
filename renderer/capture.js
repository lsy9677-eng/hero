'use strict';
const { ipcRenderer } = require('electron');
const q = new URLSearchParams(location.search);
const W = Math.max(320, Math.min(2560, Number(q.get('w')) || 1100));
const FPS = Math.max(1, Math.min(5, Number(q.get('fps')) || 2));

(async () => {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { frameRate: Math.max(FPS, 5) },
    audio: false,
  });
  const v = document.createElement('video');
  v.srcObject = stream;
  v.muted = true;
  v.playsInline = true;
  await v.play();
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d', { alpha: false });
  const tick = () => {
    if (v.videoWidth) {
      const h = Math.round(W * v.videoHeight / v.videoWidth);
      if (c.width !== W || c.height !== h) { c.width = W; c.height = h; }
      ctx.drawImage(v, 0, 0, W, h);
      const d = c.toDataURL('image/jpeg', 0.55);
      ipcRenderer.send('cap:frame', d.slice(d.indexOf(',') + 1));
    }
  };
  setInterval(tick, Math.round(1000 / FPS));
  tick();
})().catch((e) => ipcRenderer.send('cap:error', String((e && e.message) || e)));
