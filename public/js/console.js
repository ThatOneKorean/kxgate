import { el } from './api.js';
import { KEYMAP, K, BUILTIN_MACROS, charToKey } from './keymap.js';

const $ = (s) => document.querySelector(s);
const params = new URLSearchParams(location.search);
const portId = params.get('port');
const kvmId = params.get('kvm');
const kvmName = params.get('kvmName');
const portName = params.get('name') || portId;

const canvas = $('#screen');
const ctx = canvas.getContext('2d', { alpha: false });
const stage = $('#stage');

const prefs = Object.assign(
  { scale: 'fit', smooth: true, depth: '15bit', compression: 0, hideCursor: false },
  JSON.parse(localStorage.getItem('kx.console') ?? '{}'),
);
const savePrefs = () => localStorage.setItem('kx.console', JSON.stringify(prefs));

let ws = null;
let state = 'connecting';
let screenW = 0;
let screenH = 0;
let deviceMacros = [];
let mouseModes = [];
let mouseMode = null;
let buttons = 0;
const pressed = new Set();
let drawQueue = Promise.resolve();
const reconnectTimer = null;

$('#port-name').textContent = kvmName ? `${kvmName} / ${portName}` : portName;
document.title = `${portName}${kvmName ? ` (${kvmName})` : ''} · KXGate`;

// ----------------------------------------------------------- connection

function connect() {
  clearTimeout(reconnectTimer);
  setOverlay('connecting', 'Connecting…', `Opening a console session on ${portName}.`);
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const q = new URLSearchParams({ port: portId });
  if (kvmId) q.set('kvm', kvmId);
  ws = new WebSocket(`${proto}://${location.host}/ws/console?${q}`);
  ws.binaryType = 'arraybuffer';
  drawQueue = Promise.resolve();

  ws.onmessage = (ev) => {
    if (typeof ev.data === 'string') return onJson(JSON.parse(ev.data));
    const buf = ev.data;
    drawQueue = drawQueue.then(() => drawRects(buf)).catch((e) => console.error(e));
  };
  ws.onclose = (ev) => {
    if (state === 'closed') return;
    const reason = ev.reason || (ev.code === 1006 ? 'Connection to the gateway was lost.' : 'The session ended.');
    if (ev.code === 1006 && state === 'connecting') {
      // Upgrade refused: signed out, or the gateway could not sign in to the KVM.
      setOverlay(
        'closed',
        'Could not open the console',
        'You may need to sign in again, or the KVM is unreachable. Check its tab on the main page.',
      );
    } else {
      setOverlay('closed', 'Disconnected', reason);
    }
    state = 'closed';
    releaseAll(false);
  };
}

function send(o) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(o));
}

function onJson(m) {
  switch (m.t) {
    case 'ready':
      state = 'open';
      setOverlay(null);
      resize(m.width, m.height);
      deviceMacros = m.macros ?? [];
      mouseModes = m.mouseModes ?? [];
      mouseMode = m.mouseMode;
      renderMacros();
      renderMouseModes();
      setLeds(m.leds ?? {});
      $('#adjust-btn').hidden = !m.videoControls;
      $('#calibrate-btn').hidden = !m.videoControls;
      // Apply the user's saved video quality if it differs from the default.
      if (prefs.depth !== '15bit' || prefs.compression) applyVideo();
      stage.focus();
      break;
    case 'resize':
      resize(m.width, m.height);
      break;
    case 'osd':
      showOsd(m);
      break;
    case 'notice':
      toast(m.text, 'warn');
      break;
    case 'leds':
      setLeds(m.leds);
      break;
    case 'mouseModes':
      mouseModes = m.modes;
      renderMouseModes();
      break;
    case 'mouseMode':
      mouseMode = m.mode;
      renderMouseModes();
      break;
    case 'stats':
      $('#m-fps').textContent = `${m.fps} fps`;
      $('#m-kbps').textContent = m.kbps > 1000 ? `${(m.kbps / 1000).toFixed(1)} Mb/s` : `${m.kbps} kb/s`;
      break;
    case 'videoState':
      if (/unstable/i.test(m.state)) showOsd({ text: 'Video unstable…', timeout: 1500 });
      break;
    case 'videoSettings':
      fillAdjust(m.settings);
      break;
    case 'exclusive':
      if (m.on) toast('Another user has exclusive access to this port.', 'warn');
      break;
    case 'closed':
      state = 'closed';
      setOverlay('closed', 'Disconnected', m.reason || 'The KVM closed the session.');
      break;
  }
}

