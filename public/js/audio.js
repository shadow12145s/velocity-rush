/**
 * VELOCITY RUSH 3.0 synthesized audio engine (no external assets).
 *
 * WebAudio requires a user gesture to start; unlockAudio() is called on the
 * first pointerdown/keydown. Volume, SFX and music are independently adjustable
 * via settings. Includes engine RPM voice, gear shift, tire screech/drift,
 * nitro, collision, checkpoint/lap/finish stings, UI clicks and ambient music.
 */
import { settings } from './state.js';

let ctx = null;
let master = null;
let sfxBus = null;
let musicBus = null;
let engineOsc = null;
let engineSubOsc = null;
let engineGain = null;
let engineFilter = null;
let engineStarted = false;
let skidNoise = null;
let skidGain = null;
let skidFilter = null;
let musicTimer = null;
let musicStep = 0;

function ensureCtx() {
  if (!settings.sound) return null;
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    sfxBus = ctx.createGain();
    musicBus = ctx.createGain();
    sfxBus.connect(master);
    musicBus.connect(master);
    master.connect(ctx.destination);
    applyVolumes();
    setupSkidVoice();
  }
  if (ctx.state === 'suspended') {
    ctx.resume().catch(() => {});
  }
  return ctx;
}

export function applyVolumes() {
  if (!ctx || !master) return;
  const masterVol = settings.volume != null ? settings.volume : 0.6;
  master.gain.setTargetAtTime(Math.max(0, Math.min(1, masterVol)), ctx.currentTime, 0.04);
  if (sfxBus) sfxBus.gain.setTargetAtTime(settings.sfxVolume != null ? settings.sfxVolume : 0.85, ctx.currentTime, 0.04);
  if (musicBus) musicBus.gain.setTargetAtTime((settings.musicVolume != null ? settings.musicVolume : 0.35) * 0.6, ctx.currentTime, 0.04);
}

function makeNoiseBuffer(seconds = 1) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  return buf;
}

function setupSkidVoice() {
  const src = ctx.createBufferSource();
  src.buffer = makeNoiseBuffer(2);
  src.loop = true;
  skidFilter = ctx.createBiquadFilter();
  skidFilter.type = 'bandpass';
  skidFilter.frequency.value = 1400;
  skidFilter.Q.value = 1.8;
  skidGain = ctx.createGain();
  skidGain.gain.value = 0.0001;
  src.connect(skidFilter);
  skidFilter.connect(skidGain);
  skidGain.connect(sfxBus);
  src.start();
  skidNoise = src;
}

export function unlockAudio() {
  ensureCtx();
}

export function startEngine() {
  if (!settings.sound) return;
  const c = ensureCtx();
  if (!c || engineStarted) return;
  engineOsc = c.createOscillator();
  engineOsc.type = 'sawtooth';
  engineSubOsc = c.createOscillator();
  engineSubOsc.type = 'triangle';
  engineFilter = c.createBiquadFilter();
  engineFilter.type = 'lowpass';
  engineFilter.frequency.value = 280;
  engineFilter.Q.value = 2;
  engineGain = c.createGain();
  engineGain.gain.value = 0.0001;
  engineOsc.connect(engineFilter);
  engineSubOsc.connect(engineFilter);
  engineFilter.connect(engineGain);
  engineGain.connect(sfxBus);
  engineOsc.start();
  engineSubOsc.start();
  engineStarted = true;
}

export function stopEngine() {
  if (!engineStarted) return;
  engineStarted = false;
  const osc = engineOsc;
  const sub = engineSubOsc;
  const gain = engineGain;
  const c = ctx;
  engineOsc = null;
  engineSubOsc = null;
  engineGain = null;
  engineFilter = null;
  setSkid(0);
  if (!osc) return;
  try {
    if (gain && c) gain.gain.setTargetAtTime(0.0001, c.currentTime, 0.05);
    setTimeout(() => {
      try { osc.stop(); } catch { /* already stopped */ }
      try { osc.disconnect(); } catch { /* already disconnected */ }
      try { if (sub) { sub.stop(); sub.disconnect(); } } catch { /* ignore */ }
    }, 120);
  } catch {
    try { osc.stop(); } catch { /* ignore */ }
  }
}

