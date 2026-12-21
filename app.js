/* Resonance Studio 2 — audio restoration for phone and desktop.
   Plain script, no build step. Runs as a local file, an installed app (PWA),
   or a Claude artifact. */
{
'use strict';

/* ================================================================
   Helpers
   ================================================================ */
const $ = id => document.getElementById(id);
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const dbToGain = db => Math.pow(10, db / 20);
const fmtTime = t => {
  if (!Number.isFinite(t) || t < 0) t = 0;
  const s = Math.floor(t), m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const isPhone = () => matchMedia('(max-width:860px)').matches;

/* ================================================================
   Settings model
   ================================================================ */
const EQ_DEF = [
  { name: 'Sub', freq: 60 }, { name: 'Bass', freq: 160 }, { name: 'Body', freq: 400 },
  { name: 'Voice', freq: 1000 }, { name: 'Presence', short: 'Pres.', freq: 2500 }, { name: 'Clarity', short: 'Clar.', freq: 6000 }, { name: 'Air', freq: 12000 }
];
const defaultConfig = () => ({
  hp: 30, lp: 20000, hum: 'off', humQ: 25, deess: 0,
  eq: [0, 0, 0, 0, 0, 0, 0],
  compressor: false, threshold: -20, ratio: 2.5, attack: 0.012, release: 0.18,
  gain: 0, width: 1
});
const RECIPES = {
  'Original':        { d: 'Untouched, neutral', s: defaultConfig() },
  'Archive restore': { d: 'Old tapes and vinyl', s: { hp: 90, lp: 13500, hum: 'off', humQ: 25, deess: 1, eq: [-1, 1, -2, 0, 2, 1, 0], compressor: true, threshold: -21, ratio: 2, attack: .014, release: .22, gain: 0, width: 1 } },
  'Voice focus':     { d: 'Speech, podcasts, memos', s: { hp: 115, lp: 16500, hum: 'off', humQ: 25, deess: 1.5, eq: [-2, -1, -2, 1.5, 3, 2, 0], compressor: true, threshold: -22, ratio: 2.6, attack: .01, release: .18, gain: 0, width: .8 } },
  'Warm analog':     { d: 'Rich and rounded', s: { hp: 45, lp: 13000, hum: 'off', humQ: 25, deess: 0, eq: [1, 2, 1, 0, -.5, -1, -1], compressor: true, threshold: -18, ratio: 2, attack: .025, release: .24, gain: 0, width: 1 } },
  'Bright detail':   { d: 'Open up dull recordings', s: { hp: 60, lp: 20000, hum: 'off', humQ: 25, deess: 0, eq: [0, 0, -1, 0, 1.5, 2, 3], compressor: false, threshold: -20, ratio: 2.5, attack: .012, release: .18, gain: -1, width: 1.1 } },
  'Radio tame':      { d: 'Soften brittle old mics', s: { hp: 110, lp: 11000, hum: 'off', humQ: 25, deess: 3, eq: [-2, 0, 1, 1, -2, -2, -2], compressor: true, threshold: -21, ratio: 2.8, attack: .009, release: .16, gain: 0, width: 1 } },
  'Phone recording': { d: 'Live music caught on a phone', s: { hp: 80, lp: 17000, hum: 'off', humQ: 25, deess: 2, eq: [-1, -2, -2.5, 0, 1, 1.5, 1], compressor: true, threshold: -24, ratio: 3, attack: .008, release: .2, gain: 0, width: 1.15 } }
};

function normalizeConfig(raw) {
  const base = defaultConfig();
  if (!raw || typeof raw !== 'object') return base;
  const c = { ...base };
  for (const k of ['hp', 'lp', 'humQ', 'deess', 'threshold', 'ratio', 'attack', 'release', 'gain', 'width'])
    if (raw[k] !== undefined && Number.isFinite(Number(raw[k]))) c[k] = Number(raw[k]);
  c.hp = clamp(c.hp, 20, 250); c.lp = clamp(c.lp, 4000, 20000); c.humQ = clamp(c.humQ, 5, 60);
  c.deess = clamp(c.deess, 0, 9); c.threshold = clamp(c.threshold, -45, 0); c.ratio = clamp(c.ratio, 1, 8);
  c.attack = clamp(c.attack, .001, .2); c.release = clamp(c.release, .05, 1); c.gain = clamp(c.gain, -12, 12);
  c.width = clamp(c.width, 0, 1.5);
  c.hum = ['off', '50', '60'].includes(String(raw.hum)) ? String(raw.hum) : 'off';
  c.compressor = !!raw.compressor;
  if (Array.isArray(raw.eq)) c.eq = EQ_DEF.map((_, i) => clamp(Number(raw.eq[i]) || 0, -12, 12));
  return c;
}

/* ================================================================
   State
   ================================================================ */
let config = defaultConfig();
let activeId = null, activeRecord = null, rawBytes = null, audioBuffer = null;
let peaks = [];
let presetName = 'Original';
let dry = false;
let visMode = 'spectrum';
let markA = null, markB = null, loopOn = false;
let undoStack = [], redoStack = [];
let library = [];
let storageReady = false;
let autosaveTimer = null, skipAutosave = false, toastTimer = null, loadSerial = 0;
const rt = { ctx: null, graph: null, source: null, playing: false, offset: 0, startedAt: 0, token: 0 };
const host = { downloads: null, desktop: null, inArtifact: false };

/* ================================================================
   Toast and in-page dialogs (no alert/confirm/prompt: they are blocked in some hosts)
   ================================================================ */
function toast(msg, err = false) {
  const el = $('toast');
  el.textContent = msg; el.classList.toggle('err', err); el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, 4200);
}
function ask({ title, text = '', input = null, ok = 'OK', danger = false }) {
  return new Promise(resolve => {
    $('askTitle').textContent = title; $('askText').textContent = text;
    $('askField').hidden = input === null; $('askInput').value = input ?? '';
    $('askYes').textContent = ok; $('askYes').style.background = danger ? 'var(--bad)' : '';
    $('askYes').style.borderColor = danger ? 'var(--bad)' : '';
    $('askSheet').hidden = false;
    if (input !== null) setTimeout(() => { $('askInput').focus(); $('askInput').select(); }, 50);
    const done = v => { $('askSheet').hidden = true; $('askYes').onclick = $('askNo').onclick = $('askInput').onkeydown = null; resolve(v); };
    $('askYes').onclick = () => done(input === null ? true : $('askInput').value);
    $('askNo').onclick = () => done(input === null ? false : null);
    $('askInput').onkeydown = e => { if (e.key === 'Enter') $('askYes').click(); };
  });
}

/* ================================================================
   Controls
   ================================================================ */
const CONTROL_DEFS = [
  { mount: 'cleanControls', key: 'hp', title: 'Rumble cut', help: 'Removes low thumps, handling noise and turntable rumble.', min: 20, max: 250, step: 5, fmt: v => `${v} Hz` },
  { mount: 'cleanControls', key: 'lp', title: 'Hiss cut', help: 'Rolls off top end where tape hiss lives. Lower = less hiss, darker sound.', min: 4000, max: 20000, step: 250, fmt: v => v >= 20000 ? 'Off' : `${(v / 1000).toFixed(1)} kHz` },
  { mount: 'cleanControls2', key: 'humQ', title: 'Hum filter tightness', help: 'Higher is more surgical. Lower removes more but can thin the sound.', min: 5, max: 60, step: 1, fmt: v => `Q ${v}` },
  { mount: 'cleanControls2', key: 'deess', title: 'Harshness', help: 'Tames piercing S sounds and brittle cymbals.', min: 0, max: 9, step: .5, fmt: v => Number(v) ? `−${Number(v).toFixed(1)} dB` : 'Off' },
  { mount: 'cleanControls2', key: 'width', title: 'Stereo width', help: '0% folds to mono (great for old recordings). Over 100% widens.', min: 0, max: 1.5, step: .05, fmt: v => `${Math.round(v * 100)}%` },
  { mount: 'dynControls', key: 'threshold', title: 'Threshold', help: 'Level where the compressor starts working.', min: -45, max: 0, step: 1, fmt: v => `${v} dB` },
  { mount: 'dynControls', key: 'ratio', title: 'Ratio', help: 'How strongly peaks are pulled down.', min: 1, max: 8, step: .1, fmt: v => `${Number(v).toFixed(1)}:1` },
  { mount: 'dynControls', key: 'attack', title: 'Attack', min: .001, max: .2, step: .001, fmt: v => `${Math.round(v * 1000)} ms` },
  { mount: 'dynControls', key: 'release', title: 'Release', min: .05, max: 1, step: .01, fmt: v => `${Math.round(v * 1000)} ms` },
  { mount: 'dynControls', key: 'gain', title: 'Output volume', min: -12, max: 12, step: .5, fmt: v => `${v > 0 ? '+' : ''}${Number(v).toFixed(1)} dB` }
];

function fillRange(input) {
  const p = (Number(input.value) - Number(input.min)) / (Number(input.max) - Number(input.min)) * 100;
  input.style.setProperty('--p', `${p}%`);
}
function beginEdit() { pushUndo(); }
function armUndo(el) {
  el.addEventListener('pointerdown', beginEdit);
  el.addEventListener('keydown', e => { if (e.key.startsWith('Arrow') || ['PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) if (!e.repeat) pushUndo(); });
}

function buildControls() {
  for (const d of CONTROL_DEFS) {
    const wrap = document.createElement('div');
    wrap.className = 'ctl';
    wrap.innerHTML = `<div class="between"><label for="ctl-${d.key}"></label><output id="out-${d.key}"></output></div>${d.help ? '<p class="help"></p>' : ''}<input id="ctl-${d.key}" type="range" min="${d.min}" max="${d.max}" step="${d.step}">`;
    wrap.querySelector('label').textContent = d.title;
    if (d.help) wrap.querySelector('.help').textContent = d.help;
    $(d.mount).appendChild(wrap);
    const s = $(`ctl-${d.key}`);
    armUndo(s);
    s.addEventListener('input', () => { fillRange(s); changeConfig({ [d.key]: Number(s.value) }); });
    s.addEventListener('dblclick', () => { pushUndo(); changeConfig({ [d.key]: defaultConfig()[d.key] }); });
  }
  EQ_DEF.forEach((b, i) => {
    const el = document.createElement('div');
    el.className = 'band';
    el.innerHTML = `<b><span class="full">${b.name}</span><span class="short">${b.short || b.name}</span></b><span>${b.freq >= 1000 ? b.freq / 1000 + 'k' : b.freq}</span><div class="vwrap"><input id="eq-${i}" type="range" min="-12" max="12" step=".5" value="0" aria-label="${b.name} ${b.freq} Hz"></div><span id="eqv-${i}" class="val mono">0</span>`;
    $('eqBands').appendChild(el);
    const s = $(`eq-${i}`);
    armUndo(s);
    s.addEventListener('input', () => { fillRange(s); const eq = [...config.eq]; eq[i] = Number(s.value); changeConfig({ eq }); });
    let lastTap = 0;
    const reset = () => { pushUndo(); const eq = [...config.eq]; eq[i] = 0; changeConfig({ eq }); };
    s.addEventListener('dblclick', reset);
    s.addEventListener('pointerup', e => { if (e.pointerType === 'touch') { const n = Date.now(); if (n - lastTap < 320) reset(); lastTap = n; } });
  });
}

function renderControls() {
  for (const d of CONTROL_DEFS) {
    const s = $(`ctl-${d.key}`);
    s.value = String(config[d.key]); fillRange(s);
    $(`out-${d.key}`).textContent = d.fmt(config[d.key]);
  }
  config.eq.forEach((v, i) => {
    const s = $(`eq-${i}`); s.value = String(v); fillRange(s);
    $(`eqv-${i}`).textContent = (v > 0 ? '+' : '') + (Number.isInteger(v) ? v : v.toFixed(1));
  });
  document.querySelectorAll('#humOptions button').forEach(b => b.classList.toggle('on', b.dataset.hum === config.hum));
  $('humOut').textContent = config.hum === 'off' ? 'Off' : `${config.hum} Hz + harmonics`;
  $('compressorToggle').checked = config.compressor;
  document.querySelectorAll('#dynControls input').forEach(i => { if (i.id !== 'ctl-gain') i.disabled = !config.compressor; });
}

/* ================================================================
   Undo / redo
   ================================================================ */
function pushUndo() {
  const snap = JSON.stringify(config);
  if (undoStack.at(-1) !== snap) { undoStack.push(snap); if (undoStack.length > 60) undoStack.shift(); redoStack = []; }
  updateUndoButtons();
}
function updateUndoButtons() { $('undoBtn').disabled = !undoStack.length; $('redoBtn').disabled = !redoStack.length; }
function applyConfig(c) {
  config = normalizeConfig(c);
  renderControls(); updateGraph(rt.graph, config, dry); drawEq(); highlightRecipe(); updateUndoButtons(); saveSoon();
}
function undo() { if (!undoStack.length) return; redoStack.push(JSON.stringify(config)); presetName = 'Custom'; applyConfig(JSON.parse(undoStack.pop())); toast('Undone'); }
function redo() { if (!redoStack.length) return; undoStack.push(JSON.stringify(config)); presetName = 'Custom'; applyConfig(JSON.parse(redoStack.pop())); toast('Redone'); }
function changeConfig(patch, { undo: u = false, preset = null } = {}) {
  if (u) pushUndo();
  presetName = preset ?? 'Custom';
  applyConfig({ ...config, ...patch });
}
function saveSoon() {
  if (skipAutosave || activeId == null || !storageReady) return;
  clearTimeout(autosaveTimer);
  const id = activeId, settings = structuredClone(config);
  autosaveTimer = setTimeout(() => mutateTrack(id, r => ({ ...r, settings })).catch(e => toast('Could not save settings: ' + e.message, true)), 500);
}

/* ================================================================
   Audio graph — shared by live playback and offline export
   ================================================================ */
function filt(ctx, type, f, q = 1) { const n = ctx.createBiquadFilter(); n.type = type; n.frequency.value = f; n.Q.value = q; return n; }

function buildGraph(ctx, dest, c, isDry) {
  const input = ctx.createGain(), dryG = ctx.createGain(), wetG = ctx.createGain(), master = ctx.createGain();
  const hp = filt(ctx, 'highpass', 30, .707), lp = filt(ctx, 'lowpass', 20000, .707);
  const hum = [filt(ctx, 'allpass', 60, 25), filt(ctx, 'allpass', 120, 25), filt(ctx, 'allpass', 180, 25)];
  const deess = filt(ctx, 'peaking', 6800, 2);
  const eq = EQ_DEF.map((b, i) => filt(ctx, i === 0 ? 'lowshelf' : i === 6 ? 'highshelf' : 'peaking', b.freq, i === 0 || i === 6 ? 1 : 1.1));
  const comp = ctx.createDynamicsCompressor(), compOn = ctx.createGain(), compOff = ctx.createGain();
  // Stereo width: L' = a*L + b*R, R' = b*L + a*R, with a=(1+w)/2, b=(1-w)/2
  const split = ctx.createChannelSplitter(2), merge = ctx.createChannelMerger(2);
  const ll = ctx.createGain(), lr = ctx.createGain(), rl = ctx.createGain(), rr = ctx.createGain();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 2048; analyser.smoothingTimeConstant = .75; analyser.minDecibels = -100; analyser.maxDecibels = -12;

  input.connect(dryG); dryG.connect(master);
  let s = input;
  for (const n of [hp, ...hum, lp, deess, ...eq]) { s.connect(n); s = n; }
  s.connect(comp); comp.connect(compOn); s.connect(compOff);
  compOn.connect(split); compOff.connect(split);
  split.connect(ll, 0); split.connect(lr, 0); split.connect(rl, 1); split.connect(rr, 1);
  ll.connect(merge, 0, 0); rl.connect(merge, 0, 0); lr.connect(merge, 0, 1); rr.connect(merge, 0, 1);
  merge.connect(wetG); wetG.connect(master);
  master.connect(analyser); analyser.connect(dest);

  const g = { input, dryG, wetG, master, hp, lp, hum, deess, eq, comp, compOn, compOff, ll, lr, rl, rr, analyser };
  updateGraph(g, c, isDry);
  return g;
}

function updateGraph(g, c, isDry) {
  if (!g) return;
  const nyq = (g.hp.context.sampleRate || 44100) / 2;
  g.hp.frequency.value = clamp(c.hp, 20, nyq * .98);
  g.lp.frequency.value = clamp(c.lp, 20, nyq * .98);
  g.lp.type = c.lp >= 20000 ? 'allpass' : 'lowpass';
  const base = c.hum === '50' ? 50 : 60;
  g.hum.forEach((n, i) => { n.type = c.hum === 'off' ? 'allpass' : 'notch'; n.frequency.value = base * (i + 1); n.Q.value = c.humQ * (1 + i * .5); });
  g.deess.gain.value = -c.deess;
  g.eq.forEach((n, i) => { n.gain.value = c.eq[i]; });
  g.comp.threshold.value = c.threshold; g.comp.ratio.value = c.ratio; g.comp.knee.value = 8;
  g.comp.attack.value = c.attack; g.comp.release.value = c.release;
  g.compOn.gain.value = c.compressor ? 1 : 0; g.compOff.gain.value = c.compressor ? 0 : 1;
  const a = (1 + c.width) / 2, b = (1 - c.width) / 2;
  g.ll.gain.value = a; g.rr.gain.value = a; g.lr.gain.value = b; g.rl.gain.value = b;
  g.wetG.gain.value = isDry ? 0 : 1; g.dryG.gain.value = isDry ? 1 : 0;
  g.master.gain.value = dbToGain(c.gain);
}

function ensureCtx() {
  if (!rt.ctx) {
    const C = window.AudioContext || window.webkitAudioContext;
    if (!C) throw new Error('This browser has no Web Audio support.');
    rt.ctx = new C({ latencyHint: 'playback' });
    rt.graph = buildGraph(rt.ctx, rt.ctx.destination, config, dry);
  }
  return rt.ctx;
}

/* ================================================================
   Playback
   ================================================================ */
const validRegion = () => audioBuffer && Number.isFinite(markA) && Number.isFinite(markB) && markB > markA + .05 && markB <= audioBuffer.duration + .001;
function position() {
  if (!audioBuffer) return 0;
  if (!rt.playing) return clamp(rt.offset, 0, audioBuffer.duration);
  let p = rt.offset + rt.ctx.currentTime - rt.startedAt;
  if (loopOn && validRegion() && p >= markB) p = markA + (p - markB) % (markB - markA);
  return clamp(p, 0, audioBuffer.duration);
}
function stopSource() {
  const s = rt.source; rt.source = null; rt.playing = false; rt.token++;
  if (s) { s.onended = null; try { s.stop(); } catch {} try { s.disconnect(); } catch {} }
}
async function play() {
  if (!audioBuffer) return;
  try {
    const ctx = ensureCtx();
    if (ctx.state !== 'running') await ctx.resume();
    if (rt.source) stopSource();
    if (rt.offset >= audioBuffer.duration - .01) rt.offset = loopOn && validRegion() ? markA : 0;
    const src = ctx.createBufferSource();
    src.buffer = audioBuffer; src.connect(rt.graph.input);
    if (loopOn && validRegion()) {
      src.loop = true; src.loopStart = markA; src.loopEnd = markB;
      if (rt.offset >= markB || rt.offset < markA) rt.offset = markA;
    }
    const token = ++rt.token;
    rt.source = src; rt.startedAt = ctx.currentTime; rt.playing = true;
    src.onended = () => {
      if (token !== rt.token) return;
      rt.source = null; rt.playing = false; rt.offset = audioBuffer?.duration || 0; syncPlayIcons();
    };
    src.start(0, clamp(rt.offset, 0, Math.max(0, audioBuffer.duration - .0001)));
    syncPlayIcons(); setMediaSession();
  } catch (e) {
    rt.playing = false; syncPlayIcons();
    toast('Could not start playback: ' + (e?.message || e), true);
  }
}
function pause() { if (!rt.playing) return; const p = position(); stopSource(); rt.offset = p; syncPlayIcons(); }
function toggle() { if (!audioBuffer) return; rt.playing ? pause() : play(); }
function seek(t) {
  if (!audioBuffer) return;
  const resume = rt.playing; stopSource();
  rt.offset = clamp(t, 0, audioBuffer.duration); syncPlayIcons();
  if (resume) play();
}
const PLAY_D = 'M7 4l13 8-13 8z', PAUSE_D = 'M6 4h4v16H6zM14 4h4v16h-4z';
function syncPlayIcons() {
  const d = rt.playing ? PAUSE_D : PLAY_D, label = rt.playing ? 'Pause' : 'Play';
  $('playIcon').setAttribute('d', d); $('dockIcon').setAttribute('d', d);
  $('playBtn').setAttribute('aria-label', label); $('dockPlay').setAttribute('aria-label', label);
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = rt.playing ? 'playing' : 'paused';
}
function setMediaSession() {
  if (!('mediaSession' in navigator) || !activeRecord) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({ title: activeRecord.name, artist: 'Resonance Studio' });
    navigator.mediaSession.setActionHandler('play', play);
    navigator.mediaSession.setActionHandler('pause', pause);
    navigator.mediaSession.setActionHandler('seekbackward', () => seek(position() - 5));
    navigator.mediaSession.setActionHandler('seekforward', () => seek(position() + 5));
  } catch {}
}

function setDry(v) {
  dry = !!v;
  updateGraph(rt.graph, config, dry);
  $('dryBtn').classList.toggle('on', dry); $('wetBtn').classList.toggle('on', !dry);
  $('dockAB').textContent = dry ? 'Original' : 'Restored';
  $('dockAB').classList.toggle('proc', !dry);
}

function syncRegion() {
  const ok = validRegion();
  $('regionLabel').textContent = ok ? `A ${fmtTime(markA)} → B ${fmtTime(markB)}` : (markA != null ? `A ${fmtTime(markA)} →` : 'Whole track');
  $('loopBtn').classList.toggle('on', loopOn);
  $('markABtn').classList.toggle('on', markA != null);
  $('markBBtn').classList.toggle('on', ok);
  $('exportRange').querySelector('[value=region]').disabled = !ok;
  if (rt.playing) { const p = position(); stopSource(); rt.offset = p; play(); }
}

/* ================================================================
   Waveform
   ================================================================ */
function sizeCanvas(cv) {
  const r = Math.min(2, window.devicePixelRatio || 1), b = cv.getBoundingClientRect();
  const w = Math.max(1, Math.floor(b.width * r)), h = Math.max(1, Math.floor(b.height * r));
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  return { ctx: cv.getContext('2d'), w, h, r };
}
const cssVar = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
let colors = {};
function readColors() { colors = { acc: cssVar('--acc'), wave: cssVar('--wave'), ink: cssVar('--ink'), panel2: cssVar('--panel2'), line: cssVar('--line'), mute: cssVar('--mute') }; }

function computePeaks() {
  peaks = [];
  if (!audioBuffer) return;
  const N = 1200, chs = [];
  for (let c = 0; c < Math.min(2, audioBuffer.numberOfChannels); c++) chs.push(audioBuffer.getChannelData(c));
  const len = chs[0].length, stride = Math.max(1, Math.floor(len / N)), hop = Math.max(1, Math.floor(stride / 64));
  for (let i = 0; i < N; i++) {
    let pk = 0;
    for (const ch of chs) for (let j = i * stride, e = Math.min(len, (i + 1) * stride); j < e; j += hop) { const v = Math.abs(ch[j]); if (v > pk) pk = v; }
    peaks.push(pk);
  }
}
function drawWave() {
  const { ctx, w, h, r } = sizeCanvas($('waveCanvas'));
  ctx.clearRect(0, 0, w, h);
  if (!audioBuffer || !peaks.length) return;
  const dur = audioBuffer.duration, mid = h / 2;
  if (markA != null) {
    const x1 = markA / dur * w, x2 = validRegion() ? markB / dur * w : x1 + 2 * r;
    ctx.fillStyle = colors.acc + '26'; ctx.fillRect(x1, 0, x2 - x1, h);
    ctx.fillStyle = colors.acc; ctx.fillRect(x1, 0, 2 * r, h); if (validRegion()) ctx.fillRect(x2 - 2 * r, 0, 2 * r, h);
  }
  const p = position() / dur * w, bw = 3 * r, gap = 2 * r, n = Math.floor(w / (bw + gap));
  const maxPk = Math.max(.05, ...peaks);
  for (let i = 0; i < n; i++) {
    const v = peaks[Math.min(peaks.length - 1, Math.floor(i / n * peaks.length))] / maxPk;
    const x = i * (bw + gap), bh = Math.max(2 * r, v * h * .44);
    ctx.fillStyle = x <= p ? colors.acc : colors.wave;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, mid - bh, bw, bh * 2, bw / 2); else ctx.rect(x, mid - bh, bw, bh * 2);
    ctx.fill();
  }
  ctx.fillStyle = colors.ink; ctx.fillRect(p - r, 0, 2 * r, h);
}
{
  const box = $('waveBox');
  let down = false;
  const at = e => { const b = box.getBoundingClientRect(); return clamp((e.clientX - b.left) / b.width, 0, 1) * (audioBuffer?.duration || 0); };
  box.addEventListener('pointerdown', e => { if (!audioBuffer) return; down = true; box.setPointerCapture(e.pointerId); seek(at(e)); });
  box.addEventListener('pointermove', e => { if (down) { rt.offset = at(e); if (rt.playing) seek(rt.offset); } });
  box.addEventListener('pointerup', () => { down = false; });
  box.addEventListener('pointercancel', () => { down = false; });
  box.addEventListener('keydown', e => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); seek(position() - 5); }
    if (e.key === 'ArrowRight') { e.preventDefault(); seek(position() + 5); }
  });
}

