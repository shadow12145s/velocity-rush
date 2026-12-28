/**
 * Client game-logic tests (no browser / WebGL required).
 *
 * The browser ES modules are imported into Node from a temporary copy where
 * only the import specifiers are rewritten (.js -> .mjs, /vendor/three.module.js
 * -> ./three.module.mjs). WebGL/DOM pieces are replaced with small fakes, so
 * the real physics, lap/checkpoint, camera, HUD-data and results logic in
 * public/js/game.js is exercised against the canonical track.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { TRACK: SERVER_TRACK } = require('../server/track');

const ROOT = path.join(__dirname, '..');
const SRC_JS = path.join(ROOT, 'public', 'js');
const VENDOR = path.join(ROOT, 'public', 'vendor', 'three.module.js');
let tmpDir = null;

let THREE, stateMod, trackMod, gameMod;
let realTrackJson = null;

before(async () => {
  realTrackJson = {
    points: SERVER_TRACK.points.map((p) => ({ x: p.x, z: p.z, heading: p.heading, dist: p.dist })),
    totalLength: SERVER_TRACK.totalLength,
    checkpoints: SERVER_TRACK.checkpoints,
    roadWidth: SERVER_TRACK.roadWidth,
  };

  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-client-test-'));
  fs.copyFileSync(VENDOR, path.join(tmpDir, 'three.module.mjs'));
  // Load the canonical shared config exactly as index.html does.
  globalThis.VR_CONFIG = require('../shared/config');
  const jsFiles = fs.readdirSync(SRC_JS).filter((f) => f.endsWith('.js'));
  for (const file of jsFiles) {
    const name = file.slice(0, -3);
    let src = fs.readFileSync(path.join(SRC_JS, file), 'utf8');
    src = src.replace(/from\s+'\/vendor\/three\.module\.js'/g, "from './three.module.mjs'");
    src = src.replace(/from\s+'\.\/([a-zA-Z0-9_]+)\.js'/g, "from './$1.mjs'");
    fs.writeFileSync(path.join(tmpDir, `${name}.mjs`), src);
  }

  THREE = await import(pathToFileURL(path.join(tmpDir, 'three.module.mjs')).href);
  stateMod = await import(pathToFileURL(path.join(tmpDir, 'state.mjs')).href);
  trackMod = await import(pathToFileURL(path.join(tmpDir, 'track.mjs')).href);
  // Quiet audio + deterministic camera for logic tests.
  stateMod.settings.sound = false;
  stateMod.settings.shake = false;

  // /api/track returns the canonical server track; solo submissions are accepted.
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('/api/track')) {
      return { ok: true, json: async () => realTrackJson };
    }
    if (String(url).includes('/api/solo-result')) {
      return { ok: true, json: async () => ({ ok: true }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  await trackMod.loadTrack();
  assert.ok(trackMod.TRACK && Math.abs(trackMod.TRACK.totalLength - SERVER_TRACK.totalLength) < 1e-6, 'canonical track loaded');
  gameMod = await import(pathToFileURL(path.join(tmpDir, 'game.mjs')).href);
});

after(() => {
  if (tmpDir) {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

function makeGame(overrides = {}) {
  const network = {
    playerId: 'p_client_test',
    connected: true,
    updates: [],
    finishedHints: [],
    isConnected() { return this.connected; },
    sendUpdate(u) { this.updates.push(u); },
    notifyFinished(p) { this.finishedHints.push(p); },
    ...overrides.network,
  };
  const events = { raceFinished: [], messages: [], hud: [], countdown: [], soloSubmitted: [] };
  const game = new gameMod.Game({
    canvas: {},
    minimap: null,
    network,
    onRaceFinished: (p) => events.raceFinished.push(p),
    onHudUpdate: (h) => events.hud.push(h),
    onCountdown: (c) => events.countdown.push(c),
    onRaceMessage: (m) => events.messages.push(m),
    onSoloSubmitted: (r) => events.soloSubmitted.push(r),
  });
  // Fake 3D objects (no WebGL): only what game logic touches.
  game.playerCar = {
    position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
    rotation: { y: 0 },
    userData: {},
  };
  game.resetRaceCommon();
  return { game, network, events };
}

/** Advance the car by dt seconds of real physics with the given inputs. */
function stepPhysics(game, frames, dt, input = {}) {
  for (const k of Object.keys(game.input)) game.input[k] = false;
  Object.assign(game.input, input);
  for (let i = 0; i < frames; i++) {
    const canDrive = game.raceStarted && !game.player.finished;
    game.updateCarPhysics(dt, canDrive);
  }
}

test('Game has a render method and renders through the WebGL renderer', () => {
  const { game } = makeGame();
  assert.equal(typeof game.render, 'function', 'render() must exist — run() calls it every frame');
  let called = 0;
  game.scene = { id: 'scene' };
  game.camera = { id: 'camera' };
  game.renderer = { render(scene, camera) { called++; assert.equal(scene, game.scene); assert.equal(camera, game.camera); } };
  game.render();
  assert.equal(called, 1);
  // A partially initialised game must not throw.
  const { game: bare } = makeGame();
  assert.doesNotThrow(() => bare.render());
});