function setOverlay(kind, title, text) {
  const ov = $('#overlay');
  const dot = $('#conn-dot');
  dot.className = `dot ${kind === null ? 'ok' : kind === 'connecting' ? 'busy' : 'off'}`;
  if (kind === null) {
    ov.hidden = true;
    return;
  }
  ov.hidden = false;
  $('#ov-spin').hidden = kind !== 'connecting';
  $('#ov-title').textContent = title;
  $('#ov-text').textContent = text;
  $('#ov-actions').hidden = kind === 'connecting';
}

$('#reconnect-btn').addEventListener('click', () => {
  state = 'connecting';
  connect();
});

// --------------------------------------------------------------- video

function resize(w, h) {
  screenW = w;
  screenH = h;
  canvas.width = w;
  canvas.height = h;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);
  $('#m-res').textContent = `${w}×${h}`;
  applyScale();
}

async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function drawRects(buf) {
  const dv = new DataView(buf);
  if (dv.getUint8(0) !== 1) return;
  const n = dv.getUint16(2, true);
  const rects = [];
  for (let i = 0; i < n; i++) {
    const o = 4 + i * 8;
    rects.push([dv.getUint16(o, true), dv.getUint16(o + 2, true), dv.getUint16(o + 4, true), dv.getUint16(o + 6, true)]);
  }
  const rgb = await inflate(new Uint8Array(buf, 4 + n * 8));
  let p = 0;
  for (const [x, y, w, h] of rects) {
    if (!w || !h) continue;
    const img = new ImageData(w, h);
    const d = img.data;
    for (let i = 0, end = w * h * 4; i < end; i += 4) {
      d[i] = rgb[p++];
      d[i + 1] = rgb[p++];
      d[i + 2] = rgb[p++];
      d[i + 3] = 255;
    }
    ctx.putImageData(img, x, y);
  }
  send({ t: 'ack' });
}

function applyScale() {
  stage.classList.toggle('fit', prefs.scale === 'fit');
  stage.classList.toggle('actual', prefs.scale === 'actual');
  stage.classList.toggle('pixelated', !prefs.smooth);
  stage.classList.toggle('hide-cursor', prefs.hideCursor);
  if (prefs.scale === 'actual') {
    stage.classList.toggle('centered', stage.clientWidth >= screenW && stage.clientHeight >= screenH);
  }
  for (const b of document.querySelectorAll('[data-scale]')) b.setAttribute('aria-checked', String(b.dataset.scale === prefs.scale));
  $('#smooth-btn').setAttribute('aria-checked', String(prefs.smooth));
  $('#cursor-btn').setAttribute('aria-checked', String(prefs.hideCursor));
}
window.addEventListener('resize', applyScale);

let osdTimer = null;
function showOsd({ text, timeout }) {
  const o = $('#osd');
  clearTimeout(osdTimer);
  if (!text) {
    o.hidden = true;
    return;
  }
  o.textContent = text;
  o.hidden = false;
  // The KVM sends the duration; keep it within sensible bounds.
  let ms = 3000;
  if (typeof timeout === 'number' && timeout > 0 && timeout <= 30_000) ms = timeout;
  osdTimer = setTimeout(() => (o.hidden = true), ms);
}

function setLeds(l) {
  $('#led-num').classList.toggle('on', !!l.numlock);
  $('#led-caps').classList.toggle('on', !!l.capslock);
  $('#led-scroll').classList.toggle('on', !!l.scrolllock);
}

function toast(text, kind = '') {
  const t = el('div', { class: `toast ${kind}` }, text);
  $('#toasts').append(t);
  setTimeout(() => t.remove(), 6000);
}

// ------------------------------------------------------------ keyboard

function keyEvent(e, down) {
  if (state !== 'open') return;
  // Leave browser shortcuts for the toolbar dialogs alone.
  if (document.querySelector('dialog[open]')) return;
  const code = KEYMAP[e.code];
  if (code === undefined) return;
  e.preventDefault();
  e.stopPropagation();
  if (down) pressed.add(code);
  else if (!pressed.delete(code)) return; // never send a release we did not press
  send({ t: 'key', code, down });
}

stage.addEventListener('keydown', (e) => keyEvent(e, true));
stage.addEventListener('keyup', (e) => keyEvent(e, false));

function releaseAll(notify = true) {
  if (notify && pressed.size) send({ t: 'releaseAll' });
  pressed.clear();
  if (buttons && notify) {
    buttons = 0;
    sendPointer();
  }
}

window.addEventListener('blur', () => releaseAll());
stage.addEventListener('blur', () => releaseAll());
document.addEventListener('visibilitychange', () => document.hidden && releaseAll());

