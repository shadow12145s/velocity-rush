/**
 * Shared global state and helpers.
 */
export const STORAGE_KEYS = {
  profile: 'vr_profile',
  settings: 'vr_settings',
  localStats: 'vr_local_stats',
};

export const DEFAULT_PROFILE = {
  name: 'Racer',
  carColor: '#00e5ff',
  vehicleId: 'apex',
  wheelStyle: 'spoke',
  spoilerStyle: 'wing',
  decal: 'none',
  // Extended appearance (all optional so v1-v3 profiles keep working).
  finish: 'gloss',
  stripeStyle: 'none',
  underglowColor: '#00e5ff',
  rimColor: '#c8d8e8',
  windowTint: 'medium',
  headlightColor: '#dafaff',
  taillightColor: '#ff2a5c',
  // Performance upgrades: 0..MAX_UPGRADE_LEVEL per part.
  upgrades: { engine: 0, acceleration: 0, topSpeed: 0, nitro: 0, handling: 0, braking: 0 },
};

export const DEFAULT_SETTINGS = {
  quality: 'high',       // low | medium | high | ultra
  camera: '3d',          // 3d | fpv | hood | 2d
  cameraZoom: 1,         // 0.75..1.5, 1 = default framing
  cameraRotate2d: false, // rotate top-down view with the car
  adaptiveQuality: false, // opt-in only: keep user's selected preset locked
  environment: 'neon_city',
  weather: 'auto',       // auto | clear | rain | storm
  timeOfDay: null,       // null = automatic day/night cycle
  soloLaps: 3,           // 2 | 3 | 5 for solo race modes
  aiDifficulty: 'pro',   // rookie | pro | ace
  volume: 0.6,
  sfxVolume: 0.85,
  musicVolume: 0.35,
  touch: false,          // force touch controls
  sound: true,
  musicEnabled: true,
  minimap: true,
  shake: true,
};

export const DEFAULT_LOCAL_STATS = {
  races: 0,
  wins: 0,
  bestLapMs: null,
  bestDriftScore: 0,
  totalDriftScore: 0,
  topSpeedKmh: 0,
  achievements: {},
};

export function loadJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return structuredClone(fallback);
    const parsed = JSON.parse(raw);
    return { ...structuredClone(fallback), ...parsed };
  } catch {
    return structuredClone(fallback);
  }
}

export function saveJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage may be unavailable (private mode / quota); state stays in memory.
  }
}

export const profile = loadJSON(STORAGE_KEYS.profile, DEFAULT_PROFILE);
export const settings = loadJSON(STORAGE_KEYS.settings, DEFAULT_SETTINGS);
export const localStats = loadJSON(STORAGE_KEYS.localStats, DEFAULT_LOCAL_STATS);

export function saveProfile() { saveJSON(STORAGE_KEYS.profile, profile); }
export function saveSettings() { saveJSON(STORAGE_KEYS.settings, settings); }
export function saveLocalStats() { saveJSON(STORAGE_KEYS.localStats, localStats); }

export function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
export function lerp(a, b, t) { return a + (b - a) * t; }
export function damp(current, target, rate, dt) {
  return current + (target - current) * (1 - Math.exp(-rate * dt));
}

export function formatTime(ms) {
  if (ms == null || !isFinite(ms) || ms < 0) return '--:--.---';
  const total = Math.floor(ms);
  const minutes = Math.floor(total / 60000);
  const seconds = Math.floor((total % 60000) / 1000);
  const millis = total % 1000;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

export function formatTimeShort(ms) {
  if (ms == null || !isFinite(ms) || ms < 0) return '--:--';
  const total = Math.floor(ms);
  const minutes = Math.floor(total / 60000);
  const seconds = Math.floor((total % 60000) / 1000);
  const millis = Math.floor((total % 1000) / 10);
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(2, '0')}`;
}

export function isTouchDevice() {
  return (('ontouchstart' in window) || navigator.maxTouchPoints > 0);
}

export function uid() {
  return 'p_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

// Stable per-tab player id (sessionStorage) so multiple tabs are distinct racers,
// while Socket.IO reconnects within the same tab keep the same identity.
const PID_KEY = 'vr_player_id';
let cachedPlayerId = null;
export function getPlayerId() {
  if (cachedPlayerId) return cachedPlayerId;
  let id = null;
  try { id = sessionStorage.getItem(PID_KEY); } catch {}
  if (!id) {
    id = uid();
    try { sessionStorage.setItem(PID_KEY, id); } catch {}
  }
  cachedPlayerId = id;
  return id;
}