test('client lap logic requires forward ordered checkpoints and finishes after start + totalLaps crossings', async () => {
  const { game, events } = makeGame();
  const p = game.player;
  game.mode = 'single';
  game.totalLaps = 3;
  p.totalLaps = 3;
  const total = trackMod.TRACK.totalLength;
  const startInfo = trackMod.getTrackProgress(p.x, p.z);
  assert.ok(startInfo.progress > total * 0.95, 'grid sits just behind the start line');
  assert.equal(p.lap, 0);

  game.raceStarted = true;
  game.raceActive = true;
  game.raceStartAt = Date.now() - 45000;
  p.lapStartMs = game.raceStartAt;

  // First frame initialises prev progress without crediting anything.
  game.updateLapProgress(startInfo.progress);
  assert.equal(p.lap, 0);
  assert.equal(p.checkpointsHit, 0);

  let progress = startInfo.progress;
  let crossings = 0;
  let finishedAt = -1;
  const step = 4;
  // 1400 * 4 m = 5.6 km, comfortably over the ~5.0 km needed for grid + 3 full laps + finish.
  for (let i = 0; i < 1400 && !p.finished; i++) {
    const next = (progress + step) % total;
    const wrapped = progress > total * 0.8 && next < total * 0.2;
    game.updateLapProgress(next);
    progress = next;
    if (wrapped) {
      crossings++;
      if (crossings === 1) {
        assert.equal(p.lap, 1);
        assert.equal(p.finished, false);
      } else if (crossings === 2) {
        assert.equal(p.lap, 2);
        assert.equal(p.finished, false);
      } else if (crossings === 3) {
        assert.equal(p.lap, 3);
        assert.equal(p.finished, false, 'three crossings = start + 2 complete laps, must not finish yet');
      } else if (crossings === 4) {
        finishedAt = i;
        assert.equal(p.finished, true, 'fourth crossing (start + 3 laps) finishes the race');
        assert.equal(p.lap, 3, 'displayed lap is clamped to totalLaps after finish');
      }
    }
  }
  assert.equal(crossings, 4);
  assert.ok(finishedAt > 0);
  assert.ok(p.bestLapMs != null);
  assert.equal(events.raceFinished.length, 1);
  assert.equal(events.raceFinished[0].mode, 'single');
  assert.equal(events.raceFinished[0].standings[0].finished, true);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(events.soloSubmitted.length, 1, 'solo finish is submitted to the backend');
});

test('client lap logic ignores reversing, backward checkpoint passes and out-of-order skips', () => {
  const { game } = makeGame();
  const p = game.player;
  const total = trackMod.TRACK.totalLength;
  game.mode = 'single';
  game.totalLaps = 3;
  game.raceStarted = true;
  game.raceStartAt = Date.now() - 5000;
  p.lapStartMs = game.raceStartAt;

  let progress = trackMod.getTrackProgress(p.x, p.z).progress;
  game.updateLapProgress(progress);

  // Reverse away from the grid.
  for (let i = 0; i < 20; i++) {
    progress = (progress - 3 + total) % total;
    game.updateLapProgress(progress);
  }
  assert.equal(p.checkpointsHit, 0, 'reversing must not credit checkpoints');
  assert.equal(p.nextCheckpoint, 1);
  assert.equal(p.lap, 0);

  // Drive forward over the line: only starts lap 1.
  progress = 20;
  game.updateLapProgress(progress);
  assert.equal(p.lap, 1);
  assert.equal(p.checkpointsHit, 0);

  // Forward to checkpoint 1 then back over it: only the forward pass counts.
  const cp1 = trackMod.TRACK.checkpoints[0].dist;
  game.updateLapProgress(cp1 - 30);
  assert.equal(p.checkpointsHit, 0);
  game.updateLapProgress(cp1 + 10);
  assert.equal(p.checkpointsHit, 1);
  assert.equal(p.nextCheckpoint, 2);
  game.updateLapProgress(cp1 - 20);
  game.updateLapProgress(cp1 + 20);
  assert.equal(p.checkpointsHit, 1, 'wiggling over checkpoint 1 cannot credit checkpoint 2');
  assert.equal(p.nextCheckpoint, 2);

  // Jump straight to the finish with missing checkpoints: no lap.
  game._prevProgress = 10;
  game.updateLapProgress(total - 5);
  game.updateLapProgress(15);
  assert.equal(p.lap, 1);
  assert.equal(p.finished, false);
});

test('multiplayer client keeps streaming updates after local finish until the race ends', () => {
  const { game, network } = makeGame();
  game.mode = 'multiplayer';
  game.totalLaps = 1;
  game.raceStarted = true;
  game.raceActive = true;
  game.player.finished = true; // local lap counter already saw the finish
  game.lastNetworkSend = -1e9;
  game.maybeSendNetwork();
  assert.equal(network.updates.length, 1, 'post-finish update must still be sent so the server can validate the line crossing');

  network.connected = false;
  game.lastNetworkSend = -1e9;
  game.maybeSendNetwork();
  assert.equal(network.updates.length, 1, 'no updates while disconnected');

  network.connected = true;
  game.raceStarted = false; // server ended the race
  game.lastNetworkSend = -1e9;
  game.maybeSendNetwork();
  assert.equal(network.updates.length, 1, 'no updates after the server-authoritative race ends');

  const u = network.updates[0];
  assert.equal(u.x, game.player.x);
  assert.equal(u.z, game.player.z);
  assert.equal(u.speed, 0);
});