function playMacro(m) {
  if (m.confirm && !confirm(`Send ${m.name} to ${portName}?`)) return;
  send({ t: 'macro', keys: m.keys });
  stage.focus();
}

$('#cad-btn').addEventListener('click', () => {
  const cad = deviceMacros.find((m) => /ctrl.*alt.*del/i.test(m.name)) ?? BUILTIN_MACROS[0];
  playMacro({ ...cad, name: 'Ctrl+Alt+Delete', confirm: true });
});

function renderMacros() {
  const list = $('#macro-list');
  const seen = new Set();
  const items = [...deviceMacros, ...BUILTIN_MACROS].filter((m) => {
    const key = m.name.replace(/\s|\*/g, '').toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  list.replaceChildren(
    ...items.map((m) =>
      el(
        'button',
        {
          class: 'item',
          onclick: () => {
            closeMenus();
            playMacro(m);
          },
        },
        m.name,
        m.confirm ? el('span', { class: 'hint' }, 'confirm') : null,
      ),
    ),
  );
}

$('#release-btn').addEventListener('click', () => {
  closeMenus();
  send({ t: 'releaseAll' });
  pressed.clear();
  stage.focus();
});

$('#type-btn').addEventListener('click', async () => {
  closeMenus();
  const dlg = $('#type-dialog');
  const ta = $('#type-text');
  try {
    if (!ta.value && navigator.clipboard?.readText) ta.value = await navigator.clipboard.readText();
  } catch {
    /* clipboard permission denied: user can paste manually */
  }
  dlg.returnValue = '';
  dlg.onclose = () => {
    if (dlg.returnValue === 'type') typeText(ta.value);
    stage.focus();
  };
  dlg.showModal();
  ta.select();
});

async function typeText(text) {
  const skipped = new Set();
  for (const ch of text.replace(/\r\n?/g, '\n')) {
    const k = charToKey(ch);
    if (!k) {
      skipped.add(ch);
      continue;
    }
    const [code, shift] = k;
    if (shift) send({ t: 'key', code: K.ShiftLeft, down: true });
    send({ t: 'key', code, down: true });
    send({ t: 'key', code, down: false });
    if (shift) send({ t: 'key', code: K.ShiftLeft, down: false });
    await new Promise((r) => setTimeout(r, 12));
  }
  if (skipped.size) toast(`Skipped characters not on a US keyboard: ${[...skipped].join(' ')}`, 'warn');
}

// --------------------------------------------------------------- mouse

let lastPos = null;
let movePending = false;

function targetPos(e) {
  const r = canvas.getBoundingClientRect();
  // object-fit: contain inside the canvas box when fitting
  const scale = Math.min(r.width / screenW, r.height / screenH);
  const w = screenW * scale;
  const h = screenH * scale;
  const ox = r.left + (r.width - w) / 2;
  const oy = r.top + (r.height - h) / 2;
  const x = Math.round((e.clientX - ox) / scale);
  const y = Math.round((e.clientY - oy) / scale);
  return { x: Math.max(0, Math.min(screenW - 1, x)), y: Math.max(0, Math.min(screenH - 1, y)) };
}

function sendPointer() {
  if (!lastPos) return;
  send({ t: 'ptr', x: lastPos.x, y: lastPos.y, b: buttons });
}

const locked = () => document.pointerLockElement === canvas;

canvas.addEventListener('pointermove', (e) => {
  if (state !== 'open') return;
  if (locked()) {
    send({ t: 'rel', dx: e.movementX, dy: e.movementY, b: buttons });
    return;
  }
  lastPos = targetPos(e);
  if (!movePending) {
    movePending = true;
    requestAnimationFrame(() => {
      movePending = false;
      sendPointer();
    });
  }
});

const BTN = [1, 2, 4]; // left, middle, right
canvas.addEventListener('pointerdown', (e) => {
  if (state !== 'open') return;
  stage.focus();
  e.preventDefault();
  canvas.setPointerCapture?.(e.pointerId);
  buttons |= BTN[e.button] ?? 0;
  if (locked()) send({ t: 'rel', dx: 0, dy: 0, b: buttons });
  else {
    lastPos = targetPos(e);
    sendPointer();
  }
});
canvas.addEventListener('pointerup', (e) => {
  if (state !== 'open') return;
  buttons &= ~(BTN[e.button] ?? 0);
  if (locked()) send({ t: 'rel', dx: 0, dy: 0, b: buttons });
  else {
    lastPos = targetPos(e);
    sendPointer();
  }
});
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

let wheelAcc = 0;
canvas.addEventListener(
  'wheel',
  (e) => {
    if (state !== 'open') return;
    e.preventDefault();
    wheelAcc += e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
    const notches = Math.trunc(wheelAcc / 100);
    if (notches) {
      wheelAcc -= notches * 100;
      send({ t: 'wheel', d: notches, b: buttons });
    }
  },
  { passive: false },
);

function renderMouseModes() {
  for (const b of document.querySelectorAll('[data-mouse]')) {
    const m = b.dataset.mouse;
    b.hidden = !mouseModes.includes(m);
    b.setAttribute('aria-checked', String(m === mouseMode));
  }
}

for (const b of document.querySelectorAll('[data-mouse]')) {
  b.addEventListener('click', () => {
    send({ t: 'mouseMode', mode: b.dataset.mouse });
    closeMenus();
    stage.focus();
  });
}
for (const b of document.querySelectorAll('[data-sync]')) {
  b.addEventListener('click', () => {
    send({ t: 'sync', mode: b.dataset.sync });
    closeMenus();
    stage.focus();
  });
}

$('#lock-btn').addEventListener('click', () => {
  closeMenus();
  canvas.requestPointerLock?.();
});
document.addEventListener('pointerlockchange', () => {
  if (locked()) toast('Single cursor mode: press Esc to release the mouse.');
});

$('#cursor-btn').addEventListener('click', () => {
  prefs.hideCursor = !prefs.hideCursor;
  savePrefs();
  applyScale();
});

// --------------------------------------------------------------- menus

function closeMenus() {
  for (const m of document.querySelectorAll('.menu')) m.hidden = true;
  for (const b of document.querySelectorAll('[data-menu]')) b.setAttribute('aria-expanded', 'false');
}

for (const b of document.querySelectorAll('[data-menu]')) {
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    const menu = document.getElementById(b.dataset.menu);
    const open = !menu.hidden;
    closeMenus();
    if (open) return;
    const r = b.getBoundingClientRect();
    menu.style.left = `${Math.min(r.left, window.innerWidth - 250)}px`;
    menu.hidden = false;
    b.setAttribute('aria-expanded', 'true');
  });
}
document.addEventListener('click', (e) => {
  if (!e.target.closest('.menu')) closeMenus();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.querySelector('.menu:not([hidden])')) {
    closeMenus();
    stage.focus();
  }
});