/* ================================================================
   Visualizer
   ================================================================ */
const spectroBuf = document.createElement('canvas');
function heat(t) { t = clamp(t, 0, 1); return `rgb(${Math.round(20 + 235 * t)},${Math.round(20 + 160 * t * t)},${Math.round(60 + 60 * Math.sin(Math.PI * t) - 40 * t)})`; }
let freqData = null, timeData = null;
function drawVis() {
  const { ctx, w, h, r } = sizeCanvas($('visCanvas'));
  ctx.fillStyle = '#0b0c0f'; ctx.fillRect(0, 0, w, h);
  const an = rt.graph?.analyser;
  if (an) {
    if (!freqData || freqData.length !== an.frequencyBinCount) freqData = new Uint8Array(an.frequencyBinCount);
    if (!timeData || timeData.length !== an.fftSize) timeData = new Uint8Array(an.fftSize);
    an.getByteFrequencyData(freqData); an.getByteTimeDomainData(timeData);
  }
  const acc = colors.acc || '#ff5a3d';
  if (visMode === 'spectrum') {
    const n = Math.min(96, Math.floor(w / (6 * r))), bins = freqData?.length || 0, sr = rt.ctx?.sampleRate || 48000;
    for (let i = 0; i < n; i++) {
      const f = 30 * Math.pow(18000 / 30, i / (n - 1)), idx = Math.min(bins - 1, Math.round(f / (sr / 2) * bins));
      const v = freqData ? (freqData[idx] || 0) / 255 : 0;
      const bh = Math.max(2 * r, v * v * h * .92), x = i / n * w, bw = w / n * .7;
      const g = ctx.createLinearGradient(0, h - bh, 0, h); g.addColorStop(0, acc); g.addColorStop(1, '#5b8cff');
      ctx.fillStyle = g; ctx.fillRect(x, h - bh, bw, bh);
    }
  } else if (visMode === 'scope') {
    ctx.strokeStyle = acc; ctx.lineWidth = 2 * r; ctx.beginPath();
    const len = timeData?.length || 0;
    for (let x = 0; x < w; x += r) { const v = len ? timeData[Math.floor(x / w * len)] / 255 : .5; const y = v * h; x ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
    ctx.stroke();
  } else if (visMode === 'orbit') {
    const cx = w / 2, cy = h / 2, base = Math.min(w, h) * .22, n = 144;
    for (let i = 0; i < n; i++) {
      const v = freqData ? (freqData[Math.floor(Math.pow(i / n, 1.6) * (freqData.length - 1))] || 0) / 255 : 0;
      const a = i / n * Math.PI * 2 - Math.PI / 2, L = Math.max(3 * r, v * base * 1.1);
      ctx.strokeStyle = i % 2 ? acc : '#5b8cff'; ctx.lineWidth = 2.5 * r; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * base, cy + Math.sin(a) * base); ctx.lineTo(cx + Math.cos(a) * (base + L), cy + Math.sin(a) * (base + L)); ctx.stroke();
    }
  } else {
    if (spectroBuf.width !== w || spectroBuf.height !== h) { spectroBuf.width = w; spectroBuf.height = h; }
    const sc = spectroBuf.getContext('2d'), step = Math.max(1, Math.floor(r));
    sc.drawImage(spectroBuf, step, 0, w - step, h, 0, 0, w - step, h);
    for (let y = 0; y < h; y += step) {
      const idx = Math.floor(Math.pow(1 - y / h, 2.2) * ((freqData?.length || 1) - 1));
      sc.fillStyle = heat(freqData ? clamp(((freqData[idx] || 0) / 255 - .1) * 1.4, 0, 1) : 0);
      sc.fillRect(w - step, y, step, step);
    }
    ctx.drawImage(spectroBuf, 0, 0);
  }
}
const VIS_LABELS = { spectrum: 'Frequency spectrum', scope: 'Waveform (oscilloscope)', orbit: 'Frequency orbit', spectrogram: 'Spectrogram, frequency over time' };
document.querySelectorAll('#visModes .chip').forEach(b => b.addEventListener('click', () => {
  visMode = b.dataset.mode;
  document.querySelectorAll('#visModes .chip').forEach(x => x.classList.toggle('on', x === b));
  $('visLabel').textContent = VIS_LABELS[visMode];
}));

