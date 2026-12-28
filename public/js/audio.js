/**
 * VELOCITY RUSH 4.0 synthesized audio engine (no external assets).
 *
 * WebAudio requires a user gesture to start; unlockAudio() is called on the
 * first pointerdown/keydown. Master, SFX and music buses are independently
 * adjustable via settings.
 *
 * Voice architecture:
 *  - Per-vehicle engine voice (main oscillator + sub + harmonic through a
 *    low-pass filter) driven by RPM, throttle and nitro.
 *  - Continuous road/tire noise layer that changes with speed and surface.
 *  - Continuous drift/skid band-pass noise and nitro exhaust hiss.
 *  - One-shot SFX (collisions with impact-strength variants, pickups, gear,
 *    checkpoint/lap/finish stings, UI) with a global concurrent-source cap.
 *  - Ambient synthwave loop (bass, lead, kick, hat).
 *
 * Every long-lived node is created once and torn down in stopEngine() /
 * shutdownAudio(); one-shot nodes disconnect on `ended`.
 */
import { settings } from './state.js';

let ctx = null;
let master = null;
let sfxBus = null;
let musicBus = null;

let engineStarted = false;
let engineVoice = null; // { osc, sub, harm, filter, gain, subGain, harmGain }
let engineProfile = null;
let engineVehicleId = 'apex';

let skidNoise = null;
let skidGain = null;
let skidFilter = null;
let roadNoise = null;
let roadGain = null;
let roadFilter = null;
let nitroNoise = null;
let nitroGain = null;
let nitroFilter = null;

let noiseBuffer = null;

let musicTimer = null;
let musicStep = 0;

// Custom lobby background track (falls back to synthwave loop if unavailable)
const LOBBY_TRACK_URL = '/audio/lobby-theme.mp3';
let lobbyAudio = null;
let lobbyAudioFailed = false;
let lobbyMusicWanted = false;
let lobbyFadeTimer = null;

function targetLobbyVolume() {
  if (settings.musicEnabled === false) return 0;
  const masterVol = clamp(settings.volume != null ? settings.volume : 0.6, 0, 1);
  const musicVol = clamp(settings.musicVolume != null ? settings.musicVolume : 0.35, 0, 1);
  return clamp(masterVol * musicVol, 0, 1);
}

function clearLobbyFade() {
  if (lobbyFadeTimer) {
    clearInterval(lobbyFadeTimer);
    lobbyFadeTimer = null;
  }
}

function ensureLobbyAudio() {
  if (lobbyAudio || lobbyAudioFailed || typeof Audio === 'undefined') return lobbyAudio;
  try {
    const audio = new Audio(LOBBY_TRACK_URL);
    audio.loop = true;
    audio.preload = 'auto';
    audio.volume = 0;
    audio.addEventListener('error', () => {
      lobbyAudioFailed = true;
      lobbyAudio = null;
      if (lobbyMusicWanted && settings.musicEnabled !== false) {
        startSynthMusic();
      }
    });
    lobbyAudio = audio;
    return lobbyAudio;
  } catch {
    lobbyAudioFailed = true;
    return null;
  }
}

function fadeLobbyVolume(toVol, durationMs = 450, pauseAtZero = false) {
  clearLobbyFade();
  if (!lobbyAudio) return;
  const audio = lobbyAudio;
  const fromVol = audio.volume;
  const steps = 12;
  const interval = Math.max(16, Math.round(durationMs / steps));
  let step = 0;
  lobbyFadeTimer = setInterval(() => {
    step += 1;
    const t = step / steps;
    audio.volume = clamp(fromVol + (toVol - fromVol) * t, 0, 1);
    if (step >= steps) {
      clearLobbyFade();
      audio.volume = clamp(toVol, 0, 1);
      if (pauseAtZero && audio.volume <= 0.001) {
        try { audio.pause(); } catch { /* ignore */ }
      }
    }
  }, interval);
}

const MAX_CONCURRENT_SOURCES = 28;
const activeSources = new Set();
const pendingTimers = new Set();