// --------------------------------------------------------------- video

const QUALITIES = [
  ['15bit', 'Best — 15-bit color'],
  ['7bit', 'Good — 7-bit color'],
  ['4bit', 'Low — 4-bit color'],
  ['grey4', 'Grayscale, 16 levels'],
  ['grey2', 'Grayscale, 4 levels'],
  ['bw', 'Black & white'],
];

function renderQualities() {
  $('#quality-list').replaceChildren(
    ...QUALITIES.map(([id, label]) =>
      el(
        'button',
        {
          class: 'item',
          role: 'menuitemradio',
          'aria-checked': String(prefs.depth === id),
          onclick: () => {
            prefs.depth = id;
            savePrefs();
            renderQualities();
            applyVideo();
          },
        },
        label,
      ),
    ),
  );
  $('#comp').value = prefs.compression;
  $('#comp-val').textContent = prefs.compression;
}
renderQualities();

$('#comp').addEventListener('input', () => ($('#comp-val').textContent = $('#comp').value));
$('#comp').addEventListener('change', () => {
  prefs.compression = Number($('#comp').value);
  savePrefs();
  applyVideo();
});

function applyVideo() {
  send({ t: 'video', depth: prefs.depth, compression: prefs.compression });
}

$('#refresh-btn').addEventListener('click', () => {
  closeMenus();
  send({ t: 'refresh' });
});
$('#autosense-btn').addEventListener('click', () => {
  closeMenus();
  send({ t: 'autosense' });
});
$('#calibrate-btn').addEventListener('click', () => {
  closeMenus();
  send({ t: 'calibrate' });
});

for (const b of document.querySelectorAll('[data-scale]')) {
  b.addEventListener('click', () => {
    prefs.scale = b.dataset.scale;
    savePrefs();
    applyScale();
    closeMenus();
  });
}
$('#smooth-btn').addEventListener('click', () => {
  prefs.smooth = !prefs.smooth;
  savePrefs();
  applyScale();
});