test('standings, server finish handling and snap-to-server are idempotent and update local stats once', () => {
  const { game, events } = makeGame();
  game.mode = 'multiplayer';
  game.totalLaps = 3;
  game.raceStarted = true;
  game.raceActive = true;
  const p = game.player;
  const before = {
    races: stateMod.localStats.races || 0,
    wins: stateMod.localStats.wins || 0,
  };

  const standings = [
    { id: 'p_client_test', name: 'Me', position: 1, lap: 3, finished: true, finishTimeMs: 42500, totalTimeMs: 42500, bestLapMs: 13000, carColor: '#ff3b3b' },
    { id: 'rival', name: 'Rival', position: 2, lap: 2, finished: false, totalTimeMs: 43000, bestLapMs: 14000, carColor: '#3b8bff' },
  ];

  // Mid-race standings mark the local player as finished without ending the race.
  game.applyStandings(standings);
  assert.equal(p.finished, true);
  assert.equal(p.position, 1);
  assert.equal(p.bestLapMs, 13000);
  assert.equal(game.raceStarted, true, 'race stays active until the official finish broadcast');

  game.handleServerRaceFinished({ mode: 'multiplayer', roomCode: 'ABCDE', standings });
  game.handleServerRaceFinished({ mode: 'multiplayer', roomCode: 'ABCDE', standings }); // duplicate must be ignored
  assert.equal(game.raceActive, false);
  assert.equal(game.raceStarted, false);
  assert.equal(events.raceFinished.length, 1);
  const result = events.raceFinished[0];
  assert.equal(result.mode, 'multiplayer');
  assert.equal(result.roomCode, 'ABCDE');
  assert.equal(result.localPlayerId, 'p_client_test');
  assert.equal(result.standings.length, 2);
  assert.equal((stateMod.localStats.races || 0) - before.races, 1, 'one race counted');
  assert.equal((stateMod.localStats.wins || 0) - before.wins, 1, 'one win counted');
  assert.ok(stateMod.localStats.bestLapMs <= 13000);

  // HUD data reflects authoritative standings while in multiplayer.
  game.emitHud();
  const lastHud = events.hud[events.hud.length - 1];
  assert.equal(lastHud.mode, 'multiplayer');
  assert.equal(lastHud.totalPlayers, 2);
  assert.equal(lastHud.roomCode, null);
  assert.equal(lastHud.standings.length, 2);
  assert.equal(lastHud.standings.find((s) => s.id === 'p_client_test').isMe, true);

  // Snapping restores every validated field needed for post-reconnect updates.
  game.snapLocalPlayerToServer({
    x: 123.5, z: -45.25, heading: 1.23, lap: 2, nextCheckpoint: 3, checkpointsHit: 2,
    progress: 700, finished: false, bestLapMs: 13500,
  });
  assert.equal(p.x, 123.5);
  assert.equal(p.z, -45.25);
  assert.equal(p.heading, 1.23);
  assert.equal(p.speed, 0);
  assert.equal(p.lap, 2);
  assert.equal(p.nextCheckpoint, 3);
  assert.equal(p.checkpointsHit, 2);
  assert.equal(p.progress, 700);
  assert.equal(p.finished, false);
  assert.equal(p.bestLapMs, 13500);
  assert.equal(game.playerCar.position.x, 123.5);
  assert.equal(game._prevProgress, null);
  assert.equal(game.raceActive, false);
});

test('replayed finish (reload into a finished room) shows results without double-counting local stats', () => {
  const { game, events } = makeGame();
  game.mode = 'multiplayer';
  game.totalLaps = 3;
  const before = {
    races: stateMod.localStats.races || 0,
    wins: stateMod.localStats.wins || 0,
  };
  const standings = [
    { id: 'p_client_test', name: 'Me', position: 1, lap: 3, finished: true, totalTimeMs: 41000, bestLapMs: 13100 },
    { id: 'rival', name: 'Rival', position: 2, lap: 3, finished: true, totalTimeMs: 42500, bestLapMs: 13600 },
  ];
  // A reloaded tab starts a fresh game object and replays the stored result.
  game.handleServerRaceFinished({ mode: 'multiplayer', roomCode: 'ABCDE', standings }, { countStats: false });
  assert.equal(events.raceFinished.length, 1, 'results overlay is shown after a reload into a finished room');
  assert.equal(events.raceFinished[0].standings.length, 2);
  assert.equal(game.raceActive, false);
  assert.equal(game.player.finished, true);
  assert.equal(game.player.position, 1);
  assert.equal(stateMod.localStats.races || 0, before.races, 'races already counted before the reload');
  assert.equal(stateMod.localStats.wins || 0, before.wins, 'win already counted before the reload');
  assert.ok(stateMod.localStats.bestLapMs != null && stateMod.localStats.bestLapMs <= 13100, 'best lap still refreshed');
});