const ENGINE_PROFILES = {
  apex: { base: 66, range: 195, filter: 1500, timbre: 'sawtooth', gain: 1.0, sub: 0.55, harm: 0.28 },
  phantom: { base: 58, range: 235, filter: 1900, timbre: 'sawtooth', gain: 1.05, sub: 0.5, harm: 0.22 },
  vortex: { base: 84, range: 250, filter: 2300, timbre: 'square', gain: 0.85, sub: 0.6, harm: 0.18 },
  titan: { base: 45, range: 148, filter: 1100, timbre: 'sawtooth', gain: 1.18, sub: 0.7, harm: 0.3 },
  pulse: { base: 96, range: 185, filter: 1750, timbre: 'triangle', gain: 0.95, sub: 0.45, harm: 0.35 },
  spectre: { base: 52, range: 265, filter: 2200, timbre: 'sawtooth', gain: 1.0, sub: 0.48, harm: 0.24 },
  nomad: { base: 42, range: 155, filter: 1050, timbre: 'sawtooth', gain: 1.22, sub: 0.78, harm: 0.32 },
  driftx: { base: 88, range: 260, filter: 2400, timbre: 'square', gain: 0.82, sub: 0.55, harm: 0.2 },
  aero: { base: 74, range: 225, filter: 2000, timbre: 'sawtooth', gain: 0.92, sub: 0.5, harm: 0.28 },
  nova: { base: 60, range: 280, filter: 2500, timbre: 'triangle', gain: 1.02, sub: 0.42, harm: 0.38 },
};

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

function profileFor(vehicleId) {
  return ENGINE_PROFILES[vehicleId] || ENGINE_PROFILES.apex;
}

export function getEngineProfileIds() {
  return Object.keys(ENGINE_PROFILES);
}

export function getActiveSourceCount() {
  return activeSources.size;
}

function ensureCtx() {
  if (!settings.sound && settings.musicEnabled === false) return null;
  if (typeof window === 'undefined') return null;
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try {
      ctx = new AC();
    } catch {
      ctx = null;
      return null;
    }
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
    try { ctx.resume().catch(() => {}); } catch { /* ignore */ }
  }
  return ctx;
}

export function applyVolumes() {
  if (!ctx || !master) return;
  const now = ctx.currentTime;
  const masterVol = settings.volume != null ? settings.volume : 0.6;
  master.gain.setTargetAtTime(clamp(masterVol, 0, 1), now, 0.04);
  const sfxTarget = settings.sound ? clamp(settings.sfxVolume != null ? settings.sfxVolume : 0.85, 0, 1) : 0;
  const musicTarget = settings.musicEnabled !== false ? clamp(settings.musicVolume != null ? settings.musicVolume : 0.35, 0, 1) * 0.65 : 0;
  if (sfxBus) sfxBus.gain.setTargetAtTime(sfxTarget, now, 0.04);
  if (musicBus) musicBus.gain.setTargetAtTime(musicTarget, now, 0.04);
  if (lobbyAudio && !lobbyAudio.paused && !lobbyFadeTimer) {
    lobbyAudio.volume = targetLobbyVolume();
  }
}

function getNoiseBuffer() {
  if (!ctx) return null;
  if (!noiseBuffer) {
    const seconds = 2;
    const len = Math.floor(ctx.sampleRate * seconds);
    noiseBuffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      // Slightly pink-ish noise reads warmer than pure white for tires/road.
      const white = Math.random() * 2 - 1;
      last = (last + 0.035 * white) / 1.035;
      data[i] = white * 0.65 + last * 2.2;
    }
  }
  return noiseBuffer;
}

function createLoopNoise(filterType, freq, q) {
  const src = ctx.createBufferSource();
  src.buffer = getNoiseBuffer();
  src.loop = true;
  const filter = ctx.createBiquadFilter();
  filter.type = filterType;
  filter.frequency.value = freq;
  filter.Q.value = q;
  const gain = ctx.createGain();
  gain.gain.value = 0.0001;
  src.connect(filter);
  filter.connect(gain);
  gain.connect(sfxBus);
  src.start();
  return { src, filter, gain };
}