// Video adjustment dialog
const ADJUST = [
  // [id, key, label, max]
  [0, 'brightness.r', 'Brightness red', 127],
  [1, 'brightness.g', 'Brightness green', 127],
  [2, 'brightness.b', 'Brightness blue', 127],
  [3, 'contrast.r', 'Contrast red', 255],
  [4, 'contrast.g', 'Contrast green', 255],
  [5, 'contrast.b', 'Contrast blue', 255],
  [6, 'clock', 'Clock', 4096],
  [7, 'phase', 'Phase', 31],
  [8, 'offsetX', 'Horizontal offset', 512],
  [9, 'offsetY', 'Vertical offset', 128],
  [12, 'noiseFilter', 'Noise filter', 7],
];
const adjustTimers = {};

function buildAdjust() {
  $('#adjust-rows').replaceChildren(
    ...ADJUST.map(([id, key, label, max]) => {
      const input = el('input', { type: 'range', min: 0, max, value: 0, 'data-key': key, id: `adj-${id}` });
      const val = el('span', { class: 'val' }, '0');
      input.addEventListener('input', () => {
        val.textContent = input.value;
        clearTimeout(adjustTimers[id]);
        adjustTimers[id] = setTimeout(() => send({ t: 'videoSet', id, value: Number(input.value) }), 60);
      });
      return el('div', { class: 'adjust-row' }, el('label', { for: `adj-${id}` }, label), input, val);
    }),
    ...[
      [10, 'autoColorCalibration', 'Auto color'],
      [11, 'autoAdjust', 'Auto adjust'],
    ].map(([id, key, label]) => {
      const cb = el('input', { type: 'checkbox', 'data-key': key, id: `adj-${id}` });
      cb.addEventListener('change', () => send({ t: 'videoSet', id, value: cb.checked ? 1 : 0 }));
      return el('div', { class: 'adjust-row check' }, el('label', { for: `adj-${id}` }, label), cb);
    }),
  );
}
buildAdjust();

function fillAdjust(s) {
  const get = (k) => k.split('.').reduce((o, p) => o?.[p], s);
  for (const input of $('#adjust-rows').querySelectorAll('input')) {
    const v = get(input.dataset.key);
    if (v === undefined) continue;
    if (input.type === 'checkbox') input.checked = !!v;
    else {
      if (input.dataset.key === 'clock' && s.hRes) {
        input.min = s.hRes + 2;
        input.max = Math.min(4096, s.clock + 500);
      }
      if (input.dataset.key === 'offsetY' && s.offsetYMax) input.max = s.offsetYMax;
      input.value = v;
      input.nextElementSibling.textContent = v;
    }
  }
}

$('#adjust-btn').addEventListener('click', () => {
  closeMenus();
  const dlg = $('#adjust-dialog');
  send({ t: 'videoSettings', on: true });
  dlg.returnValue = '';
  dlg.onclose = () => {
    const v = dlg.returnValue;
    if (v === 'save') send({ t: 'videoSet', id: 16 });
    else if (v === 'reset') send({ t: 'videoSet', id: 14 });
    else send({ t: 'videoSet', id: 17 });
    send({ t: 'videoSettings', on: false });
    stage.focus();
  };
  dlg.showModal();
});

// ---------------------------------------------------- fullscreen, shot

$('#full-btn').addEventListener('click', async () => {
  if (document.fullscreenElement) return document.exitFullscreen();
  await document.documentElement.requestFullscreen();
});
document.addEventListener('fullscreenchange', async () => {
  const fs = !!document.fullscreenElement;
  document.body.classList.toggle('fullscreen', fs);
  if (fs) {
    // Chromium: capture Esc, Alt+Tab, Win etc. for the target.
    try {
      await navigator.keyboard?.lock?.();
    } catch {
      /* not supported */
    }
    toast(navigator.keyboard?.lock ? 'Fullscreen: hold Esc to exit.' : 'Fullscreen: press Esc to exit.');
  } else {
    navigator.keyboard?.unlock?.();
  }
  setTimeout(applyScale, 50);
  stage.focus();
});
$('#hot-edge').addEventListener('mouseenter', () => {
  const tb = $('#toolbar');
  tb.classList.add('peek');
  setTimeout(() => tb.classList.remove('peek'), 2500);
});

$('#shot-btn').addEventListener('click', () => {
  canvas.toBlob((blob) => {
    const a = el('a', {
      href: URL.createObjectURL(blob),
      download: `${portName}-${new Date().toISOString().replace(/[:.]/g, '-')}.png`,
    });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }, 'image/png');
});

// ----------------------------------------------------------------- go

if (!portId) {
  setOverlay('closed', 'No target selected', 'Open a console from the targets page.');
} else {
  applyScale();
  connect();
}