test('changing graphics quality rebuilds scenery/barriers live, disposes the old track and keeps the same quality stable', () => {
  const { game } = makeGame();
  game.scene = new THREE.Scene();
  game.scene.fog = new THREE.Fog(0x93c8ff, 120, 700);
  let pixelRatio = null;
  game.renderer = { shadowMap: { enabled: true }, setPixelRatio(r) { pixelRatio = r; } };
  game.sun = new THREE.DirectionalLight();
  game.quality = 'low';
  game.trackGroup = trackMod.buildTrackGroup(game.scene, 'low');
  const oldGroup = game.trackGroup;
  let oldDisposed = 0;
  oldGroup.traverse((o) => {
    if (o.geometry) o.geometry.addEventListener('dispose', () => { oldDisposed++; });
  });
  const countMeshes = (group) => { let n = 0; group.traverse((o) => { if (o.isMesh) n++; }); return n; };
  const lowMeshes = countMeshes(oldGroup);
  assert.ok(lowMeshes > 50, `low quality track has meshes (${lowMeshes})`);

  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const prevWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 2 };
  try {
    game.applyQuality('ultra');
    assert.equal(game.quality, 'ultra');
    assert.notEqual(game.trackGroup, oldGroup, 'track group rebuilt');
    assert.ok(!game.scene.children.includes(oldGroup), 'old track removed from scene');
    assert.ok(game.scene.children.includes(game.trackGroup), 'new track added to scene');
    assert.ok(oldDisposed > 0, 'old track geometry disposed');
    const ultraMeshes = countMeshes(game.trackGroup);
    assert.ok(ultraMeshes > lowMeshes, `ultra has more scenery/barriers than low (${ultraMeshes} > ${lowMeshes})`);
    assert.equal(game.renderer.shadowMap.enabled, true);
    assert.equal(pixelRatio, 2);
    assert.equal(game.scene.fog.far, 900);

    // Applying the same quality again is a no-op (no rebuild).
    const current = game.trackGroup;
    game.applyQuality('ultra');
    assert.equal(game.trackGroup, current);

    // Low again: fewer meshes, shadows off, shorter fog, capped pixel ratio.
    // (Grandstand seats are placed randomly, so compare ranges rather than exact counts.)
    game.applyQuality('low');
    const lowAgain = countMeshes(game.trackGroup);
    assert.ok(lowAgain > 50 && lowAgain < ultraMeshes, `low rebuild (${lowAgain}) stays below ultra (${ultraMeshes})`);
    assert.equal(game.renderer.shadowMap.enabled, false);
    assert.equal(game.scene.fog.far, 450);
    assert.equal(pixelRatio, 1);
  } finally {
    if (hadWindow) globalThis.window = prevWindow; else delete globalThis.window;
  }
});

test('physics: accelerates, steers, drifts, uses nitro, stays inside barriers and detects off-track', () => {
  const { game } = makeGame();
  const p = game.player;
  const total = trackMod.TRACK.totalLength;
  const half = trackMod.TRACK.roadWidth / 2;
  game.mode = 'practice';
  game.totalLaps = 99;
  game.raceStarted = true;
  game.raceActive = true;
  game.raceStartAt = Date.now() - 1000;
  p.lapStartMs = game.raceStartAt;
  const startX = p.x, startZ = p.z;

  // Accelerate for 1.5 s.
  stepPhysics(game, 90, 1 / 60, { up: true });
  assert.ok(p.speed > 20, `expected speed > 20 m/s, got ${p.speed}`);
  assert.ok(Math.hypot(p.x - startX, p.z - startZ) > 10, 'car should have moved');
  assert.ok(!Number.isNaN(p.x) && !Number.isNaN(p.z) && !Number.isNaN(p.heading), 'no NaN state');

  // Nitro boosts top speed and drains the tank.
  const speedBeforeNitro = p.speed;
  const nitroBefore = game.nitro;
  stepPhysics(game, 90, 1 / 60, { up: true, nitro: true });
  assert.equal(p.nitroActive, true);
  assert.ok(game.nitro < nitroBefore);
  assert.ok(p.speed > speedBeforeNitro);
  assert.ok(p.speed <= 62 * 1.55 + 0.5, 'speed capped by nitro-boosted max');
  const info = trackMod.getTrackProgress(p.x, p.z);
  assert.ok(info.distanceToCenter <= half - 0.8, `car center must stay inside barriers, lateral=${info.distanceToCenter}`);
  assert.ok(p.progress >= 0 && p.progress < total);

  // Handbrake + steering tightens the turn (drift assist). Run both cases from
  // the road centre with an identical speed so barrier bounces cannot skew them.
  const centre = trackMod.TRACK.points[0];
  const resetCar = () => {
    p.x = centre.x; p.z = centre.z; p.heading = centre.heading; p.speed = 30;
    p.steerAngle = 0;
    for (const k of Object.keys(game.input)) game.input[k] = false;
    game.input.up = true; game.input.left = true;
  };
  resetCar();
  for (let i = 0; i < 20; i++) game.updateCarPhysics(1 / 60, true);
  const normalTurn = Math.abs(p.heading - centre.heading);
  assert.ok(normalTurn > 0.1, `steering should rotate the car (${normalTurn} rad)`);

  resetCar();
  game.input.brake = true; // handbrake
  for (let i = 0; i < 20; i++) game.updateCarPhysics(1 / 60, true);
  const driftTurn = Math.abs(p.heading - centre.heading);
  assert.ok(driftTurn > normalTurn * 1.25, `handbrake turn (${driftTurn}) should rotate clearly faster than normal (${normalTurn})`);

  // Braking slows and then reverses.
  p.x = 0; p.z = 0; p.heading = 0; p.speed = 20;
  stepPhysics(game, 60, 1 / 60, { down: true });
  assert.ok(p.speed < 0, 'holding brake at standstill/reverse input should reverse');

  // Off-track drag (car placed on the shoulder) and car-to-car push-out.
  const info0 = trackMod.getTrackProgress(p.x, p.z);
  p.x = info0.nearestPoint.x + 10; // inside road half-width 13 but beyond halfWidth - 2.2 = 10.8
  p.z = info0.nearestPoint.z;
  p.speed = 20;
  stepPhysics(game, 30, 1 / 60, { up: true });
  assert.ok(p.speed < 28, 'off-track drag keeps speed in check');

  // Remote car collision pushes the local car apart.
  p.x = 10; p.z = 10; p.speed = 10;
  game.remotePlayers.set('r1', {
    id: 'r1', mesh: new THREE.Object3D(),
    target: { x: 10.5, z: 10, heading: 0, speed: 0 },
    state: { x: 10.5, z: 10, heading: 0, speed: 0 },
    lastSeen: Date.now(),
  });
  const before2 = { x: p.x, z: p.z };
  stepPhysics(game, 2, 1 / 60, {});
  const sep = Math.hypot(p.x - 10.5, p.z - 10);
  assert.ok(sep > 1, 'colliding cars are pushed apart');
  assert.ok(Math.hypot(p.x - before2.x, p.z - before2.z) > 0);
});