function setupSkidVoice() {
  const skid = createLoopNoise('bandpass', 1400, 1.8);
  skidNoise = skid.src;
  skidFilter = skid.filter;
  skidGain = skid.gain;
}

function setupEngineVoices(vehicleId) {
  engineProfile = profileFor(vehicleId);
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 600;
  filter.Q.value = 2.2;
  const gain = ctx.createGain();
  gain.gain.value = 0.0001;
  filter.connect(gain);
  gain.connect(sfxBus);

  const osc = ctx.createOscillator();
  osc.type = engineProfile.timbre;
  osc.frequency.value = engineProfile.base;
  const sub = ctx.createOscillator();
  sub.type = 'triangle';
  sub.frequency.value = engineProfile.base * 0.5;
  const harm = ctx.createOscillator();
  harm.type = 'square';
  harm.frequency.value = engineProfile.base * 2;

  const subGain = ctx.createGain();
  subGain.gain.value = engineProfile.sub;
  const harmGain = ctx.createGain();
  harmGain.gain.value = engineProfile.harm * 0.35;

  osc.connect(filter);
  sub.connect(subGain); subGain.connect(filter);
  harm.connect(harmGain); harmGain.connect(filter);
  osc.start();
  sub.start();
  harm.start();
  engineVoice = { osc, sub, harm, filter, gain, subGain, harmGain };

  // Continuous road/tire layer.
  const road = createLoopNoise('lowpass', 520, 0.7);
  roadNoise = road.src; roadFilter = road.filter; roadGain = road.gain;
  // Continuous nitro exhaust hiss.
  const nitro = createLoopNoise('bandpass', 1700, 0.8);
  nitroNoise = nitro.src; nitroFilter = nitro.filter; nitroGain = nitro.gain;
}

const CONNECTED_ENGINE = ['osc', 'sub', 'harm'];

export function unlockAudio() {
  ensureCtx();
}

export function setEngineProfile(vehicleId) {
  if (!vehicleId || vehicleId === engineVehicleId) return;
  engineVehicleId = vehicleId;
  engineProfile = profileFor(vehicleId);
  if (!engineStarted || !engineVoice || !ctx) return;
  const t = ctx.currentTime;
  try {
    engineVoice.osc.type = engineProfile.timbre;
    engineVoice.subGain.gain.setTargetAtTime(engineProfile.sub, t, 0.08);
    engineVoice.harmGain.gain.setTargetAtTime(engineProfile.harm * 0.35, t, 0.08);
  } catch { /* ignore */ }
}

export function startEngine(vehicleId = null) {
  if (!settings.sound) return;
  const c = ensureCtx();
  if (!c || engineStarted) return;
  if (vehicleId) engineVehicleId = vehicleId;
  setupEngineVoices(engineVehicleId);
  engineStarted = true;
}

export function stopEngine() {
  if (!engineStarted) return;
  engineStarted = false;
  const voice = engineVoice;
  engineVoice = null;
  setSkid(0);
  setLoopGain(roadGain, 0, 0.05);
  setLoopGain(nitroGain, 0, 0.05);
  const c = ctx;
  const loops = [roadNoise, nitroNoise];
  roadNoise = nitroNoise = null;
  roadGain = roadFilter = nitroGain = nitroFilter = null;
  if (!voice || !c) return;
  try {
    voice.gain.gain.setTargetAtTime(0.0001, c.currentTime, 0.05);
    voice.osc.stop(c.currentTime + 0.12);
    voice.sub.stop(c.currentTime + 0.12);
    voice.harm.stop(c.currentTime + 0.12);
  } catch { /* already stopped */ }
  scheduleTimer(() => {
    try {
      for (const key of CONNECTED_ENGINE) {
        if (voice[key]) voice[key].disconnect();
      }
      voice.filter.disconnect();
      voice.gain.disconnect();
      voice.subGain.disconnect();
      voice.harmGain.disconnect();
    } catch { /* ignore */ }
    for (const src of loops) {
      try { if (src) { src.stop(); src.disconnect(); } } catch { /* ignore */ }
    }
  }, 160);
}

function setLoopGain(node, value, softness = 0.06) {
  if (!node || !ctx) return;
  try { node.gain.setTargetAtTime(Math.max(0.0001, value), ctx.currentTime, softness); } catch { /* ignore */ }
}

