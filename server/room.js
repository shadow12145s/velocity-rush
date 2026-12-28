const { TRACK, getTrackProgress, getPointAtProgress } = require('./track');

const CAR_COLORS = ['#ff3b5c', '#2b8cff', '#00f5d4', '#ffb02e', '#a86bff', '#00e5ff', '#ff2bd6', '#7dffb0'];
const {
  VEHICLES, ENVIRONMENTS, MAX_UPGRADE_LEVEL,
  normalizeAppearance, normalizeUpgrades,
  PICKUPS, PICKUP_RADIUS, PICKUP_RESPAWN_MS, PICKUP_NITRO_GAIN,
} = require('../shared/config');
const MAX_PLAYERS = 4; // VELOCITY RUSH 4.0: 4-player real-time multiplayer cap
const TOTAL_LAPS = 3;
// Highest believable ground speed is ~96 m/s (nitro). Allow generous network slack.
const MAX_PLAUSIBLE_SPEED = 100;
const ROAD_HALF = TRACK.roadWidth / 2;
// Cars are clamped to the barriers by the client; anything beyond this is off-track cheating.
const MAX_LATERAL = ROAD_HALF + 3.5;

function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 5; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

class Room {
  constructor({ code, name, mode, isPrivate, hostId, maxPlayers = MAX_PLAYERS, totalLaps = TOTAL_LAPS, environment = 'neon_city' }) {
    this.code = code || makeCode();
    this.name = name || `Room ${this.code}`;
    this.mode = mode || 'multiplayer'; // multiplayer (all online rooms use server validation)
    this.isPrivate = !!isPrivate;
    this.environment = ENVIRONMENTS[environment] ? environment : 'neon_city';
    this.hostId = hostId;
    this.maxPlayers = Math.max(2, Math.min(MAX_PLAYERS, maxPlayers));
    this.totalLaps = Math.max(1, Math.min(10, totalLaps));
    this.state = 'lobby'; // lobby | countdown | racing | finished
    this.players = new Map(); // stable playerId -> player
    this.countdownTimer = null;
    this.countdownValue = 0;
    this.createdAt = Date.now();
    this.raceStartAt = null;
    // Authoritative nitro pickup pads (see shared/config.js PICKUPS).
    this.pickups = new Map();
    this.resetPickups();
  }

  pickupPosition(def) {
    const pt = getPointAtProgress((def.fraction || 0) * TRACK.totalLength);
    const hx = Math.sin(pt.heading);
    const hz = Math.cos(pt.heading);
    return { x: pt.x - hz * (def.side || 0), z: pt.z + hx * (def.side || 0) };
  }

  resetPickups(now = Date.now()) {
    this.pickups.clear();
    for (const def of PICKUPS) {
      const pos = this.pickupPosition(def);
      this.pickups.set(def.id, { id: def.id, x: pos.x, z: pos.z, availableAt: 0, lastCollector: null });
    }
  }

  pickupSnapshot(now = Date.now()) {
    return Array.from(this.pickups.values()).map((pk) => ({
      id: pk.id,
      x: pk.x,
      z: pk.z,
      availableAt: pk.availableAt,
      respawnInMs: Math.max(0, (pk.availableAt || 0) - now),
      nitroGain: PICKUP_NITRO_GAIN,
    }));
  }

  /**
   * Single-collector pickup claim. Trusted player position is used for range
   * (plus a small lag allowance for the 15 Hz update rate). The first valid
   * claim sets availableAt in the future, so every other claim is rejected
   * until the respawn window has elapsed.
   */
  collectPickup(playerId, pickupId, now = Date.now()) {
    const p = this.players.get(playerId);
    if (!p || !p.connected) return { ok: false, error: 'Not in this race.' };
    if (this.state !== 'racing' || !this.raceStartAt) return { ok: false, error: 'Race is not active.' };
    if (p.finished) return { ok: false, error: 'Race already finished.' };
    const id = Number(pickupId);
    const pk = this.pickups.get(id);
    if (!pk) return { ok: false, error: 'Unknown pickup.' };
    if (now < (pk.availableAt || 0)) {
      return { ok: false, error: 'Pickup already collected.', availableInMs: Math.max(0, (pk.availableAt || 0) - now) };
    }
    // Trusted server position may trail the client by up to one 15 Hz update.
    const lagAllowance = Math.min(14, Math.max(0, (now - (p.lastUpdate || now)) / 1000) * MAX_PLAUSIBLE_SPEED + 6);
    const dist = Math.hypot(p.x - pk.x, p.z - pk.z);
    if (dist > PICKUP_RADIUS + lagAllowance) return { ok: false, error: 'Too far from pickup.' };
    pk.availableAt = now + PICKUP_RESPAWN_MS;
    pk.lastCollector = playerId;
    return {
      ok: true,
      id: pk.id,
      playerId,
      x: pk.x,
      z: pk.z,
      until: pk.availableAt,
      respawnInMs: PICKUP_RESPAWN_MS,
      nitroGain: PICKUP_NITRO_GAIN,
    };
  }