test('practice mode records a new best lap locally without needing a finish', () => {
  const { game } = makeGame();
  const p = game.player;
  const total = trackMod.TRACK.totalLength;
  game.mode = 'practice';
  game.totalLaps = 99;
  game.raceStarted = true;
  game.raceActive = true;
  game.raceStartAt = Date.now() - 8000;
  p.lapStartMs = Date.now() - 3000;
  const prevBest = stateMod.localStats.bestLapMs;
  let progress = trackMod.getTrackProgress(p.x, p.z).progress;
  game.updateLapProgress(progress);

  // First forward start-line crossing starts lap 1 (grid sits just behind the line).
  assert.ok(progress > total * 0.95, `grid progress ${progress} is behind the start line`);
  for (let k = 0; k < 4 && p.lap === 0; k++) { progress = (progress + 5) % total; game.updateLapProgress(progress); }
  assert.equal(p.lap, 1);
  // Drive a full lap through all checkpoints and across the finish line.
  for (let i = 0; i < 330; i++) {
    progress = (progress + 4) % total;
    game.updateLapProgress(progress);
  }
  assert.equal(p.lap, 2);
  assert.ok(p.bestLapMs != null && p.bestLapMs >= 0);
  assert.ok(stateMod.localStats.bestLapMs != null, 'practice best lap saved to local stats');
  assert.ok(prevBest == null || stateMod.localStats.bestLapMs <= prevBest);
});

test('camera transitions smoothly between 3D chase and 2D top-down without NaN or jumps', () => {
  const { game } = makeGame();
  const THREE_MOD = THREE;
  game.camera = new THREE_MOD.PerspectiveCamera(60, 16 / 9, 0.1, 1500);
  game.scene = new THREE_MOD.Scene();
  game.scene.add(game.camera);
  game.player.x = 40; game.player.z = -25; game.player.heading = 0.7; game.player.speed = 30;
  game.player.steerAngle = 0.1;
  game.cameraMode = '3d';

  // Settle the 3D chase camera.
  game.camera.position.set(30, 6, -40);
  for (let i = 0; i < 120; i++) game.updateCamera(1 / 60);
  const chase = game.camera.position.clone();
  const chaseFov = game.camera.fov;
  assert.ok(Number.isFinite(chase.x) && Number.isFinite(chase.y) && Number.isFinite(chase.z));
  assert.ok(chase.y > 4 && chase.y < 10, `3D camera height ${chase.y}`);
  assert.ok(game.camera.fov > 59 && game.camera.fov < 72, `3D fov ${game.camera.fov}`);
  assert.ok(chase.distanceTo(new THREE_MOD.Vector3(game.player.x, 0, game.player.z)) > 8, 'chase camera is behind the car');
  assert.ok(!Number.isNaN(game.camera.quaternion.x), 'valid orientation');

  // Switch to 2D: no teleport on the first frame, then a smooth arrival on top.
  game.setCameraMode('2d');
  game.updateCamera(1 / 60);
  const firstStep = game.camera.position.distanceTo(chase);
  assert.ok(firstStep < 15, `camera must not jump on toggle (moved ${firstStep} m in one frame)`);
  let maxStep = firstStep;
  let prev = game.camera.position.clone();
  for (let i = 0; i < 90; i++) {
    game.updateCamera(1 / 60);
    const d = game.camera.position.distanceTo(prev);
    maxStep = Math.max(maxStep, d);
    prev = game.camera.position.clone();
    assert.ok(Number.isFinite(game.camera.position.x) && Number.isFinite(game.camera.fov), 'no NaN during transition');
    assert.ok(!Number.isNaN(game.camera.quaternion.x), 'no NaN quaternion during transition');
  }
  assert.ok(game.camera.position.y > 160, `2D camera should be top-down, y=${game.camera.position.y}`);
  assert.ok(Math.abs(game.camera.position.x - game.player.x) < 2);
  assert.ok(Math.abs(game.camera.position.z - game.player.z) < 2);
  assert.ok(game.camera.up.z < -0.9, '2D camera is north-up');
  assert.ok(Math.abs(game.camera.fov - 55) < 1, `2D fov ${game.camera.fov}`);
  assert.ok(chaseFov !== game.camera.fov);
  assert.ok(maxStep > 1 && maxStep < 170, `transition should move over multiple frames (max step ${maxStep})`);

  // Back to 3D, also smoothly.
  game.setCameraMode('3d');
  prev = game.camera.position.clone();
  let maxBack = 0;
  for (let i = 0; i < 120; i++) {
    game.updateCamera(1 / 60);
    const d = game.camera.position.distanceTo(prev);
    maxBack = Math.max(maxBack, d);
    prev = game.camera.position.clone();
    assert.ok(!Number.isNaN(game.camera.quaternion.x), 'no NaN quaternion returning to 3D');
  }
  assert.ok(game.camera.position.y < 12, `returned to chase height, y=${game.camera.position.y}`);
  assert.ok(Math.abs(game.camera.fov - 60) < 10);
  assert.ok(maxBack < 60, `return transition gradual (max step ${maxBack})`);
});