function scheduleTimer(fn, ms) {
  const id = setTimeout(() => {
    pendingTimers.delete(id);
    try { fn(); } catch { /* ignore */ }
  }, ms);
  pendingTimers.add(id);
  return id;
}

export function updateEngine(speedRatio, throttle, drift = 0, nitro = false, vehicleId = null) {
  if (!engineStarted || !ctx || !settings.sound || !engineVoice || !engineProfile) return;
  if (vehicleId && vehicleId !== engineVehicleId) setEngineProfile(vehicleId);
  const p = engineProfile;
  const r = clamp(speedRatio, 0, 1);
  const now = ctx.currentTime;
  const freq = p.base + r * p.range + (throttle ? 24 : 0) + (nitro ? 34 : 0);
  const vol = (0.028 + r * 0.07 + (throttle ? 0.022 : 0) + (nitro ? 0.014 : 0)) * p.gain;
  try {
    engineVoice.osc.frequency.setTargetAtTime(freq, now, 0.055);
    engineVoice.sub.frequency.setTargetAtTime(freq * 0.5, now, 0.055);
    engineVoice.harm.frequency.setTargetAtTime(freq * 2.01, now, 0.055);
    engineVoice.filter.frequency.setTargetAtTime(p.filter * (0.28 + r * 0.95 + (nitro ? 0.3 : 0)), now, 0.06);
    engineVoice.gain.gain.setTargetAtTime(vol, now, 0.06);
    // Nitro exhaust hiss follows the boost state.
    setLoopGain(nitroGain, nitro ? 0.045 + r * 0.025 : 0, 0.08);
    if (nitroFilter) nitroFilter.frequency.setTargetAtTime(1500 + r * 900, now, 0.08);
  } catch { /* context may be closing */ }
  setSkid(clamp(drift, 0, 1));
}

/** Continuous road/tire surface noise; `surface` is 'road' or 'shoulder'. */
export function updateRoad(speedRatio, surface = 'road', throttle = false, braking = false) {
  if (!engineStarted || !ctx || !settings.sound || !roadGain) return;
  const r = clamp(speedRatio, 0, 1);
  const shoulder = surface === 'shoulder';
  const brakeBoost = braking && r > 0.12 ? 0.032 * r : 0;
  const vol = r * (shoulder ? 0.075 : 0.026) + (shoulder ? 0.018 : 0) + (throttle ? 0.004 : 0) + brakeBoost;
  setLoopGain(roadGain, vol, 0.08);
  if (roadFilter) {
    try {
      const targetFreq = braking && r > 0.12
        ? 920 + r * 540
        : (shoulder ? 310 + r * 260 : 480 + r * 620);
      roadFilter.frequency.setTargetAtTime(targetFreq, ctx.currentTime, 0.1);
      roadFilter.type = (shoulder || (braking && r > 0.12)) ? 'bandpass' : 'lowpass';
      roadFilter.Q.value = (shoulder || (braking && r > 0.12)) ? 0.75 : 0.7;
    } catch { /* ignore */ }
  }
}

function setSkid(amount) {
  if (!skidGain || !ctx) return;
  const target = amount > 0.05 ? 0.008 + amount * 0.07 : 0;
  setLoopGain(skidGain, target, 0.05);
  try { skidFilter.frequency.setTargetAtTime(900 + amount * 1500, ctx.currentTime, 0.08); } catch { /* ignore */ }
}

function trackSource(node, extra = []) {
  activeSources.add(node);
  node.onended = () => {
    activeSources.delete(node);
    try { node.disconnect(); } catch { /* ignore */ }
    for (const n of extra) { try { n.disconnect(); } catch { /* ignore */ } }
  };
}

function beep({ freq = 440, duration = 0.12, type = 'sine', volume = 0.12, slideTo = null, bus = null }) {
  if (!bus && !settings.sound) return;
  if (bus === musicBus && settings.musicEnabled === false) return;
  const c = ensureCtx();
  if (!c) return;
  if (activeSources.size >= MAX_CONCURRENT_SOURCES) return;
  const t0 = c.currentTime;
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t0);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + duration);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, volume), t0 + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  o.connect(g); g.connect(bus || sfxBus);
  trackSource(o, [g]);
  o.start(t0);
  o.stop(t0 + duration + 0.03);
}

