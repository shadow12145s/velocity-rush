/**
 * VELOCITY RUSH 4.0 — shared client/server configuration.
 *
 * UMD wrapper so the exact same data is available to:
 *   - Node.js server via require('../shared/config')
 *   - Browser via <script src="/shared/config.js"></script> (globalThis.VR_CONFIG)
 *
 * Keeping one canonical definition prevents client/server vehicle, mode and
 * environment drift. All physics constants here are in metres/seconds.
 */
(function (root, factory) {
  const value = factory();
  if (typeof module === 'object' && module.exports) module.exports = value;
  else root.VR_CONFIG = value;
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  const CAMERA_MODES = ['3d', 'fpv', 'hood', '2d'];
  const GRAPHICS_PRESETS = {
    low:    { pixelRatioCap: 1,    shadows: false, shadowMapSize: 512,  sceneryScale: 0.35, particleScale: 0.25, fogFar: 450, antialias: false },
    medium: { pixelRatioCap: 1.5,  shadows: true,  shadowMapSize: 1024, sceneryScale: 0.65, particleScale: 0.55, fogFar: 600, antialias: true },
    high:   { pixelRatioCap: 2,    shadows: true,  shadowMapSize: 1536, sceneryScale: 1.12, particleScale: 1.12, fogFar: 760, antialias: true },
    ultra:  { pixelRatioCap: 2.25, shadows: true,  shadowMapSize: 2048, sceneryScale: 1.45, particleScale: 1.6,  fogFar: 900, antialias: true },
  };

  // The default vehicle ("apex") reproduces the tuned v1 handling so existing
  // lap/checkpoint physics and tests remain valid; other cars intentionally
  // differentiate top speed, acceleration, grip, drift and nitro behaviour.
  const VEHICLES = {
    apex: {
      id: 'apex', name: 'VR-01 APEX', subtitle: 'Balanced circuit precision',
      category: 'Sports', badge: 'ALL-ROUNDER', unlocked: true,
      topSpeed: 62, accel: 24, brakeDecel: 38, naturalDecel: 8, reverseMax: 14,
      turnRateBase: 1.9, turnRateMin: 0.75, nitroBoost: 1.55, nitroDrain: 34,
      nitroRecharge: 10, nitroAccelMult: 1.25, grip: 1, driftFactor: 1,
      mass: 1200, suspension: 0.14,
      shape: { length: 4.4, width: 2.1, cabinHeight: 0.6, nose: 0.35, rideHeight: 0.55 },
      stats: { speed: 78, acceleration: 72, handling: 84, nitro: 70 },
      defaultColor: '#ff3b5c',
    },
    phantom: {
      id: 'phantom', name: 'VR-02 PHANTOM', subtitle: 'Straight-line velocity weapon',
      category: 'Supercar', badge: 'TOP SPEED', unlocked: true,
      topSpeed: 68, accel: 21, brakeDecel: 35, naturalDecel: 7, reverseMax: 13,
      turnRateBase: 1.65, turnRateMin: 0.65, nitroBoost: 1.62, nitroDrain: 38,
      nitroRecharge: 8, nitroAccelMult: 1.3, grip: 0.92, driftFactor: 0.85,
      mass: 1150, suspension: 0.1,
      shape: { length: 4.7, width: 2.0, cabinHeight: 0.5, nose: 0.55, rideHeight: 0.5 },
      stats: { speed: 96, acceleration: 66, handling: 68, nitro: 84 },
      defaultColor: '#2b8cff',
    },
    vortex: {
      id: 'vortex', name: 'VR-03 VORTEX', subtitle: 'Drift-tuned apex hunter',
      category: 'Drift', badge: 'DRIFT KING', unlocked: true,
      topSpeed: 58, accel: 26, brakeDecel: 40, naturalDecel: 9, reverseMax: 15,
      turnRateBase: 2.1, turnRateMin: 0.88, nitroBoost: 1.48, nitroDrain: 30,
      nitroRecharge: 13, nitroAccelMult: 1.22, grip: 0.84, driftFactor: 1.45,
      mass: 1080, suspension: 0.17,
      shape: { length: 4.2, width: 2.15, cabinHeight: 0.58, nose: 0.28, rideHeight: 0.54 },
      stats: { speed: 70, acceleration: 88, handling: 96, nitro: 64 },
      defaultColor: '#00f5d4',
    },
    titan: {
      id: 'titan', name: 'VR-04 TITAN', subtitle: 'Heavy armor, unshakable line',
      category: 'Muscle', badge: 'HEAVYWEIGHT', unlocked: true,
      topSpeed: 64, accel: 22, brakeDecel: 34, naturalDecel: 6.5, reverseMax: 12,
      turnRateBase: 1.55, turnRateMin: 0.62, nitroBoost: 1.5, nitroDrain: 32,
      nitroRecharge: 11, nitroAccelMult: 1.28, grip: 1.25, driftFactor: 0.72,
      mass: 1580, suspension: 0.08,
      shape: { length: 4.8, width: 2.35, cabinHeight: 0.7, nose: 0.42, rideHeight: 0.6 },
      stats: { speed: 84, acceleration: 62, handling: 60, nitro: 76 },
      defaultColor: '#ffb02e',
    },
    pulse: {
      id: 'pulse', name: 'VR-05 PULSE', subtitle: 'Rapid-charge nitro prototype',
      category: 'Racing', badge: 'NITRO LAB', unlocked: true,
      topSpeed: 60, accel: 27, brakeDecel: 39, naturalDecel: 8.5, reverseMax: 14,
      turnRateBase: 1.95, turnRateMin: 0.8, nitroBoost: 1.68, nitroDrain: 40,
      nitroRecharge: 15, nitroAccelMult: 1.32, grip: 1.02, driftFactor: 1.12,
      mass: 1120, suspension: 0.12,
      shape: { length: 4.3, width: 2.05, cabinHeight: 0.54, nose: 0.5, rideHeight: 0.52 },
      stats: { speed: 74, acceleration: 94, handling: 80, nitro: 98 },
      defaultColor: '#a86bff',
    },
    spectre: {
      id: 'spectre', name: 'VR-06 SPECTRE', subtitle: 'Hypercar built to erase horizons',
      category: 'Hypercar', badge: 'HYPER', unlocked: true,
      topSpeed: 74, accel: 28, brakeDecel: 41, naturalDecel: 7.5, reverseMax: 14,
      turnRateBase: 1.72, turnRateMin: 0.7, nitroBoost: 1.72, nitroDrain: 42,
      nitroRecharge: 10, nitroAccelMult: 1.36, grip: 1.08, driftFactor: 0.9,
      mass: 1180, suspension: 0.09,
      shape: { length: 4.9, width: 2.18, cabinHeight: 0.44, nose: 0.7, rideHeight: 0.46 },
      stats: { speed: 100, acceleration: 96, handling: 76, nitro: 90 },
      defaultColor: '#e8f8ff',
    },
    nomad: {
      id: 'nomad', name: 'VR-07 NOMAD', subtitle: 'Torque-heavy street muscle',
      category: 'Muscle', badge: 'TORQUE', unlocked: true,
      topSpeed: 66, accel: 23.5, brakeDecel: 32, naturalDecel: 6, reverseMax: 12,
      turnRateBase: 1.6, turnRateMin: 0.64, nitroBoost: 1.52, nitroDrain: 30,
      nitroRecharge: 12, nitroAccelMult: 1.24, grip: 1.15, driftFactor: 0.78,
      mass: 1660, suspension: 0.1,
      shape: { length: 4.9, width: 2.3, cabinHeight: 0.72, nose: 0.36, rideHeight: 0.62 },
      stats: { speed: 86, acceleration: 68, handling: 62, nitro: 72 },
      defaultColor: '#ff7b2e',
    },
    driftx: {
      id: 'driftx', name: 'VR-08 DRIFT-X', subtitle: 'Angle machine for neon corners',
      category: 'Drift', badge: 'SLIDE', unlocked: true,
      topSpeed: 57, accel: 27.5, brakeDecel: 40, naturalDecel: 9, reverseMax: 15,
      turnRateBase: 2.25, turnRateMin: 0.92, nitroBoost: 1.46, nitroDrain: 28,
      nitroRecharge: 14, nitroAccelMult: 1.2, grip: 0.78, driftFactor: 1.65,
      mass: 1020, suspension: 0.18,
      shape: { length: 4.15, width: 2.12, cabinHeight: 0.56, nose: 0.24, rideHeight: 0.54 },
      stats: { speed: 68, acceleration: 90, handling: 100, nitro: 66 },
      defaultColor: '#3dff8b',
    },
    aero: {
      id: 'aero', name: 'VR-09 AERO', subtitle: 'Downforce-focused track weapon',
      category: 'Racing', badge: 'GRIP', unlocked: true,
      topSpeed: 70, accel: 25.5, brakeDecel: 44, naturalDecel: 7, reverseMax: 13,
      turnRateBase: 2.02, turnRateMin: 0.86, nitroBoost: 1.58, nitroDrain: 34,
      nitroRecharge: 11, nitroAccelMult: 1.28, grip: 1.32, driftFactor: 0.8,
      mass: 1080, suspension: 0.08,
      shape: { length: 4.6, width: 2.24, cabinHeight: 0.42, nose: 0.58, rideHeight: 0.44 },
      stats: { speed: 90, acceleration: 82, handling: 98, nitro: 74 },
      defaultColor: '#4d7cff',
    },
    nova: {
      id: 'nova', name: 'VR-10 NOVA', subtitle: 'Experimental plasma hyperdrive',
      category: 'Hypercar', badge: 'PLASMA', unlocked: true,
      topSpeed: 76, accel: 29, brakeDecel: 40, naturalDecel: 7, reverseMax: 13,
      turnRateBase: 1.78, turnRateMin: 0.72, nitroBoost: 1.76, nitroDrain: 44,
      nitroRecharge: 16, nitroAccelMult: 1.4, grip: 0.96, driftFactor: 1.0,
      mass: 1130, suspension: 0.1,
      shape: { length: 4.85, width: 2.14, cabinHeight: 0.48, nose: 0.66, rideHeight: 0.48 },
      stats: { speed: 99, acceleration: 98, handling: 78, nitro: 100 },
      defaultColor: '#00f5d4',
    },
  };

  const VEHICLE_LIST = Object.values(VEHICLES);
  const VEHICLE_CATEGORIES = ['All', 'Sports', 'Supercar', 'Hypercar', 'Muscle', 'Drift', 'Racing'];

  /* ---------- Garage tuning (real physics upgrades) ---------- */
  const MAX_UPGRADE_LEVEL = 5;
  const UPGRADE_KEYS = ['engine', 'acceleration', 'topSpeed', 'nitro', 'handling', 'braking'];
  const UPGRADES = {
    engine: { id: 'engine', label: 'ENGINE', desc: 'Internals & exhaust flow: power and top-end pull.', maxLevel: MAX_UPGRADE_LEVEL },
    acceleration: { id: 'acceleration', label: 'ACCELERATION', desc: 'Launch mapping and boost spool: faster 0-100.', maxLevel: MAX_UPGRADE_LEVEL },
    topSpeed: { id: 'topSpeed', label: 'TOP SPEED', desc: 'Gear ratio & aero: higher terminal velocity.', maxLevel: MAX_UPGRADE_LEVEL },
    nitro: { id: 'nitro', label: 'NITRO CAPACITY', desc: 'Larger tank and faster recharge for longer boosts.', maxLevel: MAX_UPGRADE_LEVEL },
    handling: { id: 'handling', label: 'HANDLING', desc: 'Suspension geometry & grip: sharper turn-in.', maxLevel: MAX_UPGRADE_LEVEL },
    braking: { id: 'braking', label: 'BRAKING', desc: 'Larger discs & pads: shorter stopping distance.', maxLevel: MAX_UPGRADE_LEVEL },
  };

  const GARAGE_OPTIONS = {
    finishes: [
      { id: 'gloss', label: 'GLOSS' },
      { id: 'metallic', label: 'METALLIC' },
      { id: 'matte', label: 'MATTE' },
      { id: 'chrome', label: 'CHROME' },
    ],
    stripes: [
      { id: 'none', label: 'NONE' },
      { id: 'dual', label: 'DUAL' },
      { id: 'center', label: 'CENTER' },
      { id: 'side', label: 'SIDE' },
    ],
    tints: [
      { id: 'light', label: 'LIGHT' },
      { id: 'medium', label: 'MEDIUM' },
      { id: 'dark', label: 'DARK' },
      { id: 'limo', label: 'LIMO' },
    ],
    wheelStyles: [
      { id: 'spoke', label: 'SPOKE' },
      { id: 'turbine', label: 'TURBINE' },
      { id: 'disc', label: 'DISC' },
    ],
    spoilerStyles: [
      { id: 'none', label: 'NONE' },
      { id: 'lip', label: 'LIP' },
      { id: 'wing', label: 'WING' },
    ],
    decals: [
      { id: 'none', label: 'NONE' },
      { id: 'number', label: 'RACE NO.' },
      { id: 'chevron', label: 'CHEVRON' },
      { id: 'flame', label: 'PLASMA' },
    ],
    underglowColors: ['#00e5ff', '#ff2bd6', '#3dff8b', '#ffb02e', '#a86bff', '#ff3b5c', '#ffffff', '#ffd23b'],
    rimColors: ['#c8d8e8', '#ffd23b', '#00e5ff', '#ff2bd6', '#7dffb0', '#20242e'],
    headlightColors: ['#dafaff', '#ffffff', '#00e5ff', '#ffd23b', '#a86bff'],
    taillightColors: ['#ff2a5c', '#ff2bd6', '#ff7b2e', '#00e5ff'],
  };

  const DEFAULT_APPEARANCE = {
    color: '#00e5ff',
    finish: 'gloss',
    stripeStyle: 'none',
    underglowColor: '#00e5ff',
    wheelStyle: 'spoke',
    spoilerStyle: 'wing',
    decal: 'none',
    rimColor: '#c8d8e8',
    windowTint: 'medium',
    headlightColor: '#dafaff',
    taillightColor: '#ff2a5c',
  };

  function isHexColor(value) {
    return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
  }

  function normalizeChoice(value, options, fallback) {
    return options.some((o) => o.id === value) ? value : fallback;
  }

  function normalizeAppearance(raw = {}, fallbackColor = '#00e5ff') {
    const src = raw && typeof raw === 'object' ? raw : {};
    const color = isHexColor(src.color) ? src.color.toLowerCase()
      : (isHexColor(src.carColor) ? src.carColor.toLowerCase() : (isHexColor(fallbackColor) ? fallbackColor.toLowerCase() : DEFAULT_APPEARANCE.color));
    const underglowColor = isHexColor(src.underglowColor) ? src.underglowColor.toLowerCase()
      : (isHexColor(src.accentColor) ? src.accentColor.toLowerCase() : color);
    const rimColor = isHexColor(src.rimColor) ? src.rimColor.toLowerCase() : DEFAULT_APPEARANCE.rimColor;
    const headlightColor = isHexColor(src.headlightColor) ? src.headlightColor.toLowerCase() : DEFAULT_APPEARANCE.headlightColor;
    const taillightColor = isHexColor(src.taillightColor) ? src.taillightColor.toLowerCase() : DEFAULT_APPEARANCE.taillightColor;
    return {
      color,
      finish: normalizeChoice(src.finish, GARAGE_OPTIONS.finishes, DEFAULT_APPEARANCE.finish),
      stripeStyle: normalizeChoice(src.stripeStyle, GARAGE_OPTIONS.stripes, DEFAULT_APPEARANCE.stripeStyle),
      underglowColor,
      wheelStyle: normalizeChoice(src.wheelStyle, GARAGE_OPTIONS.wheelStyles, DEFAULT_APPEARANCE.wheelStyle),
      spoilerStyle: normalizeChoice(src.spoilerStyle, GARAGE_OPTIONS.spoilerStyles, DEFAULT_APPEARANCE.spoilerStyle),
      decal: normalizeChoice(src.decal, GARAGE_OPTIONS.decals, DEFAULT_APPEARANCE.decal),
      rimColor,
      windowTint: normalizeChoice(src.windowTint, GARAGE_OPTIONS.tints, DEFAULT_APPEARANCE.windowTint),
      headlightColor,
      taillightColor,
    };
  }

  function normalizeUpgrades(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const out = {};
    for (const key of UPGRADE_KEYS) {
      const n = Math.floor(Number(src[key]));
      out[key] = Number.isFinite(n) ? Math.max(0, Math.min(MAX_UPGRADE_LEVEL, n)) : 0;
    }
    return out;
  }

  function getUpgradedVehicle(id, upgrades = null) {
    const base = VEHICLES[id] || VEHICLES.apex || VEHICLE_LIST[0];
    const u = normalizeUpgrades(upgrades);
    const lv = (key) => u[key] || 0;
    const total = UPGRADE_KEYS.reduce((sum, key) => sum + lv(key), 0);
    const baseNitroDrain = base.nitroDrain;
    const upgraded = {
      ...base,
      shape: base.shape ? { ...base.shape } : base.shape,
      stats: base.stats ? { ...base.stats } : base.stats,
      topSpeed: base.topSpeed + lv('topSpeed') * 1.15 + lv('engine') * 0.55,
      accel: base.accel + lv('engine') * 0.9 + lv('acceleration') * 1.45,
      brakeDecel: base.brakeDecel + lv('braking') * 2.1,
      naturalDecel: base.naturalDecel + lv('braking') * 0.28,
      turnRateBase: base.turnRateBase * (1 + lv('handling') * 0.028),
      grip: base.grip * (1 + lv('handling') * 0.022),
      driftFactor: base.driftFactor * (1 + lv('handling') * 0.008),
      nitroBoost: base.nitroBoost + lv('engine') * 0.012,
      nitroAccelMult: base.nitroAccelMult + lv('acceleration') * 0.018,
      nitroDrain: Math.max(baseNitroDrain * 0.62, baseNitroDrain - lv('nitro') * 1.6),
      nitroRecharge: base.nitroRecharge + lv('nitro') * 1.45,
      nitroMax: 100 + lv('nitro') * 15,
      upgradeLevels: u,
      upgradeTotal: total,
    };
    return upgraded;
  }

  /* ---------- Nitro pickup pads (shared solo + authoritative multiplayer) ---------- */
  const PICKUP_RESPAWN_MS = 12000;
  const PICKUP_RADIUS = 9.5;
  const PICKUP_NITRO_GAIN = 30;
  const PICKUPS = [
    { id: 0, fraction: 0.16, side: -6.5 },
    { id: 1, fraction: 0.40, side: 6.5 },
    { id: 2, fraction: 0.66, side: -6.5 },
    { id: 3, fraction: 0.90, side: 6.5 },
  ].map((p) => ({ ...p, radius: PICKUP_RADIUS, nitroGain: PICKUP_NITRO_GAIN, respawnMs: PICKUP_RESPAWN_MS }));

  const ENVIRONMENTS = {
    neon_city: {
      id: 'neon_city', name: 'NEON CYBER CITY', tagline: 'Midnight megacity, rain-slick asphalt',
      scenery: 'city', weather: 'rain', dayNight: true, wetness: 0.85,
      palette: {
        skyTop: 0x040814, skyHorizon: 0x102040, fog: 0x0a1428,
        ground: 0x070c18, road: 0x111827, shoulder: 0x0c1322,
        neonPrimary: 0x00e5ff, neonSecondary: 0xff2bd6,
        barrierA: 0x00c8f0, barrierB: 0x16223a,
        sun: 0x7fd4ff, hemiSky: 0x244b8a, hemiGround: 0x090e1c,
      },
      roadRoughness: 0.26, roadMetalness: 0.42, fogNear: 90, fogFarScale: 1,
    },
    tech_highway: {
      id: 'tech_highway', name: 'FUTURISTIC HIGHWAY', tagline: 'Elevated skyway at electric dusk',
      scenery: 'highway', weather: 'clear', dayNight: true, wetness: 0.2,
      palette: {
        skyTop: 0x071433, skyHorizon: 0x1c4678, fog: 0x122a4c,
        ground: 0x0a1526, road: 0x182233, shoulder: 0x111a29,
        neonPrimary: 0x28c8ff, neonSecondary: 0x5cffc8,
        barrierA: 0x2bb8ff, barrierB: 0x1e2c44,
        sun: 0xa8d8ff, hemiSky: 0x3b6fb0, hemiGround: 0x0c1526,
      },
      roadRoughness: 0.5, roadMetalness: 0.28, fogNear: 120, fogFarScale: 1.05,
    },
    digital_circuit: {
      id: 'digital_circuit', name: 'DIGITAL NIGHT CIRCUIT', tagline: 'Pure light on a wired grid',
      scenery: 'circuit', weather: 'clear', dayNight: false, wetness: 0.1,
      palette: {
        skyTop: 0x02040c, skyHorizon: 0x07122e, fog: 0x050b1e,
        ground: 0x030712, road: 0x0c1224, shoulder: 0x080d1c,
        neonPrimary: 0x00f5ff, neonSecondary: 0x4d7cff,
        barrierA: 0x00e5ff, barrierB: 0x101a38,
        sun: 0x88b8ff, hemiSky: 0x1c3a80, hemiGround: 0x040814,
      },
      roadRoughness: 0.42, roadMetalness: 0.35, fogNear: 110, fogFarScale: 1,
    },
    mountain_tech: {
      id: 'mountain_tech', name: 'MOUNTAIN TECH ROAD', tagline: 'Alpine ridgeline, shifting light',
      scenery: 'mountain', weather: 'clear', dayNight: true, wetness: 0.05,
      palette: {
        skyTop: 0x0b1c3d, skyHorizon: 0x3b5c85, fog: 0x223a5a,
        ground: 0x142438, road: 0x1d2633, shoulder: 0x151e2b,
        neonPrimary: 0x4ce0ff, neonSecondary: 0x9dffb0,
        barrierA: 0x38c6f0, barrierB: 0x24344a,
        sun: 0xd8ecff, hemiSky: 0x5a89c0, hemiGround: 0x162033,
      },
      roadRoughness: 0.72, roadMetalness: 0.12, fogNear: 140, fogFarScale: 1.15,
    },
    industrial_cyber: {
      id: 'industrial_cyber', name: 'INDUSTRIAL CYBER TRACK', tagline: 'Steel gantries and plasma haze',
      scenery: 'industrial', weather: 'storm', dayNight: true, wetness: 0.65,
      palette: {
        skyTop: 0x0a0d18, skyHorizon: 0x262336, fog: 0x191a2a,
        ground: 0x0e1119, road: 0x1a1e28, shoulder: 0x121620,
        neonPrimary: 0x00d9ff, neonSecondary: 0xff9d2e,
        barrierA: 0xffa92e, barrierB: 0x1c2434,
        sun: 0xffcf9e, hemiSky: 0x4b4a70, hemiGround: 0x0d1019,
      },
      roadRoughness: 0.34, roadMetalness: 0.34, fogNear: 80, fogFarScale: 0.9,
    },
  };

  const ENVIRONMENT_LIST = Object.values(ENVIRONMENTS);

  const MODES = {
    single:       { id: 'single',       label: 'SINGLE PLAYER',       laps: 3,  online: false, record: true },
    multiplayer:  { id: 'multiplayer',  label: 'ONLINE MULTIPLAYER',  laps: 3,  online: true,  record: true },
    private:      { id: 'private',      label: 'PRIVATE ROOM',        laps: 3,  online: true,  record: true },
    time_trial:   { id: 'time_trial',   label: 'TIME TRIAL',          laps: 3,  online: false, record: true },
    drift:        { id: 'drift',        label: 'DRIFT CHALLENGE',     laps: 3,  online: false, record: true },
    practice:     { id: 'practice',     label: 'PRACTICE MODE',       laps: 99, online: false, record: false },
    ai_race:      { id: 'ai_race',      label: 'AI RACING',           laps: 3,  online: false, record: true },
  };

  const MAX_PLAYERS = 4;
  const TOTAL_LAPS = 3;
  const DRIFT_DURATION_MS = 90 * 1000; // Drift Challenge time limit
  const XP_BY_POSITION = [0, 250, 160, 100, 60];
  const LEVEL_DIVISOR = 120;

  function xpForResult({ position = 4, finished = false, lapsCompleted = 0, driftScore = 0, mode = 'single' }) {
    if (!finished && mode !== 'drift') return 20 + Math.min(80, lapsCompleted * 15);
    const base = XP_BY_POSITION[Math.max(1, Math.min(4, position))] || 40;
    const driftBonus = Math.min(150, Math.round((driftScore || 0) / 100));
    const modeBonus = mode === 'time_trial' ? 40 : (mode === 'ai_race' ? 30 : 0);
    return base + driftBonus + modeBonus;
  }

  function levelForXp(xp) {
    return Math.max(1, Math.floor(Math.sqrt(Math.max(0, xp || 0) / LEVEL_DIVISOR)) + 1);
  }

  return {
    version: '6.0.0',
    MAX_PLAYERS,
    TOTAL_LAPS,
    DRIFT_DURATION_MS,
    CAMERA_MODES,
    GRAPHICS_PRESETS,
    VEHICLES,
    VEHICLE_LIST,
    VEHICLE_CATEGORIES,
    MAX_UPGRADE_LEVEL,
    UPGRADE_KEYS,
    UPGRADES,
    GARAGE_OPTIONS,
    DEFAULT_APPEARANCE,
    normalizeAppearance,
    normalizeUpgrades,
    getUpgradedVehicle,
    PICKUP_RESPAWN_MS,
    PICKUP_RADIUS,
    PICKUP_NITRO_GAIN,
    PICKUPS,
    ENVIRONMENTS,
    ENVIRONMENT_LIST,
    MODES,
    XP_BY_POSITION,
    LEVEL_DIVISOR,
    xpForResult,
    levelForXp,
  };
});