test('camera: four modes (3D chase, FPV cockpit, hood, 2D top-down) transition smoothly and share race state', () => {
  const { game } = makeGame();
  const THREE_MOD = THREE;
  game.camera = new THREE_MOD.PerspectiveCamera(60, 16 / 9, 0.1, 1500);
  game.scene = new THREE_MOD.Scene();
  game.scene.add(game.camera);
  game.playerCar.visible = true;
  const p = game.player;
  p.x = 40; p.z = -25; p.heading = 0.7; p.speed = 30; p.steerAngle = 0.1;
  p.lap = 2; p.speed = 30;
  game.cameraMode = '3d';
  game.updateCamera(1 / 60);
  for (let i = 0; i < 100; i++) game.updateCamera(1 / 60);

  const hx = Math.sin(p.heading), hz = Math.cos(p.heading);
  const snapshotState = () => [p.x, p.z, p.heading, p.speed, p.lap].join('|');
  const stateBefore = snapshotState();

  // 3D chase
  assert.ok(game.playerCar.visible, 'car is visible in chase view');
  assert.ok(game.camera.position.distanceTo(new THREE_MOD.Vector3(p.x, 0, p.z)) > 8);

  // FPV cockpit
  assert.equal(game.toggleCameraMode(), 'fpv');
  let prev = game.camera.position.clone();
  let firstStep = Infinity;
  for (let i = 0; i < 90; i++) {
    game.updateCamera(1 / 60);
    const step = game.camera.position.distanceTo(prev);
    if (i === 0) firstStep = step;
    prev = game.camera.position.clone();
    assert.ok(Number.isFinite(game.camera.position.x) && Number.isFinite(game.camera.fov));
  }
  assert.ok(firstStep < 20, `FPV switch starts smoothly (first step ${firstStep})`);
  const fpvDist = Math.hypot(game.camera.position.x - (p.x + hx * 0.65 + -Math.cos(p.heading) * 0.18), game.camera.position.z - (p.z + hz * 0.65 + Math.sin(p.heading) * 0.18));
  assert.ok(fpvDist < 0.6, `FPV camera sits in the cockpit (dist ${fpvDist})`);
  assert.ok(Math.abs(game.camera.position.y - 1.38) < 0.35, `FPV eye height ${game.camera.position.y}`);
  assert.ok(game.camera.fov > 70, `FPV has a wide FOV (${game.camera.fov})`);
  assert.equal(game.playerCar.visible, false, 'own car mesh hidden in FPV');

  // Hood cam
  assert.equal(game.toggleCameraMode(), 'hood');
  for (let i = 0; i < 90; i++) game.updateCamera(1 / 60);
  const hoodDist = Math.hypot(game.camera.position.x - (p.x + hx * 1.9), game.camera.position.z - (p.z + hz * 1.9));
  assert.ok(hoodDist < 0.7, `hood camera sits above the hood (dist ${hoodDist})`);
  assert.ok(Math.abs(game.camera.position.y - 1.55) < 0.35, `hood height ${game.camera.position.y}`);
  assert.equal(game.playerCar.visible, false, 'own car mesh hidden in hood view');

  // 2D top-down
  assert.equal(game.toggleCameraMode(), '2d');
  for (let i = 0; i < 100; i++) game.updateCamera(1 / 60);
  assert.ok(game.camera.position.y > 160, `2D camera top-down (y=${game.camera.position.y})`);
  assert.ok(Math.abs(game.camera.position.x - p.x) < 2 && Math.abs(game.camera.position.z - p.z) < 2);
  assert.ok(game.camera.up.z < -0.9, '2D camera is north-up');
  assert.ok(Math.abs(game.camera.fov - 55) < 1);
  assert.equal(game.playerCar.visible, true, 'car visible again in 2D top-down');

  // Back to 3D chase through the cycle and make sure invalid modes are ignored.
  assert.equal(game.toggleCameraMode(), '3d');
  for (let i = 0; i < 110; i++) game.updateCamera(1 / 60);
  assert.ok(game.camera.position.y < 12 && game.playerCar.visible === true);
  assert.equal(game.setCameraMode('spaceship'), false);
  assert.equal(game.cameraMode, '3d');

  // Camera switching never alters race state.
  assert.equal(snapshotState(), stateBefore, 'race state shared and untouched by camera changes');
  const snap = game.getCameraSnapshot();
  assert.ok(snap.position.isVector3 && snap.quaternion.isQuaternion);
});