/** Short filtered noise burst used for impacts, nitro, tires and hats. */
function noiseBurst({ duration = 0.15, volume = 0.08, type = 'bandpass', freq = 900, freqTo = null, q = 0.9, bus = null, rate = 1 }) {
  if (!bus && !settings.sound) return;
  if (bus === musicBus && settings.musicEnabled === false) return;
  const c = ensureCtx();
  if (!c) return;
  if (activeSources.size >= MAX_CONCURRENT_SOURCES) return;
  const t0 = c.currentTime;
  const src = c.createBufferSource();
  src.buffer = getNoiseBuffer();
  src.playbackRate.value = clamp(rate, 0.5, 2);
  const filter = c.createBiquadFilter();
  filter.type = type;
  filter.Q.value = q;
  filter.frequency.setValueAtTime(freq, t0);
  if (freqTo) filter.frequency.exponentialRampToValueAtTime(Math.max(40, freqTo), t0 + duration);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, volume), t0 + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  src.connect(filter); filter.connect(g); g.connect(bus || sfxBus);
  trackSource(src, [filter, g]);
  const offset = Math.random() * 1.2;
  src.start(t0, offset, duration + 0.05);
}

export function sfxCountdown() { beep({ freq: 520, duration: 0.12, type: 'square', volume: 0.08 }); }
export function sfxGo() {
  beep({ freq: 520, duration: 0.25, type: 'square', volume: 0.1, slideTo: 980 });
  noiseBurst({ duration: 0.3, volume: 0.05, freq: 500, freqTo: 2400, q: 0.6 });
}
export function sfxCheckpoint() { beep({ freq: 880, duration: 0.09, type: 'sine', volume: 0.07, slideTo: 1320 }); }
export function sfxLap() { beep({ freq: 660, duration: 0.18, type: 'triangle', volume: 0.09, slideTo: 1100 }); }
export function sfxFinish() {
  beep({ freq: 523.25, duration: 0.12, type: 'triangle', volume: 0.08 });
  scheduleTimer(() => beep({ freq: 659.25, duration: 0.12, type: 'triangle', volume: 0.08 }), 100);
  scheduleTimer(() => beep({ freq: 783.99, duration: 0.28, type: 'triangle', volume: 0.09 }), 200);
}
export function sfxVictory() {
  beep({ freq: 523.25, duration: 0.11, type: 'triangle', volume: 0.09 });
  scheduleTimer(() => beep({ freq: 659.25, duration: 0.11, type: 'triangle', volume: 0.09 }), 90);
  scheduleTimer(() => beep({ freq: 783.99, duration: 0.12, type: 'triangle', volume: 0.095 }), 180);
  scheduleTimer(() => beep({ freq: 1046.5, duration: 0.36, type: 'sawtooth', volume: 0.085, slideTo: 1060 }), 280);
  scheduleTimer(() => beep({ freq: 523.25, duration: 0.34, type: 'sine', volume: 0.09 }), 280);
}
export function sfxLobbyJoin() {
  beep({ freq: 587.33, duration: 0.07, type: 'sine', volume: 0.05 });
  scheduleTimer(() => beep({ freq: 880, duration: 0.12, type: 'sine', volume: 0.055 }), 70);
}
export function sfxNitro() {
  beep({ freq: 180, duration: 0.35, type: 'sawtooth', volume: 0.07, slideTo: 620 });
  noiseBurst({ duration: 0.45, volume: 0.075, freq: 700, freqTo: 2600, q: 0.7 });
}
/** Empty-tank click/denial when nitro is held with no charge. */
export function sfxEmpty() {
  beep({ freq: 140, duration: 0.1, type: 'square', volume: 0.045, slideTo: 110 });
}
/**
 * Collision impact. strength 0.2..1.5 scales weight/volume; kind 'wall' or 'car'
 * changes tuning. Defaults keep the original sfxCollision() call signature.
 */