  toLobbyInfo() {
    return {
      code: this.code,
      name: this.name,
      mode: this.mode,
      isPrivate: this.isPrivate,
      environment: this.environment,
      hostId: this.hostId,
      maxPlayers: this.maxPlayers,
      totalLaps: this.totalLaps,
      state: this.state,
      elapsedMs: this.state === 'racing' && this.raceStartAt ? Math.max(0, Date.now() - this.raceStartAt) : 0,
      playerCount: this.players.size,
      players: Array.from(this.players.values()).map((p) => this.publicPlayer(p)),
      pickups: this.pickupSnapshot(),
    };
  }

  publicPlayer(p) {
    return {
      id: p.id,
      name: p.name,
      carColor: p.carColor,
      carId: p.carId,
      appearance: p.appearance ? { ...p.appearance } : normalizeAppearance({ color: p.carColor }, p.carColor),
      upgrades: p.upgrades ? { ...p.upgrades } : normalizeUpgrades(null),
      ready: p.ready,
      isHost: p.id === this.hostId,
      connected: p.connected,
      progress: p.progress,
      lap: p.lap,
      nextCheckpoint: p.nextCheckpoint,
      checkpointsHit: p.checkpointsHit,
      totalLaps: this.totalLaps,
      finished: p.finished,
      finishTimeMs: p.finishTimeMs,
      bestLapMs: p.bestLapMs,
      lastLapMs: p.lastLapMs,
      lapStartMs: p.lapStartMs,
      mass: p.mass || VEHICLES[p.carId]?.mass || 1200,
      position: p.position,
      // transform for rendering opponents
      x: p.x,
      y: p.y,
      z: p.z,
      heading: p.heading,
      speed: p.speed,
      nitroActive: p.nitroActive,
      driftScore: p.driftScore || 0,
    };
  }

  addPlayer(playerId, name, preferredColor, socketId = null, carId = 'apex', appearanceRaw = null, upgradesRaw = null) {
    if (this.players.has(playerId)) return this.players.get(playerId);
    if (this.players.size >= this.maxPlayers) return null;
    const chosenVehicle = VEHICLES[carId] ? carId : 'apex';
    const usedColors = new Set(Array.from(this.players.values()).map((p) => p.carColor));
    let carColor = (typeof preferredColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(preferredColor)) ? preferredColor : null;
    if (!carColor || usedColors.has(carColor)) {
      carColor = CAR_COLORS.find((c) => !usedColors.has(c)) || CAR_COLORS[this.players.size % CAR_COLORS.length];
    }
    // Sanitize every appearance field; server-selected unique body color wins.
    const appearanceSrc = appearanceRaw && typeof appearanceRaw === 'object' ? appearanceRaw : {};
    const appearance = normalizeAppearance({ ...appearanceSrc, color: carColor }, carColor);
    const upgrades = normalizeUpgrades(upgradesRaw);
    const spawnIndex = this.players.size;
    const start = this.getSpawnPoint(spawnIndex);
    const player = {
      id: playerId,
      name: (name || 'Racer').toString().slice(0, 16).trim() || 'Racer',
      carColor,
      carId: chosenVehicle,
      appearance,
      upgrades,
      ready: false,
      connected: true,
      socketId,
      // race state
      x: start.x,
      y: 0,
      z: start.z,
      heading: start.heading,
      speed: 0,
      nitroActive: false,
      // Track progress must start at the grid position (behind the start line) or
      // the very first update would falsely "cross" checkpoint 1.
      progress: getTrackProgress(start.x, start.z).progress, // meters along track
      lap: 0,
      nextCheckpoint: 1, // 1..3 then 0 means finish line
      checkpointsHit: 0,
      finished: false,
      finishTimeMs: null,
      bestLapMs: null,
      lastLapMs: null,
      lapStartMs: null,
      position: 0,
      driftScore: 0,
      lastUpdate: Date.now(),
    };
    this.players.set(playerId, player);
    if (!this.hostId) this.hostId = playerId;
    return player;
  }