test('garage: ten vehicles build distinct car meshes with paint/wheel/spoiler options and degrade gracefully without WebGL', async () => {
  const carMod = await import(pathToFileURL(path.join(tmpDir, 'car.mjs')).href);
  const garageMod = await import(pathToFileURL(path.join(tmpDir, 'garage.mjs')).href);
  const { VEHICLE_LIST } = await import(pathToFileURL(path.join(tmpDir, 'config.mjs')).href);
  assert.equal(VEHICLE_LIST.length, 10);

  const count = (obj) => { let n = 0; obj.traverse((o) => { if (o.isMesh) n++; }); return n; };
  const sizes = new Set();
  for (const v of VEHICLE_LIST) {
    const car = carMod.createCarMesh(v.defaultColor, 'Garage', { vehicleId: v.id, wheelStyle: 'spoke', spoilerStyle: 'wing' });
    assert.ok(car && car.isGroup, `${v.id} builds a group`);
    assert.equal(car.userData.wheels.length, 4, 'four wheels');
    assert.equal(car.userData.frontWheels.length, 2);
    assert.ok(count(car) > 15);
    sizes.add(count(car));
    // Paint colour is applied to the body material.
    let painted = false;
    car.traverse((o) => {
      if (o.isMesh && o.material && o.material.color && o.material.color.getHexString() === v.defaultColor.replace('#', '')) painted = true;
    });
    assert.ok(painted, `${v.id} applies paint colour`);
    carMod.updateCarWheels(car, 20, 0.2, 1 / 60);
    carMod.disposeCarMesh(car);
  }

  // Spoilers add visual parts: none < lip < wing.
  const none = carMod.createCarMesh('#00e5ff', 'S', { vehicleId: 'apex', spoilerStyle: 'none' });
  const lip = carMod.createCarMesh('#00e5ff', 'S', { vehicleId: 'apex', spoilerStyle: 'lip' });
  const wing = carMod.createCarMesh('#00e5ff', 'S', { vehicleId: 'apex', spoilerStyle: 'wing' });
  assert.ok(count(none) < count(lip) && count(lip) < count(wing), `spoiler parts add meshes (${count(none)} < ${count(lip)} < ${count(wing)})`);
  carMod.disposeCarMesh(none); carMod.disposeCarMesh(lip); carMod.disposeCarMesh(wing);

  // Wheel styles differ: spoke adds spokes, turbine/disc do not.
  const spoke = carMod.createCarMesh('#00e5ff', 'W', { vehicleId: 'apex', wheelStyle: 'spoke', spoilerStyle: 'none' });
  const disc = carMod.createCarMesh('#00e5ff', 'W', { vehicleId: 'apex', wheelStyle: 'disc', spoilerStyle: 'none' });
  const turbine = carMod.createCarMesh('#00e5ff', 'W', { vehicleId: 'apex', wheelStyle: 'turbine', spoilerStyle: 'none' });
  assert.ok(count(spoke) > count(disc) + 10, 'spoke wheels add spokes');
  assert.equal(count(disc), count(turbine), 'disc and turbine have the same mesh budget but different rim geometry');
  carMod.disposeCarMesh(spoke); carMod.disposeCarMesh(disc); carMod.disposeCarMesh(turbine);

  // GaragePreview degrades gracefully when WebGL is unavailable (Node).
  const garage = new garageMod.GaragePreview({});
  assert.equal(garage.renderer, null);
  assert.doesNotThrow(() => garage.setVehicle('vortex', { color: '#ff2bd6', wheelStyle: 'disc', spoilerStyle: 'lip' }));
  assert.doesNotThrow(() => garage.start());
  assert.doesNotThrow(() => garage.stop());
  assert.doesNotThrow(() => garage.dispose());
  assert.equal(garageVehicleDefaultsAreValid(garage), true);

  // State defaults include the 3.0 garage and settings fields.
  assert.equal(stateMod.DEFAULT_PROFILE.vehicleId, 'apex');
  assert.equal(stateMod.DEFAULT_PROFILE.wheelStyle, 'spoke');
  assert.equal(stateMod.DEFAULT_PROFILE.spoilerStyle, 'wing');
  assert.ok(['spoke', 'turbine', 'disc'].includes(stateMod.DEFAULT_PROFILE.wheelStyle));
  assert.match(stateMod.DEFAULT_PROFILE.carColor, /^#[0-9a-f]{6}$/i);
  assert.equal(stateMod.DEFAULT_SETTINGS.camera, '3d');
  assert.equal(stateMod.DEFAULT_SETTINGS.environment, 'neon_city');
  assert.equal(stateMod.DEFAULT_SETTINGS.weather, 'auto');
  assert.equal(typeof stateMod.DEFAULT_SETTINGS.volume, 'number');
  assert.equal(typeof stateMod.DEFAULT_SETTINGS.sfxVolume, 'number');
  assert.equal(typeof stateMod.DEFAULT_SETTINGS.musicVolume, 'number');
});

function garageVehicleDefaultsAreValid(garage) {
  return garage.vehicleId === 'vortex' && garage._wheel === 'disc' && garage._spoiler === 'lip'
    && garage._color === '#ff2bd6' && garage.car === null;
}

test('network client: offline requests fail fast without buffering and leave clears local room state', async () => {
  const networkMod = await import(pathToFileURL(path.join(tmpDir, 'network.mjs')).href);
  const net = new networkMod.Network();
  net.playerId = 'p_net_test';

  // Offline request must not emit a buffered Socket.IO event.
  let emitted = false;
  net.socket = { connected: false, emit() { emitted = true; } };
  net._waitForConnection = async () => false;
  const offline = await net._request('room:ready', { ready: true });
  assert.equal(offline.ok, false);
  assert.match(offline.error, /not connected/i);
  assert.equal(emitted, false);

  // Offline leave clears stored room state without emitting a delayed leave.
  net.room = { code: 'ABCDE' };
  net.roomCode = 'ABCDE';
  const left = await net.leaveRoom();
  assert.equal(left.ok, true);
  assert.equal(net.room, null);
  assert.equal(net.roomCode, null);
  assert.equal(emitted, false);

  // Connected request resolves through the ack callback.
  delete net._waitForConnection;
  net.socket = {
    connected: true,
    emit(event, payload, cb) {
      if (event === 'room:ready') cb({ ok: true, room: { code: 'ABCDE', players: [] } });
      else if (event === 'room:leave') cb({ ok: true });
    },
  };
  const ready = await net._request('room:ready', { ready: true });
  assert.equal(ready.ok, true);
  assert.equal(ready.room.code, 'ABCDE');
  assert.equal(await net._request('room:ready', {}, 60).then((r) => r.ok), true);

  // A request that receives no ack times out gracefully.
  net.socket.emit = () => {};
  const timedOut = await net._request('room:ready', {}, 80);
  assert.equal(timedOut.ok, false);
  assert.match(timedOut.error, /did not respond|connection/i);
});

test('one-tap nitro toggle: latches on, toggles off, disarms on empty, and clears on clearInput', () => {
  const { game } = makeGame();
  game.nitro = 10;
  game.player.speed = 25;
  game.input.up = true;

  assert.equal(game.toggleNitro(), true);
  assert.equal(game.input.nitro, true);
  assert.equal(game._nitroLatched, true);

  // Second tap cancels immediately
  assert.equal(game.toggleNitro(), false);
  assert.equal(game.input.nitro, false);
  assert.equal(game._nitroLatched, false);

  // Tap again, drive until depleted -> auto-disarms cleanly
  assert.equal(game.toggleNitro(), true);
  for (let i = 0; i < 60 && game._nitroLatched; i++) {
    game.updateCarPhysics(1 / 60, true);
  }
  assert.equal(game._nitroLatched, false, 'nitro latch must clear when tank empties');
  assert.equal(game.input.nitro, false);

  // Refusing to arm when tank is completely empty
  game.nitro = 0;
  assert.equal(game.toggleNitro(), false);
  assert.equal(game._nitroLatched, false);

  // clearInput always disarms latch
  game.nitro = 100;
  game.toggleNitro();
  assert.equal(game._nitroLatched, true);
  game.clearInput();
  assert.equal(game._nitroLatched, false);
  assert.equal(game.input.nitro, false);
});

test('graphics preset lock: adaptiveQuality defaults off and applyQuality updates _isLowEnd cleanly', () => {
  assert.equal(stateMod.DEFAULT_SETTINGS.adaptiveQuality, false);
  const { game } = makeGame();
  const hadWindow = 'window' in globalThis;
  const prevWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 2, innerWidth: 1280, innerHeight: 720 };
  try {
    game.renderer = {
      setPixelRatio() {},
      setSize() {},
      shadowMap: { enabled: false },
    };
    game.sun = { castShadow: false, shadow: { mapSize: { x: 512, y: 512, set(x, y) { this.x = x; this.y = y; } }, map: null } };
    game.applyQuality('low');
    assert.equal(game._isLowEnd, true);
    assert.equal(game.renderer.shadowMap.enabled, false);
    game.applyQuality('ultra');
    assert.equal(game._isLowEnd, false);
    assert.equal(game.renderer.shadowMap.enabled, true);
  } finally {
    if (hadWindow) globalThis.window = prevWindow; else delete globalThis.window;
  }
});