export function sfxCollision(strength = 1, kind = 'wall') {
  if (!settings.sound) return;
  const c = ensureCtx();
  if (!c) return;
  const s = clamp(Number(strength) || 1, 0.2, 1.5);
  const isCar = kind === 'car';
  const dur = 0.12 + s * 0.1;
  // Low body thud.
  beep({
    freq: (isCar ? 105 : 82) - s * 12,
    duration: dur,
    type: 'sine',
    volume: 0.07 + s * 0.09,
    slideTo: isCar ? 42 : 34,
  });
  // Impact noise scrape.
  noiseBurst({
    duration: 0.12 + s * 0.12,
    volume: 0.05 + s * 0.075,
    type: 'bandpass',
    freq: (isCar ? 1050 : 720) + s * 380,
    freqTo: isCar ? 320 : 220,
    q: 0.8,
    rate: isCar ? 1.15 : 0.9,
  });
  // Heavy impacts add a metallic clang/ring.
  if (s > 0.72) {
    beep({
      freq: 260 + s * 60,
      duration: 0.22,
      type: 'triangle',
      volume: 0.035 + s * 0.03,
      slideTo: 140,
    });
  }
  if (isCar && s > 0.45) {
    scheduleTimer(() => beep({ freq: 150, duration: 0.12, type: 'sine', volume: 0.06, slideTo: 70 }), 35);
  }
}

/** Nitro pickup chime: quick rising triad. */
export function sfxPickup() {
  beep({ freq: 740, duration: 0.09, type: 'triangle', volume: 0.075 });
  scheduleTimer(() => beep({ freq: 988, duration: 0.09, type: 'triangle', volume: 0.075 }), 60);
  scheduleTimer(() => beep({ freq: 1318, duration: 0.2, type: 'triangle', volume: 0.085, slideTo: 1760 }), 120);
  noiseBurst({ duration: 0.22, volume: 0.035, type: 'highpass', freq: 1600, q: 0.6 });
}

export function sfxGear() { beep({ freq: 320, duration: 0.06, type: 'triangle', volume: 0.045, slideTo: 220 }); }

/** UI feedback; optional kind: click | back | toggle | error. */
export function sfxUi(kind = 'click') {
  if (kind === 'back') { beep({ freq: 520, duration: 0.06, type: 'sine', volume: 0.035, slideTo: 340 }); return; }
  if (kind === 'toggle') { beep({ freq: 620, duration: 0.045, type: 'triangle', volume: 0.04, slideTo: 760 }); return; }
  if (kind === 'error') { beep({ freq: 190, duration: 0.14, type: 'square', volume: 0.05, slideTo: 130 }); return; }
  beep({ freq: 700, duration: 0.05, type: 'sine', volume: 0.04 });
}

/* ---------- Energetic electronic / synthwave racing soundtrack ---------- */
// 4-bar (64 sixteenth-note) driving progression: Am -> F -> C -> G (132 BPM -> ~114 ms/16th)
const BAR_BASS = [
  55.0,   // A1
  43.65,  // F1
  65.41,  // C2
  49.0,   // G1
];
const ARP_PATTERN = [
  [220.0, 261.63, 329.63, 440.0, 329.63, 261.63, 329.63, 440.0], // Am
  [174.61, 220.0, 261.63, 349.23, 261.63, 220.0, 261.63, 349.23], // F
  [261.63, 329.63, 392.0, 523.25, 392.0, 329.63, 392.0, 523.25], // C
  [196.0, 246.94, 293.66, 392.0, 293.66, 246.94, 293.66, 493.88], // G
];
const PAD_ROOTS = [110.0, 87.31, 130.81, 98.0];

