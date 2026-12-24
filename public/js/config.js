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
  ENVIRONMENTS: {},
  ENVIRONMENT_LIST: [],
  MODES: {},
  xpForResult: () => 0,
  levelForXp: () => 1,
};

export const {
  MAX_PLAYERS, TOTAL_LAPS, DRIFT_DURATION_MS, CAMERA_MODES, GRAPHICS_PRESETS,
  VEHICLES, VEHICLE_LIST, ENVIRONMENTS, ENVIRONMENT_LIST, MODES,
} = CONFIG;

export function getVehicle(id) {
  return VEHICLES[id] || VEHICLES.apex || VEHICLE_LIST[0];
}

export function getEnvironment(id) {
  return ENVIRONMENTS[id] || ENVIRONMENTS.neon_city || ENVIRONMENT_LIST[0];
}

export function xpForResult(r) { return CONFIG.xpForResult(r); }
export function levelForXp(xp) { return CONFIG.levelForXp(xp); }