export function updateEngine(speedRatio, throttle, drift = 0, nitro = false) {
  if (!engineStarted || !ctx || !settings.sound) return;
  const r = Math.max(0, Math.min(1, speedRatio));
  const freq = 68 + r * 190 + (throttle ? 25 : 0) + (nitro ? 35 : 0);
  const vol = 0.025 + r * 0.075 + (throttle ? 0.02 : 0);
  engineOsc.frequency.setTargetAtTime(freq, ctx.currentTime, 0.06);
  if (engineSubOsc) engineSubOsc.frequency.setTargetAtTime(freq * 0.5, ctx.currentTime, 0.06);
  engineFilter.frequency.setTargetAtTime(300 + r * 1500 + (nitro ? 500 : 0), ctx.currentTime, 0.06);
  engineGain.gain.setTargetAtTime(vol, ctx.currentTime, 0.06);
  setSkid(Math.max(0, Math.min(1, drift)));
}

function setSkid(amount) {
  if (!skidGain || !ctx) return;
  const target = amount > 0.05 ? 0.006 + amount * 0.06 : 0.0001;
  skidGain.gain.setTargetAtTime(target, ctx.currentTime, 0.05);
  skidFilter.frequency.setTargetAtTime(900 + amount * 1400, ctx.currentTime, 0.08);
}

function beep({ freq = 440, duration = 0.12, type = 'sine', volume = 0.12, slideTo = null, bus = null }) {
  if (!settings.sound) return;
  const c = ensureCtx();
  if (!c) return;
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  o.frequency.value = freq;
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, c.currentTime + duration);
  g.gain.value = 0.0001;
  g.gain.exponentialRampToValueAtTime(volume, c.currentTime + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + duration);
  o.connect(g); g.connect(bus || sfxBus);
  o.start();
  o.stop(c.currentTime + duration + 0.02);
}

export function sfxCountdown() { beep({ freq: 520, duration: 0.12, type: 'square', volume: 0.08 }); }
export function sfxGo() { beep({ freq: 520, duration: 0.25, type: 'square', volume: 0.1, slideTo: 980 }); }
export function sfxCheckpoint() { beep({ freq: 880, duration: 0.09, type: 'sine', volume: 0.07, slideTo: 1320 }); }
export function sfxLap() { beep({ freq: 660, duration: 0.18, type: 'triangle', volume: 0.09, slideTo: 1100 }); }
export function sfxFinish() {
  beep({ freq: 523, duration: 0.12, type: 'triangle', volume: 0.08 });
  setTimeout(() => beep({ freq: 784, duration: 0.12, type: 'triangle', volume: 0.08 }), 100);
  setTimeout(() => beep({ freq: 1046, duration: 0.28, type: 'triangle', volume: 0.09 }), 200);
}
export function sfxNitro() { beep({ freq: 180, duration: 0.35, type: 'sawtooth', volume: 0.07, slideTo: 620 }); }
export function sfxCollision() { beep({ freq: 120, duration: 0.14, type: 'square', volume: 0.08, slideTo: 55 }); }
export function sfxGear() { beep({ freq: 320, duration: 0.06, type: 'triangle', volume: 0.045, slideTo: 220 }); }
export function sfxUi() { beep({ freq: 700, duration: 0.05, type: 'sine', volume: 0.04 }); }

/* ---------- Ambient synthwave music ---------- */
const BASS = [55, 55, 65.41, 73.42, 55, 55, 82.41, 73.42];
const LEAD = [220, 261.63, 329.63, 392, 329.63, 261.63, 293.66, 220];

export function startMusic() {
  if (!settings.sound || musicTimer) return;
  const c = ensureCtx();
  if (!c) return;
  musicStep = 0;
  musicTimer = setInterval(() => {
    if (!settings.sound) return;
    const step = musicStep % 8;
    beep({ freq: BASS[step], duration: 0.22, type: 'sawtooth', volume: 0.12, bus: musicBus });
    if (step % 2 === 0) {
      beep({ freq: LEAD[step], duration: 0.16, type: 'triangle', volume: 0.055, bus: musicBus });
    }
    if (step === 0 || step === 4) {
      // soft kick
      beep({ freq: 110, duration: 0.11, type: 'sine', volume: 0.16, slideTo: 45, bus: musicBus });
    }
    musicStep++;
  }, 260);
}

export function stopMusic() {
  if (musicTimer) { clearInterval(musicTimer); musicTimer = null; }
}

export function setMusicEnabled(enabled) {
  if (enabled) startMusic(); else stopMusic();
}