function startSynthMusic() {
  if (settings.musicEnabled === false || musicTimer) return;
  const c = ensureCtx();
  if (!c) return;
  musicStep = 0;
  musicTimer = setInterval(() => {
    if (settings.musicEnabled === false) return;
    const step16 = musicStep % 16;
    const bar = Math.floor(musicStep / 16) % 4;
    const bassFreq = BAR_BASS[bar];

    // Driving 8th-note off-beat synthwave bass
    if (step16 % 2 === 0) {
      const oct = step16 % 4 === 2 ? 2 : 1;
      beep({ freq: bassFreq * oct, duration: 0.14, type: 'sawtooth', volume: 0.11, bus: musicBus });
    }
    // 16th-note energetic arcade arpeggio
    const arpArr = ARP_PATTERN[bar];
    beep({ freq: arpArr[step16 % arpArr.length], duration: 0.095, type: 'triangle', volume: 0.048, bus: musicBus });

    // Warm bar pad on beat 1
    if (step16 === 0) {
      beep({ freq: PAD_ROOTS[bar], duration: 0.9, type: 'sine', volume: 0.055, bus: musicBus });
    }
    // Four-on-the-floor punchy kick
    if (step16 % 4 === 0) {
      beep({ freq: 125, duration: 0.11, type: 'sine', volume: 0.17, slideTo: 42, bus: musicBus });
    }
    // Snappy snare/clap on beats 2 & 4
    if (step16 === 4 || step16 === 12) {
      noiseBurst({ duration: 0.1, volume: 0.055, type: 'bandpass', freq: 1900, q: 0.7, bus: musicBus });
    }
    // Off-beat crisp hi-hat
    if (step16 % 2 === 1) {
      noiseBurst({ duration: 0.035, volume: 0.024, type: 'highpass', freq: 6800, q: 0.5, bus: musicBus });
    }
    musicStep = (musicStep + 1) % 64;
  }, 125);
}

export function startMusic() {
  if (settings.musicEnabled === false) return;
  lobbyMusicWanted = true;
  const audio = ensureLobbyAudio();
  if (audio) {
    if (musicTimer) { clearInterval(musicTimer); musicTimer = null; }
    const vol = targetLobbyVolume();
    if (!audio.paused) {
      fadeLobbyVolume(vol, 300, false);
      return;
    }
    clearLobbyFade();
    audio.volume = 0;
    try {
      const p = audio.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          if (lobbyMusicWanted && settings.musicEnabled !== false) {
            fadeLobbyVolume(targetLobbyVolume(), 500, false);
          } else {
            try { audio.pause(); } catch { /* ignore */ }
          }
        }).catch(() => {
          // Autoplay blocked before user gesture; wait for next unlockAudio()/startMusic().
        });
      } else {
        fadeLobbyVolume(vol, 500, false);
      }
    } catch {
      // Fallback safely to synth loop if Audio playback throws.
      startSynthMusic();
    }
    return;
  }
  startSynthMusic();
}

export function stopMusic() {
  lobbyMusicWanted = false;
  if (musicTimer) { clearInterval(musicTimer); musicTimer = null; }
  if (lobbyAudio) {
    fadeLobbyVolume(0, 280, true);
  }
}

export function setMusicEnabled(enabled) {
  if (enabled) startMusic(); else stopMusic();
}

/** Tear down every timer, voice and (when possible) the AudioContext. */
export function shutdownAudio() {
  stopMusic();
  clearLobbyFade();
  if (lobbyAudio) {
    try { lobbyAudio.pause(); lobbyAudio.src = ''; } catch { /* ignore */ }
    lobbyAudio = null;
  }
  if (engineStarted) stopEngine();
  for (const id of pendingTimers) clearTimeout(id);
  pendingTimers.clear();
  for (const src of Array.from(activeSources)) {
    try { src.stop(); } catch { /* ignore */ }
    try { src.disconnect(); } catch { /* ignore */ }
  }
  activeSources.clear();
  for (const node of [skidNoise, roadNoise, nitroNoise]) {
    try { if (node) { node.stop(); node.disconnect(); } } catch { /* ignore */ }
  }
  skidNoise = skidGain = skidFilter = null;
  roadNoise = roadGain = roadFilter = null;
  nitroNoise = nitroGain = nitroFilter = null;
  noiseBuffer = null;
  engineVoice = null;
  engineStarted = false;
  if (ctx) {
    try { ctx.close(); } catch { /* ignore */ }
  }
  ctx = null; master = null; sfxBus = null; musicBus = null;
}
