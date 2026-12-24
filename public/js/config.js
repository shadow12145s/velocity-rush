/**
 * ESM bridge for the canonical shared configuration loaded by
 * <script src="/shared/config.js"></script> (or injected in Node tests).
 */
export const CONFIG = globalThis.VR_CONFIG || {
  MAX_PLAYERS: 4,
  TOTAL_LAPS: 3,
  CAMERA_MODES: ['3d', 'fpv', 'hood', '2d'],
  GRAPHICS_PRESETS: {},
  VEHICLES: {},
  VEHICLE_LIST: [],
  VEHICLE_CATEGORIES: ['All', 'Sports', 'Supercar', 'Hypercar', 'Muscle', 'Drift', 'Racing'],
  ENVIRONMENTS: {},
  ENVIRONMENT_LIST: [],
  MODES: {},
  MAX_UPGRADE_LEVEL: 5,
  UPGRADE_KEYS: ['engine', 'acceleration', 'topSpeed', 'nitro', 'handling', 'braking'],
  UPGRADES: {},
  GARAGE_OPTIONS: { finishes: [], stripes: [], tints: [], wheelStyles: [], spoilerStyles: [], decals: [], underglowColors: [], rimColors: [], headlightColors: [], taillightColors: [] },
  DEFAULT_APPEARANCE: { color: '#00e5ff', finish: 'gloss', stripeStyle: 'none', underglowColor: '#00e5ff', wheelStyle: 'spoke', spoilerStyle: 'wing', decal: 'none', rimColor: '#c8d8e8', windowTint: 'medium', headlightColor: '#dafaff', taillightColor: '#ff2a5c' },
  PICKUPS: [],
  PICKUP_RESPAWN_MS: 12000,
  PICKUP_RADIUS: 9.5,
  PICKUP_NITRO_GAIN: 30,
  xpForResult: () => 0,
  levelForXp: () => 1,
};

export const {
  MAX_PLAYERS, TOTAL_LAPS, DRIFT_DURATION_MS, CAMERA_MODES, GRAPHICS_PRESETS,
  VEHICLES, VEHICLE_LIST, VEHICLE_CATEGORIES, ENVIRONMENTS, ENVIRONMENT_LIST, MODES,
  MAX_UPGRADE_LEVEL, UPGRADE_KEYS, UPGRADES, GARAGE_OPTIONS, DEFAULT_APPEARANCE,
  PICKUP_RESPAWN_MS, PICKUP_RADIUS, PICKUP_NITRO_GAIN, PICKUPS,
} = CONFIG;

export function getVehicle(id) {
  return VEHICLES[id] || VEHICLES.apex || VEHICLE_LIST[0];
}

export function getEnvironment(id) {
  return ENVIRONMENTS[id] || ENVIRONMENTS.neon_city || ENVIRONMENT_LIST[0];
}

export function normalizeAppearance(raw, fallbackColor) {
  if (typeof CONFIG.normalizeAppearance === 'function') return CONFIG.normalizeAppearance(raw, fallbackColor);
  const base = { ...DEFAULT_APPEARANCE };
  if (raw && typeof raw === 'object') {
    for (const key of Object.keys(base)) {
      if (typeof raw[key] === 'string' && raw[key]) base[key] = raw[key];
    }
  }
  if (fallbackColor && !raw?.color && !raw?.carColor) base.color = fallbackColor;
  return base;
}

export function normalizeUpgrades(raw) {
  if (typeof CONFIG.normalizeUpgrades === 'function') return CONFIG.normalizeUpgrades(raw);
  const out = {};
  for (const key of UPGRADE_KEYS) {
    const n = Math.floor(Number(raw && raw[key]));
    out[key] = Number.isFinite(n) ? Math.max(0, Math.min(MAX_UPGRADE_LEVEL || 5, n)) : 0;
  }
  return out;
}

export function getUpgradedVehicle(id, upgrades) {
  if (typeof CONFIG.getUpgradedVehicle === 'function') return CONFIG.getUpgradedVehicle(id, upgrades);
  const base = getVehicle(id);
  return { ...base, nitroMax: 100, upgradeLevels: normalizeUpgrades(upgrades), upgradeTotal: 0 };
}

/** Build a full, safe appearance object from the persisted profile. */
export function getProfileAppearance(profile) {
  if (!profile) return normalizeAppearance({});
  const vehicle = getVehicle(profile.vehicleId || 'apex');
  return normalizeAppearance({
    color: profile.carColor || vehicle.defaultColor,
    finish: profile.finish,
    stripeStyle: profile.stripeStyle,
    underglowColor: profile.underglowColor,
    wheelStyle: profile.wheelStyle,
    spoilerStyle: profile.spoilerStyle,
    decal: profile.decal,
    rimColor: profile.rimColor,
    windowTint: profile.windowTint,
    headlightColor: profile.headlightColor,
    taillightColor: profile.taillightColor,
  }, vehicle.defaultColor);
}

export function getProfileUpgrades(profile) {
  return normalizeUpgrades(profile && profile.upgrades);
}

export function xpForResult(r) { return CONFIG.xpForResult(r); }
export function levelForXp(xp) { return CONFIG.levelForXp(xp); }