  getSpawnPoint(index) {
    // place cars behind start line, staggered in 2 columns
    const startPt = TRACK.points[0];
    // back up along reverse heading
    const back = 10 + Math.floor(index / 2) * 10;
    const side = (index % 2 === 0 ? -1 : 1) * 4;
    // heading is direction of travel; perpendicular
    const hx = Math.sin(startPt.heading);
    const hz = Math.cos(startPt.heading);
    const px = -hz; // perpendicular
    const pz = hx;
    return {
      x: startPt.x - hx * back + px * side,
      z: startPt.z - hz * back + pz * side,
      heading: startPt.heading,
    };
  }

  removePlayer(playerId) {
    const p = this.players.get(playerId);
    this.players.delete(playerId);
    if (this.hostId === playerId) {
      // Hand the lobby to a connected driver first; only fall back to an
      // offline racer (e.g. a finished-race ghost) when nobody is connected.
      const next = Array.from(this.players.values()).find((x) => x.connected)
        || this.players.values().next().value;
      this.hostId = next ? next.id : null;
    }
    return p;
  }

  setReady(playerId, ready) {
    const p = this.players.get(playerId);
    if (!p) return false;
    p.ready = !!ready;
    return true;
  }

  allReady() {
    if (this.players.size < 1) return false;
    for (const p of this.players.values()) {
      if (!p.connected || !p.ready) return false;
    }
    return true;
  }

  /**
   * Validate a position update from a client.
   * - rejects non-finite / teleport-sized jumps
   * - rejects positions outside the track barriers
   * - advances checkpoints only in order (0 -> 25% -> 50% -> 75% -> finish)
   * Returns the public player state when accepted, null when ignored.
   */
  updatePlayerState(playerId, data) {
    const p = this.players.get(playerId);
    if (!p || !this.raceStartAt || p.finished || !p.connected) return null;

    const x = Number(data.x);
    const z = Number(data.z);
    if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
    const heading = Number.isFinite(Number(data.heading)) ? Number(data.heading) : p.heading;
    const speed = Number.isFinite(Number(data.speed))
      ? Math.max(0, Math.min(MAX_PLAUSIBLE_SPEED, Number(data.speed)))
      : p.speed;
    const nitroActive = !!data.nitroActive;

    const now = Date.now();
    const dt = Math.max(0.016, Math.min(2, (now - p.lastUpdate) / 1000));
    const maxMove = MAX_PLAUSIBLE_SPEED * dt * 1.2 + 5;
    const dx = x - p.x;
    const dz = z - p.z;
    const moved = Math.sqrt(dx * dx + dz * dz);
    if (moved > maxMove) {
      // Ignore implausible movement; keep the last trusted position.
      return null;
    }

    const trackInfo = getTrackProgress(x, z);
    if (trackInfo.distanceToCenter > MAX_LATERAL) {
      // Ignore off-track shortcuts. The client physics keeps cars inside the barriers.
      return null;
    }

    p.x = x;
    p.z = z;
    p.heading = heading;
    p.speed = speed;
    p.nitroActive = nitroActive;
    if (Number.isFinite(Number(data.mass))) {
      p.mass = Math.max(800, Math.min(2200, Number(data.mass)));
    }
    // Validate drift score growth against elapsed time AND require forward motion so parked clients cannot farm XP.
    const reportedDrift = Math.max(0, Math.min(500000, Number(data.driftScore) || 0));
    if (moved > 1.5 && speed > 10) {
      const maxGain = 1400 * dt;
      p.driftScore = Math.min(reportedDrift, p.driftScore + maxGain);
    }
    p.lastUpdate = now;

    const prevProgress = p.progress;
    p.progress = trackInfo.progress;
    this.checkCheckpoints(p, prevProgress, p.progress);
    return this.publicPlayer(p);
  }