/* ================================================================
   EQ curve
   ================================================================ */
const eqFreqs = new Float32Array(240).map((_, i) => 20 * Math.pow(1000, i / 239));
function drawEq() {
  const cv = $('eqCanvas'); if (!cv.offsetParent) return;
  const { ctx, w, h, r } = sizeCanvas(cv);
  ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = colors.line; ctx.lineWidth = r;
  for (const db of [-6, 0, 6]) { const y = (12 - db) / 24 * h; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
  ctx.fillStyle = colors.mute; ctx.font = `${11 * r}px Inter, sans-serif`;
  for (const [f, l] of [[100, '100'], [1000, '1k'], [10000, '10k']]) { const x = Math.log(f / 20) / Math.log(1000) * w; ctx.fillText(l, x + 3 * r, h - 5 * r); ctx.fillRect(x, 0, r, h); }
  const mag = new Float32Array(eqFreqs.length).fill(1);
  if (rt.graph) {
    const t = new Float32Array(eqFreqs.length), ph = new Float32Array(eqFreqs.length);
    for (const f of rt.graph.eq) { f.getFrequencyResponse(eqFreqs, t, ph); for (let i = 0; i < mag.length; i++) mag[i] *= t[i] || 1; }
  } else {
    for (let i = 0; i < mag.length; i++) { let db = 0; EQ_DEF.forEach((b, j) => { const d = Math.log2(eqFreqs[i] / b.freq); db += config.eq[j] * Math.exp(-(d * d) / 1.3); }); mag[i] = dbToGain(db); }
  }
  const pts = [...mag].map((m, i) => [i / (mag.length - 1) * w, (12 - clamp(20 * Math.log10(Math.max(1e-6, m)), -12, 12)) / 24 * h]);
  ctx.beginPath(); ctx.moveTo(0, h / 2); pts.forEach(([x, y]) => ctx.lineTo(x, y)); ctx.lineTo(w, h / 2); ctx.closePath();
  ctx.fillStyle = colors.acc + '30'; ctx.fill();
  ctx.beginPath(); pts.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
  ctx.strokeStyle = colors.acc; ctx.lineWidth = 2.5 * r; ctx.stroke();
}

/* ================================================================
   Animation loop
   ================================================================ */
let lastUi = 0;
function frame(t) {
  if (!document.hidden) {
    drawVis();
    if (rt.playing || t - lastUi > 250) { drawWave(); updateTimes(); lastUi = t; }
  }
  requestAnimationFrame(frame);
}
let seekingDock = false;
function updateTimes() {
  const p = position(), d = audioBuffer?.duration || 0;
  $('curTime').textContent = fmtTime(p); $('durTime').textContent = fmtTime(d);
  $('dockCur').textContent = fmtTime(p); $('dockDur').textContent = fmtTime(d);
  if (!seekingDock) { $('dockSeek').value = d ? String(Math.round(p / d * 1000)) : '0'; fillRange($('dockSeek')); }
  $('waveBox').setAttribute('aria-valuenow', d ? String(Math.round(p / d * 100)) : '0');
}

/* ================================================================
   Track loading
   ================================================================ */
const TRACK_CONTROLS = ['exportBtn', 'playBtn', 'backBtn', 'fwdBtn', 'markABtn', 'markBBtn', 'loopBtn', 'clearABBtn', 'dryBtn', 'wetBtn', 'dockPlay', 'dockAB', 'dockSeek'];
function enableTrack(on) { for (const id of TRACK_CONTROLS) $(id).disabled = !on; }

async function loadTrack(record, bytes) {
  const id = ++loadSerial;
  stopSource(); rt.offset = 0; syncPlayIcons(); enableTrack(false);
  try {
    const decoded = await ensureCtx().decodeAudioData(bytes.slice(0));
    if (id !== loadSerial) return;
    rawBytes = bytes; audioBuffer = decoded; activeRecord = record; activeId = record.id ?? null;
    skipAutosave = true;
    config = normalizeConfig(record.settings); presetName = 'Custom';
    undoStack = []; redoStack = []; updateUndoButtons();
    setDry(false); renderControls(); updateGraph(rt.graph, config, false); highlightRecipe(); drawEq();
    markA = markB = null; loopOn = false;
    computePeaks(); showMeta(); syncRegion(); updateTimes();
    enableTrack(true);
    $('waveHint').hidden = true; $('emptyCta').hidden = true; $('savedBadge').hidden = activeId === null;
    queueMicrotask(() => { if (activeId === record.id) skipAutosave = false; });
    renderLibrary();
    toast('Ready: ' + record.name);
  } catch (e) {
    enableTrack(!!audioBuffer);
    toast('This browser cannot decode that file: ' + (e?.message || e), true);
  }
}
function showMeta() {
  if (!audioBuffer) return;
  const name = activeRecord?.name || 'Untitled';
  $('trackName').textContent = name.replace(/\.[^.]+$/, '');
  $('dockName').textContent = name;
  const ch = audioBuffer.numberOfChannels;
  const mb = (activeRecord?.size || rawBytes?.byteLength || 0) / 1048576;
  $('trackMeta').textContent = `${fmtTime(audioBuffer.duration)} · ${ch === 1 ? 'Mono' : ch === 2 ? 'Stereo' : ch + ' channels'} · ${(audioBuffer.sampleRate / 1000).toFixed(1)} kHz · ${mb.toFixed(1)} MB`;
  $('statRate').textContent = `${(audioBuffer.sampleRate / 1000).toFixed(1)} kHz`;
  $('statCh').textContent = ch === 1 ? 'Mono' : ch === 2 ? 'Stereo' : String(ch);
  $('statLen').textContent = fmtTime(audioBuffer.duration);
  let pk = 0;
  for (let c = 0; c < ch; c++) { const d = audioBuffer.getChannelData(c), hop = Math.max(1, Math.floor(d.length / 300000)); for (let i = 0; i < d.length; i += hop) { const v = Math.abs(d[i]); if (v > pk) pk = v; } }
  $('statPeak').textContent = pk ? `${(20 * Math.log10(pk)).toFixed(1)} dB` : '−∞';
}

/* ================================================================
   Library (IndexedDB) — same database as Resonance 1, so saved tracks carry over
   ================================================================ */
const DB_NAME = 'resonance-archive-studio-v1', STORE = 'tracks';
let dbp = null;
function openDb() {
  if (!('indexedDB' in window)) return Promise.reject(new Error('IndexedDB is not supported'));
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const q = indexedDB.open(DB_NAME, 1);
    q.onupgradeneeded = () => { const db = q.result; if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true }).createIndex('signature', 'signature', { unique: true }); };
    q.onsuccess = () => res(q.result);
    q.onerror = () => rej(q.error || new Error('Storage unavailable'));
    q.onblocked = () => rej(new Error('Close other tabs using Resonance.'));
  });
  dbp.catch(() => { dbp = null; });
  return dbp;
}
const meta = r => ({ id: r.id, name: r.name, size: r.size, createdAt: r.createdAt, signature: r.signature, settings: r.settings });
async function readAll() { const db = await openDb(); return new Promise((res, rej) => { const q = db.transaction(STORE).objectStore(STORE).getAll(); q.onsuccess = () => res(q.result.map(meta)); q.onerror = () => rej(q.error); }); }
async function getTrack(id) { const db = await openDb(); return new Promise((res, rej) => { const q = db.transaction(STORE).objectStore(STORE).get(id); q.onsuccess = () => q.result ? res(q.result) : rej(new Error('Track is missing.')); q.onerror = () => rej(q.error); }); }
async function addTrack(rec) {
  const db = await openDb();
  return new Promise((res, rej) => {
    const tx = db.transaction(STORE, 'readwrite'), st = tx.objectStore(STORE); let out = null;
    const f = st.index('signature').get(rec.signature);
    f.onsuccess = () => { if (f.result) { out = f.result; return; } const a = st.add(rec); a.onsuccess = () => { out = { ...rec, id: a.result }; }; };
    tx.oncomplete = () => res(out); tx.onerror = () => rej(tx.error || new Error('Save failed'));
  });
}
async function mutateTrack(id, fn) {
  const db = await openDb();
  return new Promise((res, rej) => {
    const tx = db.transaction(STORE, 'readwrite'), st = tx.objectStore(STORE), q = st.get(id);
    q.onsuccess = () => { if (q.result) st.put(fn(q.result) || q.result); };
    tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error || new Error('Update failed'));
  });
}
async function deleteTrack(id) {
  const db = await openDb();
  await new Promise((res, rej) => { const tx = db.transaction(STORE, 'readwrite'); tx.objectStore(STORE).delete(id); tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
  if (activeId === id) { activeId = null; if (activeRecord) activeRecord = { ...activeRecord, id: null }; $('savedBadge').hidden = true; }
  await refreshLibrary();
}
async function refreshLibrary() { library = (await readAll()).sort((a, b) => b.createdAt - a.createdAt); renderLibrary(); }

const DISC = '<svg class="i" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5"/></svg>';
const MORE = '<svg class="i" viewBox="0 0 24 24"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></svg>';
function renderLibrary() {
  const q = $('searchLibrary').value.toLowerCase().trim();
  const items = library.filter(x => x.name.toLowerCase().includes(q));
  $('trackCount').textContent = `${library.length} track${library.length === 1 ? '' : 's'}`;
  const area = $('libraryList'); area.innerHTML = '';
  if (!items.length) {
    const e = document.createElement('div'); e.className = 'empty';
    e.textContent = library.length ? 'No matching recordings.' : (storageReady ? 'Nothing here yet. Add or record a track to start.' : 'Saving is unavailable in this browser view. You can still load, play and export audio.');
    area.appendChild(e); return;
  }
  for (const it of items) {
    const row = document.createElement('div');
    row.className = 'track' + (activeId === it.id ? ' sel' : '');
    row.innerHTML = `<button class="open"><span class="disc">${DISC}</span><span style="min-width:0"><div class="nm"></div><div class="mt"></div></span></button><button class="x" aria-label="Track options">${MORE}</button>`;
    row.querySelector('.nm').textContent = it.name;
    row.querySelector('.mt').textContent = `${(it.size / 1048576).toFixed(1)} MB · ${new Date(it.createdAt).toLocaleDateString()}`;
    row.querySelector('.open').addEventListener('click', () => loadFromLibrary(it.id));
    row.querySelector('.x').addEventListener('click', () => trackMenu(it));
    area.appendChild(row);
  }
}
async function trackMenu(it) {
  const name = await ask({ title: 'Rename or remove', text: 'Change the name, or clear it and press Delete to remove the saved copy. Your original file elsewhere is not touched.', input: it.name, ok: 'Save' });
  if (name === null) return;
  try {
    if (!name.trim()) {
      if (await ask({ title: `Delete “${it.name}”?`, text: 'This removes the copy saved in Resonance and its settings.', ok: 'Delete', danger: true })) { await deleteTrack(it.id); toast('Deleted'); }
    } else if (name.trim() !== it.name) {
      await mutateTrack(it.id, r => ({ ...r, name: name.trim() }));
      if (activeId === it.id) { activeRecord.name = name.trim(); showMeta(); }
      await refreshLibrary(); toast('Renamed');
    }
  } catch (e) { toast(e.message, true); }
}
async function loadFromLibrary(id) {
  try { const rec = await getTrack(id); await loadTrack(rec, await rec.blob.arrayBuffer()); if (isPhone()) setView('deck'); }
  catch (e) { toast('Could not load: ' + e.message, true); }
}
$('searchLibrary').addEventListener('input', renderLibrary);
$('clearLibraryBtn').addEventListener('click', async () => {
  if (!storageReady) return;
  if (!await ask({ title: 'Clear the whole library?', text: 'Every track saved in Resonance on this device will be removed. Your original files elsewhere stay untouched.', ok: 'Clear library', danger: true })) return;
  try {
    const db = await openDb();
    await new Promise((res, rej) => { const tx = db.transaction(STORE, 'readwrite'); tx.objectStore(STORE).clear(); tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
    activeId = null; $('savedBadge').hidden = true; await refreshLibrary(); toast('Library cleared');
  } catch (e) { toast(e.message, true); }
});

function fingerprint(buf) { const a = new Uint8Array(buf); let h = 2166136261 >>> 0; for (let i = 0; i < a.length; i++) h = Math.imul(h ^ a[i], 16777619) >>> 0; return `${a.byteLength}-${h.toString(16).padStart(8, '0')}`; }

async function importFiles(list) {
  const files = Array.from(list || []).filter(f => f.size);
  if (!files.length) return;
  let first = null;
  for (const f of files) {
    try {
      const bytes = await f.arrayBuffer();
      const rec = { name: f.name || 'Untitled recording', size: f.size, mime: f.type || 'audio/unknown', signature: fingerprint(bytes), blob: new Blob([bytes], { type: f.type || 'application/octet-stream' }), settings: defaultConfig(), createdAt: Date.now() };
      let saved = { ...rec, id: null };
      if (storageReady) { try { saved = await addTrack(rec); } catch (e) { toast('Could not save to library: ' + e.message, true); } }
      if (!first) first = { saved, bytes };
    } catch (e) { toast(`Could not read ${f.name}: ${e.message}`, true); }
  }
  if (storageReady) await refreshLibrary().catch(() => {});
  if (first) { await loadTrack(first.saved, first.bytes); if (isPhone()) setView('deck'); }
  if (files.length > 1) toast(`${files.length} recordings added`);
}
$('importBtn').addEventListener('click', () => $('fileInput').click());
$('ctaAdd').addEventListener('click', () => $('fileInput').click());
$('ctaRec').addEventListener('click', () => $('recordBtn').click());
$('fileInput').addEventListener('change', e => { importFiles(e.target.files); e.target.value = ''; });
{
  const dz = $('dropZone');
  dz.addEventListener('click', () => $('fileInput').click());
  ['dragenter', 'dragover'].forEach(t => dz.addEventListener(t, e => { e.preventDefault(); dz.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(t => dz.addEventListener(t, e => { e.preventDefault(); dz.classList.remove('over'); }));
  dz.addEventListener('drop', e => importFiles(e.dataTransfer.files));
  addEventListener('dragover', e => e.preventDefault());
  addEventListener('drop', e => { if (!dz.contains(e.target)) { e.preventDefault(); importFiles(e.dataTransfer.files); } });
}

/* Recover tracks from the original "audio-cleaner-eq" studio, if it lived on this same site */
function legacyConfig(s) {
  const c = defaultConfig(); if (!s) return c;
  c.hp = s.hpHz ?? c.hp; c.lp = s.lpHz ?? c.lp; c.hum = s.humMode ?? 'off'; c.humQ = s.humQ ?? c.humQ;
  c.eq = [(s.bassDb || 0) * .7, s.bassDb || 0, s.instrDb || 0, (s.voiceDb || 0) * .4, s.voiceDb || 0, (s.trebleDb || 0) * .65, s.trebleDb || 0];
  c.compressor = !s.bypassComp; c.threshold = s.compThreshold ?? c.threshold; c.ratio = s.compRatio ?? c.ratio;
  c.attack = s.compAttack ?? c.attack; c.release = s.compRelease ?? c.release; c.gain = s.outGainDb ?? c.gain;
  return normalizeConfig(c);
}
$('legacyBtn').addEventListener('click', async () => {
  try {
    if (indexedDB.databases) { const all = await indexedDB.databases(); if (!all.some(x => x.name === 'audio-cleaner-eq')) { toast('No older library found in this browser.'); return; } }
    const old = await new Promise((res, rej) => { const q = indexedDB.open('audio-cleaner-eq'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    if (!old.objectStoreNames.contains('tracks')) { old.close(); toast('No older tracks found.'); return; }
    const recs = await new Promise((res, rej) => { const q = old.transaction('tracks').objectStore('tracks').getAll(); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    old.close();
    let n = 0;
    for (const r of recs) { if (!(r.blob instanceof Blob)) continue; const b = await r.blob.arrayBuffer(); await addTrack({ name: r.name || 'Recovered track', size: r.size || b.byteLength, mime: r.type || 'audio/unknown', signature: fingerprint(b), blob: r.blob, settings: legacyConfig(r.settings), createdAt: r.createdAt || Date.now() }); n++; }
    await refreshLibrary(); toast(`${n} older recording${n === 1 ? '' : 's'} recovered`);
  } catch (e) { toast('Recovery failed: ' + e.message, true); }
});

/* ================================================================
   Recording (microphone)
   ================================================================ */
const rec = { stream: null, mr: null, chunks: [], t0: 0, timer: null, an: null, ctx: null, cancelled: false };
function canRecord() { return !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder); }
$('recordBtn').addEventListener('click', () => {
  if (!canRecord()) { toast('Recording is not available in this view. Open the installed app or the standalone page.', true); return; }
  $('recTime').textContent = '0:00'; $('recMeter').style.width = '0';
  $('recGo').textContent = 'Start recording'; $('recGo').classList.add('primary');
  $('recordSheet').hidden = false;
});
async function startRec() {
  try {
    rec.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  } catch (e) { toast('Microphone access was refused or is unavailable here.', true); $('recordSheet').hidden = true; return; }
  const types = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus'];
  const mime = types.find(t => MediaRecorder.isTypeSupported?.(t)) || '';
  rec.mr = new MediaRecorder(rec.stream, mime ? { mimeType: mime, audioBitsPerSecond: 192000 } : undefined);
  rec.chunks = []; rec.cancelled = false;
  rec.mr.ondataavailable = e => { if (e.data.size) rec.chunks.push(e.data); };
  rec.mr.onstop = async () => {
    rec.stream.getTracks().forEach(t => t.stop()); clearInterval(rec.timer);
    try { rec.ctx?.close(); } catch {}
    $('recordSheet').hidden = true;
    if (rec.cancelled || !rec.chunks.length) return;
    const type = rec.mr.mimeType || mime || 'audio/webm';
    const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
    const d = new Date(), stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}.${String(d.getMinutes()).padStart(2, '0')}`;
    await importFiles([new File(rec.chunks, `Recording ${stamp}.${ext}`, { type })]);
  };
  rec.mr.start(500); rec.t0 = Date.now();
  try {
    const C = window.AudioContext || window.webkitAudioContext; rec.ctx = new C();
    rec.an = rec.ctx.createAnalyser(); rec.an.fftSize = 1024; rec.ctx.createMediaStreamSource(rec.stream).connect(rec.an);
  } catch { rec.an = null; }
  const buf = new Float32Array(1024);
  rec.timer = setInterval(() => {
    $('recTime').textContent = fmtTime((Date.now() - rec.t0) / 1000);
    if (rec.an) { rec.an.getFloatTimeDomainData(buf); let pk = 0; for (const v of buf) pk = Math.max(pk, Math.abs(v)); $('recMeter').style.width = `${clamp((20 * Math.log10(pk + 1e-6) + 60) / 60, 0, 1) * 100}%`; }
  }, 100);
  $('recGo').textContent = 'Stop and open';
}
$('recGo').addEventListener('click', () => { if (rec.mr?.state === 'recording') rec.mr.stop(); else startRec(); });
$('recCancel').addEventListener('click', () => { if (rec.mr?.state === 'recording') { rec.cancelled = true; rec.mr.stop(); } else $('recordSheet').hidden = true; });

/* ================================================================
   Recipes and one-tap Auto restore
   ================================================================ */
function renderRecipes() {
  const grid = $('recipeGrid'); grid.innerHTML = '';
  const auto = document.createElement('button');
  auto.className = 'recipe auto'; auto.dataset.preset = 'Auto restore';
  auto.innerHTML = '<b>Auto restore</b><span>Listens to the track and picks settings</span>';
  auto.addEventListener('click', autoRestore);
  grid.appendChild(auto);
  for (const [name, r] of Object.entries(RECIPES)) {
    const b = document.createElement('button'); b.className = 'recipe'; b.dataset.preset = name;
    b.innerHTML = '<b></b><span></span>'; b.querySelector('b').textContent = name; b.querySelector('span').textContent = r.d;
    b.addEventListener('click', () => changeConfig(r.s, { undo: true, preset: name }));
    grid.appendChild(b);
  }
  highlightRecipe();
}
function highlightRecipe() { document.querySelectorAll('[data-preset]').forEach(b => b.classList.toggle('on', b.dataset.preset === presetName)); }

/* Small in-place radix-2 FFT, used only by Auto restore */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) {
    const a = -2 * Math.PI / len, wr = Math.cos(a), wi = Math.sin(a);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k], xr = re[i + k + len / 2], xi = im[i + k + len / 2];
        const vr = xr * cr - xi * ci, vi = xr * ci + xi * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi; re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}
function avgSpectrum(chs, N, maxFrames) {
  const len = chs[0].length, frames = Math.min(maxFrames, Math.max(1, Math.floor(len / N)));
  const spec = new Float64Array(N / 2), win = new Float32Array(N).map((_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / (N - 1)));
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let f = 0; f < frames; f++) {
    const start = Math.max(0, Math.floor((len - N) * (frames === 1 ? 0 : f / (frames - 1))));
    for (let i = 0; i < N; i++) {
      const L = chs[0][start + i] || 0, R = chs[1] ? chs[1][start + i] || 0 : L;
      re[i] = (L + R) / 2 * win[i]; im[i] = 0;
    }
    fft(re, im);
    for (let k = 0; k < N / 2; k++) spec[k] += re[k] * re[k] + im[k] * im[k];
  }
  return spec;
}
function analyse(buf) {
  const sr = buf.sampleRate, chs = [];
  for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) chs.push(buf.getChannelData(c));
  // Level and stereo statistics
  let sumSq = 0, peak = 0, sideSq = 0, n = 0;
  const hop = Math.max(1, Math.floor(chs[0].length / 400000));
  for (let i = 0; i < chs[0].length; i += hop) {
    const L = chs[0][i], R = chs[1] ? chs[1][i] : L, m = (L + R) / 2;
    sumSq += m * m; sideSq += ((L - R) / 2) ** 2; peak = Math.max(peak, Math.abs(L), Math.abs(R)); n++;
  }
  // Broad tonal balance (8192-point) and fine hum detection (32768-point, ~1.4 Hz bins)
  const N = 8192, spec = avgSpectrum(chs, N, 120);
  const HN = 32768, hspec = avgSpectrum(chs, HN, 40);
  const mk = (sp, size) => {
    const binHz = sr / size, bin = f => Math.max(1, Math.min(size / 2 - 1, Math.round(f / binHz)));
    return { bin, band: (lo, hi) => { let s = 0, c = 0; for (let k = bin(lo); k <= bin(hi); k++) { s += sp[k]; c++; } return 10 * Math.log10(s / Math.max(1, c) + 1e-20); } };
  };
  const B = mk(spec, N), H = mk(hspec, HN);
  const tone = f => {
    const k = H.bin(f); let pk = 0; for (let j = k - 1; j <= k + 1; j++) pk = Math.max(pk, hspec[j]);
    return 10 * Math.log10(pk + 1e-20) - (H.band(f - 9, f - 5) + H.band(f + 5, f + 9)) / 2;
  };
  const humScore = f => Math.max((tone(f) + tone(2 * f) + tone(3 * f)) / 3, tone(f) - 4);
  return {
    rms: Math.sqrt(sumSq / Math.max(1, n)), peak, sideRatio: sideSq / Math.max(1e-12, sumSq),
    hum50: humScore(50), hum60: humScore(60),
    sub: B.band(20, 45), low: B.band(80, 250), mid: B.band(800, 2500), body: B.band(250, 2500), sib: B.band(5000, 9000),
    top: B.band(12000, Math.min(16000, sr / 2 - 100)), air: B.band(9000, 12000),
    bands: EQ_DEF.map(b => B.band(b.freq / Math.SQRT2, b.freq * Math.SQRT2))
  };
}
async function autoRestore() {
  if (!audioBuffer) { toast('Load a track first.', true); return; }
  toast('Listening to the track…'); await sleep(30);
  const a = analyse(audioBuffer);
  const c = defaultConfig();
  // Hum: strong narrow peaks at mains frequency and harmonics
  if (Math.max(a.hum50, a.hum60) > 9) c.hum = a.hum50 > a.hum60 ? '50' : '60';
  // Rumble: lots of energy under 45 Hz compared to the bass
  const rumble = a.sub - a.low;
  c.hp = rumble > -6 ? 100 : rumble > -14 ? 70 : 40;
  // Hiss: top octave sits on a flat floor close to the air band → roll off
  if (a.top - a.mid < -38) c.lp = 12000; else if (a.top - a.mid < -30) c.lp = 15000;
  // Harshness
  const harsh = a.sib - a.body;
  c.deess = harsh > -8 ? 3 : harsh > -14 ? 1.5 : 0;
  // Tonal balance toward a gently sloping target (per-octave energy roughly flat, ~-1.5 dB/oct)
  const ref = a.bands[3];
  c.eq = a.bands.map((v, i) => {
    const target = ref - 1.5 * Math.log2(EQ_DEF[i].freq / 1000);
    return Math.round(clamp((target - v) * .4, -4, 4) * 2) / 2;
  });
  c.eq[3] = 0;
  // Level: quiet or peaky material gets gentle compression and make-up gain
  const rmsDb = 20 * Math.log10(a.rms + 1e-9), crest = 20 * Math.log10((a.peak + 1e-9) / (a.rms + 1e-9));
  if (crest > 16 || rmsDb < -26) { c.compressor = true; c.threshold = Math.round(clamp(rmsDb + 6, -40, -12)); c.ratio = 2.5; }
  c.gain = Math.round(clamp(-18 - rmsDb, -6, 6) * 2) / 2;
  if (a.sideRatio < .002 && audioBuffer.numberOfChannels > 1) c.width = 0; // near-mono already: fold to clean mono
  changeConfig(c, { undo: true, preset: 'Auto restore' });
  const notes = [c.hum !== 'off' ? `${c.hum} Hz hum` : null, c.hp > 50 ? 'rumble' : null, c.lp < 20000 ? 'hiss' : null, c.deess ? 'harshness' : null].filter(Boolean);
  toast(notes.length ? `Auto restore: fixed ${notes.join(', ')} and balanced the tone.` : 'Auto restore: balanced tone and level. Listen with Original/Restored.');
}

/* ================================================================
   User presets (saved on this device)
   ================================================================ */
const PRESET_KEY = 'resonance.userPresets.v1';
function loadUserPresets() { try { return JSON.parse(localStorage.getItem(PRESET_KEY) || '[]').filter(p => p && p.name && p.settings); } catch { return []; } }
function saveUserPresets(list) { try { localStorage.setItem(PRESET_KEY, JSON.stringify(list)); return true; } catch { toast('Presets cannot be saved in this browser view.', true); return false; } }
function renderUserPresets() {
  const list = loadUserPresets(), area = $('userPresets'); area.innerHTML = '';
  if (!list.length) { const e = document.createElement('div'); e.className = 'empty'; e.textContent = 'No saved presets yet.'; area.appendChild(e); return; }
  list.forEach((p, i) => {
    const row = document.createElement('div'); row.className = 'track';
    row.innerHTML = `<button class="open"><span class="disc"></span><span style="min-width:0"><div class="nm"></div><div class="mt"></div></span></button><button class="x" aria-label="Delete preset">✕</button>`;
    row.querySelector('.disc').textContent = p.name.slice(0, 1).toUpperCase();
    row.querySelector('.nm').textContent = p.name;
    row.querySelector('.mt').textContent = new Date(p.savedAt).toLocaleDateString();
    row.querySelector('.open').addEventListener('click', () => { changeConfig(p.settings, { undo: true, preset: p.name }); toast(`Applied “${p.name}”`); });
    row.querySelector('.x').addEventListener('click', async () => { if (await ask({ title: `Delete preset “${p.name}”?`, ok: 'Delete', danger: true })) { const l = loadUserPresets(); l.splice(i, 1); saveUserPresets(l); renderUserPresets(); } });
    area.appendChild(row);
  });
}
$('savePresetBtn').addEventListener('click', async () => {
  const name = await ask({ title: 'Name this preset', input: activeRecord ? `${activeRecord.name.replace(/\.[^.]+$/, '')} sound` : 'My sound', ok: 'Save' });
  if (!name?.trim()) return;
  const l = loadUserPresets().filter(p => p.name !== name.trim());
  l.unshift({ name: name.trim(), settings: structuredClone(config), savedAt: Date.now() });
  if (saveUserPresets(l)) { renderUserPresets(); toast('Preset saved'); }
});
$('exportSettingsBtn').addEventListener('click', () => {
  const payload = { application: 'Resonance Studio', schema: 2, name: activeRecord?.name || 'Custom preset', savedAt: new Date().toISOString(), settings: config };
  saveFile(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), `${safeName(activeRecord?.name || 'resonance')}_settings.json`);
});
$('importSettingsBtn').addEventListener('click', () => $('settingsInput').click());
$('settingsInput').addEventListener('change', async e => {
  const f = e.target.files?.[0]; if (!f) return;
  try { const d = JSON.parse(await f.text()); if (!d?.settings) throw new Error('No settings inside.'); changeConfig(normalizeConfig(d.settings), { undo: true }); toast('Settings loaded'); }
  catch (err) { toast('That is not a Resonance settings file: ' + err.message, true); }
  finally { e.target.value = ''; }
});
$('resetBtn').addEventListener('click', () => changeConfig(defaultConfig(), { undo: true, preset: 'Original' }));

/* ================================================================
   Export
   ================================================================ */
const FORMATS = [
  { id: 'mp3-192', label: 'MP3 · 192k', sub: 'Small, plays everywhere', kind: 'mp3', kbps: 192 },
  { id: 'mp3-320', label: 'MP3 · 320k', sub: 'Best MP3 quality', kind: 'mp3', kbps: 320 },
  { id: 'wav-16', label: 'WAV · 16-bit', sub: 'CD quality, lossless', kind: 'wav', bits: 16 },
  { id: 'wav-24', label: 'WAV · 24-bit', sub: 'Studio master', kind: 'wav', bits: 24 },
  { id: 'wav-32', label: 'WAV · 32-bit float', sub: 'For further editing', kind: 'wav', bits: 32 }
];
let exportFmt = (() => { try { return localStorage.getItem('resonance.exportFmt') || 'mp3-192'; } catch { return 'mp3-192'; } })();
let lastExport = null;
function renderFormats() {
  const g = $('formatGrid'); g.innerHTML = '';
  for (const f of FORMATS) {
    const b = document.createElement('button'); b.className = 'fmt' + (f.id === exportFmt ? ' on' : ''); b.dataset.fmt = f.id;
    b.innerHTML = '<b></b><span></span>'; b.querySelector('b').textContent = f.label; b.querySelector('span').textContent = f.sub;
    b.addEventListener('click', () => { exportFmt = f.id; try { localStorage.setItem('resonance.exportFmt', f.id); } catch {} renderFormats(); lastExport = null; $('shareGo').hidden = true; });
    g.appendChild(b);
  }
}
function safeName(s) { return String(s || 'recording').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim().slice(0, 100) || 'recording'; }
function openExport() {
  if (!audioBuffer) { toast('Load a track first.', true); return; }
  renderFormats();
  $('exportName').value = `${safeName(activeRecord?.name)} (restored)`;
  $('exportRange').value = validRegion() ? $('exportRange').value : 'full';
  $('exportStatus').textContent = ''; $('exportBarWrap').hidden = true; $('shareGo').hidden = true; lastExport = null;
  $('exportSheet').hidden = false;
}
function closeExport() { $('exportSheet').hidden = true; }
$('exportBtn').addEventListener('click', openExport);
$('exportCancel').addEventListener('click', closeExport);
$('exportSheet').addEventListener('click', e => { if (e.target === $('exportSheet')) closeExport(); });

function progress(p, text) { $('exportBarWrap').hidden = false; $('exportBar').style.width = `${Math.round(p * 100)}%`; if (text) $('exportStatus').textContent = text; }

async function renderProcessed({ sampleRate, region, mono }) {
  const from = region ? markA : 0, to = region ? markB : audioBuffer.duration, dur = to - from;
  if (dur <= .01) throw new Error('Select a longer region.');
  const sr = sampleRate || audioBuffer.sampleRate;
  const ch = mono ? 1 : Math.min(2, audioBuffer.numberOfChannels);
  const off = new OfflineAudioContext(ch, Math.max(1, Math.ceil(dur * sr)), sr);
  const g = buildGraph(off, off.destination, structuredClone(config), false);
  const src = off.createBufferSource(); src.buffer = audioBuffer; src.connect(g.input); src.start(0, from, dur);
  return off.startRendering();
}
function normalizeBuf(buf, db = -1) {
  let pk = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) { const v = Math.abs(d[i]); if (v > pk) pk = v; } }
  if (pk < 1e-9) return; const k = dbToGain(db) / pk;
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] *= k; }
}
function fadeBuf(buf, secs = 1) {
  const n = Math.min(Math.floor(buf.sampleRate * secs), Math.floor(buf.length / 3));
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < n; i++) { const g = Math.sin(i / n * Math.PI / 2) ** 2; d[i] *= g; d[d.length - 1 - i] *= g; } }
}
function softLimit(buf) { // guard against inter-sample clipping without normalize
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) if (d[i] > .999 || d[i] < -.999) d[i] = Math.tanh(d[i]); }
}

function encodeWav(buf, bits) {
  if (![16, 24, 32].includes(bits)) throw new Error('Unsupported WAV bit depth');
  const ch = buf.numberOfChannels, n = buf.length, bps = bits / 8, size = n * ch * bps;
  if (size > 0xFFFFFFFF - 44) throw new Error('WAV would exceed the 4 GB limit.');
  const head = new ArrayBuffer(44), v = new DataView(head), str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + size, true); str(8, 'WAVE'); str(12, 'fmt '); v.setUint32(16, 16, true);
  v.setUint16(20, bits === 32 ? 3 : 1, true); v.setUint16(22, ch, true); v.setUint32(24, buf.sampleRate, true);
  v.setUint32(28, buf.sampleRate * ch * bps, true); v.setUint16(32, ch * bps, true); v.setUint16(34, bits, true);
  str(36, 'data'); v.setUint32(40, size, true);
  const out = new Uint8Array(size), dv = new DataView(out.buffer), data = Array.from({ length: ch }, (_, c) => buf.getChannelData(c));
  let o = 0;
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) {
    const x = clamp(data[c][i], -1, 1);
    if (bits === 16) { dv.setInt16(o, x < 0 ? Math.round(x * 32768) : Math.round(x * 32767), true); o += 2; }
    else if (bits === 24) { const s = x < 0 ? Math.round(x * 8388608) : Math.round(x * 8388607); out[o++] = s & 255; out[o++] = (s >> 8) & 255; out[o++] = (s >> 16) & 255; }
    else { dv.setFloat32(o, data[c][i], true); o += 4; }
  }
  return new Blob([head, out], { type: 'audio/wav' });
}

let lamePromise = null;
function loadLame() {
  if (window.lamejs?.Mp3Encoder) return Promise.resolve(window.lamejs);
  if (!lamePromise) lamePromise = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'vendor/lame.min.js';
    s.onload = () => window.lamejs?.Mp3Encoder ? res(window.lamejs) : rej(new Error('MP3 encoder did not load'));
    s.onerror = () => { lamePromise = null; rej(new Error('MP3 encoder file (vendor/lame.min.js) is missing')); };
    document.head.appendChild(s);
  });
  return lamePromise;
}
async function encodeMp3(buf, kbps, onProgress) {
  const lame = await loadLame();
  const ch = buf.numberOfChannels, enc = new lame.Mp3Encoder(ch, buf.sampleRate, kbps);
  const toI16 = f => { const o = new Int16Array(f.length); for (let i = 0; i < f.length; i++) { const x = clamp(f[i], -1, 1); o[i] = x < 0 ? x * 32768 : x * 32767; } return o; };
  const L = toI16(buf.getChannelData(0)), R = ch > 1 ? toI16(buf.getChannelData(1)) : null;
  const parts = [], block = 1152 * 20; let t = performance.now();
  for (let i = 0; i < L.length; i += block) {
    const out = R ? enc.encodeBuffer(L.subarray(i, i + block), R.subarray(i, i + block)) : enc.encodeBuffer(L.subarray(i, i + block));
    if (out.length) parts.push(out);
    if (performance.now() - t > 40) { onProgress?.(i / L.length); await sleep(0); t = performance.now(); }
  }
  const end = enc.flush(); if (end.length) parts.push(end);
  return new Blob(parts, { type: 'audio/mpeg' });
}

/* Minimal "stored" ZIP, used only where a host will not save .wav directly */
const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
async function zipOne(name, blob) {
  const data = new Uint8Array(await blob.arrayBuffer());
  let crc = 0xFFFFFFFF; for (let i = 0; i < data.length; i++) crc = CRC_T[(crc ^ data[i]) & 255] ^ (crc >>> 8); crc = (crc ^ 0xFFFFFFFF) >>> 0;
  const fn = new TextEncoder().encode(name), lh = new DataView(new ArrayBuffer(30)), cd = new DataView(new ArrayBuffer(46)), ed = new DataView(new ArrayBuffer(22));
  lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, fn.length, true);
  cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, 0x0800, true); cd.setUint32(16, crc, true); cd.setUint32(20, data.length, true); cd.setUint32(24, data.length, true); cd.setUint16(28, fn.length, true);
  const off = 30 + fn.length + data.length;
  ed.setUint32(0, 0x06054b50, true); ed.setUint16(8, 1, true); ed.setUint16(10, 1, true); ed.setUint32(12, 46 + fn.length, true); ed.setUint32(16, off, true);
  return new Blob([lh, fn, data, cd, fn, ed], { type: 'application/zip' });
}

async function saveFile(blob, name) {
  if (host.downloads) {
    let data = blob, filename = name;
    if (/\.wav$/i.test(name)) { data = await zipOne(name, blob); filename = name.replace(/\.wav$/i, '.wav.zip'); }
    try { await host.downloads.save({ filename, data }); toast(filename.endsWith('.zip') ? 'Saved (WAV inside a zip)' : 'Saved ' + filename); return true; }
    catch (e) { if (e?.code === 'declined') toast('Save cancelled'); else toast('Could not save here: ' + (e?.message || e?.code || e), true); return false; }
  }
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  toast('Saved ' + name);
  return true;
}
function canShareFile(file) { try { return !!(navigator.canShare && navigator.canShare({ files: [file] })); } catch { return false; } }

async function runExport() {
  const fmt = FORMATS.find(f => f.id === exportFmt) || FORMATS[0];
  const region = $('exportRange').value === 'region' && validRegion();
  const mono = $('monoCheck').checked;
  const go = $('exportGo'); go.disabled = true; $('exportCancel').disabled = true; $('shareGo').hidden = true;
  try {
    progress(.05, 'Rendering with your restoration settings…');
    const sr = fmt.kind === 'mp3' ? Math.min(48000, audioBuffer.sampleRate) : audioBuffer.sampleRate;
    const out = await renderProcessed({ sampleRate: sr, region, mono });
    progress(.35, 'Finishing levels…');
    if ($('fadeCheck').checked) fadeBuf(out, 1);
    if ($('normalizeCheck').checked) normalizeBuf(out, -1); else softLimit(out);
    let blob;
    if (fmt.kind === 'mp3') {
      progress(.4, 'Encoding MP3…');
      blob = await encodeMp3(out, fmt.kbps, p => progress(.4 + p * .58));
    } else { progress(.7, 'Writing WAV…'); await sleep(10); blob = encodeWav(out, fmt.bits); }
    const name = `${safeName($('exportName').value)}.${fmt.kind}`;
    lastExport = { blob, name };
    progress(1, `Ready: ${name} · ${(blob.size / 1048576).toFixed(1)} MB`);
    const file = new File([blob], name, { type: blob.type });
    if (canShareFile(file)) $('shareGo').hidden = false;
    await saveFile(blob, name);
  } catch (e) {
    $('exportStatus').textContent = 'Export failed: ' + (e?.message || e); toast('Export failed: ' + (e?.message || e), true);
  } finally { go.disabled = false; $('exportCancel').disabled = false; }
}
$('exportGo').addEventListener('click', runExport);
$('shareGo').addEventListener('click', async () => {
  if (!lastExport) return;
  try { await navigator.share({ files: [new File([lastExport.blob], lastExport.name, { type: lastExport.blob.type })], title: lastExport.name }); }
  catch (e) { if (e?.name !== 'AbortError') toast('Sharing failed: ' + e.message, true); }
});

/* ================================================================
   Install as an app
   ================================================================ */
let installEvt = null;
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; $('installBtn').hidden = false; });
addEventListener('appinstalled', () => { $('installBtn').hidden = true; toast('Resonance is installed'); });
$('installBtn').addEventListener('click', async () => {
  if (installEvt) { installEvt.prompt(); await installEvt.userChoice.catch(() => {}); installEvt = null; $('installBtn').hidden = true; return; }
  if (host.desktop?.install) {
    try { const st = await host.desktop.install.state(); if (st === 'installed') host.desktop.install.open?.(); else await host.desktop.install.request(); } catch (e) { toast('Install failed: ' + (e?.message || e), true); }
    return;
  }
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  $('instText').textContent = ios
    ? 'In Safari, tap the Share button, then “Add to Home Screen”. Resonance opens full-screen and works offline.'
    : 'In Chrome or Edge, open the browser menu and choose “Install app” or “Add to Home screen”.';
  $('installSheet').hidden = false;
});
$('instClose').addEventListener('click', () => { $('installSheet').hidden = true; });

/* ================================================================
   Phone views, tabs and keyboard
   ================================================================ */
function setView(v) {
  if (v === 'export') { openExport(); return; }
  document.body.dataset.view = v;
  document.querySelectorAll('#tabbar button').forEach(b => b.classList.toggle('on', b.dataset.view === v));
  scrollTo({ top: 0 });
  requestAnimationFrame(() => { drawEq(); drawWave(); });
}
document.querySelectorAll('#tabbar button').forEach(b => b.addEventListener('click', () => setView(b.dataset.view)));
document.querySelectorAll('#tuneTabs button').forEach(b => b.addEventListener('click', () => {
  document.querySelectorAll('#tuneTabs button').forEach(x => x.classList.toggle('on', x === b));
  document.querySelectorAll('[data-panel]').forEach(p => { p.hidden = p.dataset.panel !== b.dataset.tab; });
  if (b.dataset.tab === 'presets') renderUserPresets();
  requestAnimationFrame(drawEq);
}));
document.querySelectorAll('#humOptions button').forEach(b => b.addEventListener('click', () => changeConfig({ hum: b.dataset.hum }, { undo: true })));
$('compressorToggle').addEventListener('change', e => changeConfig({ compressor: e.target.checked }, { undo: true }));
$('flatEqBtn').addEventListener('click', () => changeConfig({ eq: [0, 0, 0, 0, 0, 0, 0] }, { undo: true }));
$('undoBtn').addEventListener('click', undo); $('redoBtn').addEventListener('click', redo);

$('playBtn').addEventListener('click', toggle); $('dockPlay').addEventListener('click', toggle);
$('backBtn').addEventListener('click', () => seek(position() - 5)); $('fwdBtn').addEventListener('click', () => seek(position() + 5));
$('dryBtn').addEventListener('click', () => setDry(true)); $('wetBtn').addEventListener('click', () => setDry(false));
$('dockAB').addEventListener('click', () => setDry(!dry));
$('dockSeek').addEventListener('input', () => { seekingDock = true; fillRange($('dockSeek')); $('dockCur').textContent = fmtTime($('dockSeek').value / 1000 * (audioBuffer?.duration || 0)); });
$('dockSeek').addEventListener('change', () => { seekingDock = false; seek($('dockSeek').value / 1000 * (audioBuffer?.duration || 0)); });
$('markABtn').addEventListener('click', () => { markA = position(); if (markB != null && markB <= markA) { markB = null; loopOn = false; } syncRegion(); toast(`A set at ${fmtTime(markA)}`); });
$('markBBtn').addEventListener('click', () => {
  const p = position(); if (markA == null) markA = 0;
  if (p <= markA + .05) { toast('B must come after A.', true); return; }
  markB = p; syncRegion(); toast(`B set at ${fmtTime(markB)}`);
});
$('loopBtn').addEventListener('click', () => { if (!validRegion()) { toast('Set A and B first.', true); return; } loopOn = !loopOn; syncRegion(); });
$('clearABBtn').addEventListener('click', () => { markA = markB = null; loopOn = false; syncRegion(); });

addEventListener('keydown', e => {
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && k === 'z' && !e.target.matches('input[type=text],input[type=search]')) { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); redo(); return; }
  if (e.key === 'Escape') { for (const id of ['exportSheet', 'installSheet', 'askSheet']) if (!$(id).hidden) { if (id === 'askSheet') $('askNo').click(); else $(id).hidden = true; } return; }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target.closest('input,select,textarea,[contenteditable=true]') || document.querySelector('.sheetbg:not([hidden])')) return;
  if (e.code === 'Space') { e.preventDefault(); toggle(); }
  else if (k === 'o' && audioBuffer) setDry(!dry);
  else if (k === 'a' && audioBuffer) $('markABtn').click();
  else if (k === 'b' && audioBuffer) $('markBBtn').click();
  else if (k === 'l' && audioBuffer) $('loopBtn').click();
  else if (k === 'e' && audioBuffer) openExport();
  else if (e.key === 'ArrowLeft' && audioBuffer) seek(position() - 5);
  else if (e.key === 'ArrowRight' && audioBuffer) seek(position() + 5);
});
addEventListener('resize', () => { drawEq(); drawWave(); });
matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', () => { readColors(); drawEq(); });
new MutationObserver(() => { readColors(); drawEq(); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

/* Files shared or opened into the installed app (Android share target / file handler) */
if ('launchQueue' in window) window.launchQueue.setConsumer(async p => { const files = await Promise.all((p.files || []).map(h => h.getFile())); importFiles(files); });

/* ================================================================
   Startup
   ================================================================ */
async function init() {
  readColors(); buildControls(); renderControls(); renderRecipes(); renderFormats(); updateUndoButtons(); enableTrack(false);
  if (isPhone()) setView('deck');
  requestAnimationFrame(frame);
  drawEq();
  try { await openDb(); storageReady = true; await refreshLibrary(); }
  catch { storageReady = false; renderLibrary(); }
  // Offline support when served from a real site
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) navigator.serviceWorker.register('sw.js').catch(() => {});
  // Claude artifact host: saving files and desktop install go through its capabilities
  if (window.claude?.use) {
    host.inArtifact = true;
    window.claude.use('downloads').then(d => { host.downloads = d; }).catch(() => {});
    window.claude.use('desktop').then(async d => {
      host.desktop = d;
      try { const st = await d?.install?.state(); if (st === 'available') { $('installBtn').hidden = false; $('installBtn').querySelector('span').textContent = 'Install desktop app'; } } catch {}
    }).catch(() => {});
  } else if (!standalone() && !installEvt && /iphone|ipad|ipod/i.test(navigator.userAgent) && /^https?:$/.test(location.protocol)) {
    $('installBtn').hidden = false;
  }
}
init();

/* Hooks for the automated browser tests (test_resonance.py) */
window.__RESONANCE_TEST__ = { encodeWav, encodeMp3, zipOne, defaultConfig, normalizeConfig, buildGraph, fingerprint, analyse, getBuffer: () => audioBuffer, config: () => config, fmtTime, renderProcessed };
}