  checkCheckpoints(p, prevProgress, newProgress) {
    const total = TRACK.totalLength;
    // Did the car cross `target` going FORWARD (increasing progress, wrapping at
    // the start line)? Backward movement produces a forward delta > total/2 and
    // must never credit checkpoints or the finish line; a forward delta of 0
    // (stationary / target == prev) is not a new crossing either.
    const forwardDelta = (((newProgress - prevProgress) % total) + total) % total;
    const crossedForward = (target) => {
      if (forwardDelta <= 0 || forwardDelta >= total / 2) return false;
      const toTarget = (((target - prevProgress) % total) + total) % total;
      return toTarget > 0 && toTarget <= forwardDelta;
    };

    // Checkpoints in order
    const cp = TRACK.checkpoints.find((c) => c.id === p.nextCheckpoint);
    if (cp && crossedForward(cp.dist)) {
      p.nextCheckpoint += 1;
      p.checkpointsHit += 1;
      if (p.nextCheckpoint > TRACK.checkpoints.length) {
        p.nextCheckpoint = 0; // expect finish line
      }
    }

    // Finish line sits at progress 0 (same point as totalLength).
    const crossedFinish = crossedForward(0);
    // First crossing from the grid is the start of lap 1, not the completion of a lap.
    const firstStartCrossing =
      p.lap === 0 && p.nextCheckpoint === 1 && p.checkpointsHit === 0;

    if (crossedFinish && firstStartCrossing) {
      p.lap = 1;
      p.lapStartMs = this.raceStartAt;
      return;
    }

    if (crossedFinish && p.nextCheckpoint === 0 && p.checkpointsHit >= TRACK.checkpoints.length) {
      const now = Date.now();
      const lapTime = now - (p.lapStartMs || this.raceStartAt);
      p.lastLapMs = lapTime;
      if (p.bestLapMs === null || lapTime < p.bestLapMs) p.bestLapMs = lapTime;
      p.lap += 1;
      p.lapStartMs = now;
      p.checkpointsHit = 0;
      p.nextCheckpoint = 1;

      if (p.lap > this.totalLaps) {
        p.finished = true;
        p.finishTimeMs = now - this.raceStartAt;
        p.lap = this.totalLaps;
      }
    }
  }

  computePositions() {
    const arr = Array.from(this.players.values());
    arr.sort((a, b) => {
      if (a.finished && b.finished) return a.finishTimeMs - b.finishTimeMs;
      if (a.finished) return -1;
      if (b.finished) return 1;
      if (b.lap !== a.lap) return b.lap - a.lap;
      if (b.checkpointsHit !== a.checkpointsHit) return b.checkpointsHit - a.checkpointsHit;
      return b.progress - a.progress;
    });
    arr.forEach((p, i) => { p.position = i + 1; });
    return arr;
  }

  allFinished() {
    if (this.players.size === 0) return false;
    for (const p of this.players.values()) {
      if (p.connected && !p.finished) return false;
    }
    return true;
  }

  /**
   * Put every player on the current starting grid in lobby order and reset all
   * race counters. Called when a countdown starts and on rematch.
   */
  setGrid() {
    let i = 0;
    const now = Date.now();
    for (const p of this.players.values()) {
      const start = this.getSpawnPoint(i++);
      p.x = start.x; p.y = 0; p.z = start.z; p.heading = start.heading;
      p.speed = 0; p.nitroActive = false;
      p.progress = getTrackProgress(p.x, p.z).progress;
      p.lap = 0; p.nextCheckpoint = 1; p.checkpointsHit = 0; p.driftScore = 0;
      p.finished = false; p.finishTimeMs = null; p.bestLapMs = null; p.lastLapMs = null;
      p.lapStartMs = null; p.position = 0; p.lastUpdate = now;
    }
    this.resetPickups(now);
  }

  resetForRace() {
    // Drop drivers whose socket dropped during the race and never rejoined.
    // Without this, a rematch would revive them as always-connected ghosts that
    // block auto-start, occupy grid slots and make the server wait for a finish
    // that can never arrive.
    for (const [id, p] of Array.from(this.players.entries())) {
      if (!p.connected) this.removePlayer(id);
    }
    if (this.hostId && !this.players.has(this.hostId)) {
      const next = this.players.values().next().value;
      this.hostId = next ? next.id : null;
    }
    for (const p of this.players.values()) {
      p.ready = false;
    }
    this.setGrid();
    this.state = 'lobby';
    this.raceStartAt = null;
    if (this.countdownTimer) {
      clearInterval(this.countdownTimer);
      this.countdownTimer = null;
    }
    this.countdownValue = 0;
  }
}

module.exports = { Room, makeCode, TRACK, MAX_PLAYERS };
